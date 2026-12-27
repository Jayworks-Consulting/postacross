// Unified inbox, social CRM contacts, replies, and keyword automations (comment-to-DM flows with lead capture).
import { get, all, run, audit } from './db.js';
import { ADAPTERS } from './adapters.js';
import { CHANNELS } from './channels.js';
import * as WA from './whatsapp.js';
import { accountConfig } from './posts.js';
import { sentiment, fill, firstName } from './text.js';
import { DAY, now, jparse, bad, notFound, likeText } from './util.js';

// ---------- Contacts ----------
export function upsertContact(ws, { network, handle, name, source = '' }) {
  const h = String(handle || '').replace(/^@/, '');
  if (!h && !name) return null;
  let c = h ? get('SELECT * FROM contacts WHERE ws=? AND network=? AND lower(handle)=lower(?)', ws, network || '', h) : null;
  if (!c) {
    const id = Number(run('INSERT INTO contacts(ws,name,handle,network,source,created_at) VALUES(?,?,?,?,?,?)', ws, name || h, h, network || '', source, now()).lastInsertRowid);
    c = get('SELECT * FROM contacts WHERE id=?', id);
  }
  return c;
}

export function addTag(table, id, tag) {
  const row = get(`SELECT tags FROM ${table} WHERE id=?`, id);
  const tags = new Set(jparse(row?.tags, []));
  tags.add(String(tag).trim());
  run(`UPDATE ${table} SET tags=? WHERE id=?`, JSON.stringify([...tags]), id);
}

// ---------- Ingest ----------
// Items arrive from the "add message" form, the ingest webhook (Zapier/Make/n8n) or the sandbox simulator.
export async function addInboxItem(ws, d, { runAutomation = true, source = 'manual' } = {}) {
  const acc = d.account_id ? get('SELECT * FROM accounts WHERE id=? AND ws=?', +d.account_id, ws) : null;
  if (d.account_id && !acc) throw bad('Unknown account.');
  const body = String(d.body || '').trim();
  if (!body) throw bad('The message is empty.');
  const kind = ['comment', 'dm', 'mention', 'review'].includes(d.kind) ? d.kind : 'comment';
  if (d.external_id && acc) {
    const dup = get('SELECT id FROM inbox_items WHERE account_id=? AND external_id=?', acc.id, String(d.external_id));
    if (dup) return { id: dup.id, duplicate: true };
  }
  const contact = upsertContact(ws, { network: acc?.network, handle: d.author_handle, name: d.author, source: 'inbox' });
  const id = Number(run(`INSERT INTO inbox_items(ws,account_id,kind,author,author_handle,body,external_id,post_id,received_at,sentiment,contact_id,source,meta)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, ws, acc?.id ?? null, kind, String(d.author || d.author_handle || 'Unknown').slice(0, 80),
    String(d.author_handle || '').replace(/^@/, '').slice(0, 80), body.slice(0, 4000), String(d.external_id || ''), d.post_id ? +d.post_id : null,
    when(d.received_at), sentiment(body), contact?.id ?? null, source, JSON.stringify(d.meta || {})).lastInsertRowid);
  let automation = null;
  if (runAutomation) automation = await runAutomations(ws, get('SELECT * FROM inbox_items WHERE id=?', id));
  return { id, automation };
}

// Milliseconds, or a written date such as 2026-12-20T10:00:00Z.
const when = (v) => { const t = Number.isFinite(+v) ? +v : Date.parse(v); return t > 0 && t < now() + 86400000 ? t : now(); };

export const getItem = (id) => {
  const it = get(`SELECT i.*, a.name account_name, a.network, m.name assignee_name FROM inbox_items i
    LEFT JOIN accounts a ON a.id=i.account_id LEFT JOIN members m ON m.id=i.assignee WHERE i.id=?`, id);
  if (!it) return null;
  return { ...it, tags: jparse(it.tags, []), replies: all('SELECT r.*, m.name member_name FROM inbox_replies r LEFT JOIN members m ON m.id=r.member_id WHERE item_id=? ORDER BY r.id', id) };
};

export function listInbox(ws, q = {}) {
  const where = ['i.ws=?'], args = [ws];
  if (q.status && q.status !== 'all') { where.push('i.status=?'); args.push(q.status); }
  if (q.kind) { where.push('i.kind=?'); args.push(q.kind); }
  if (q.account_id) { where.push('i.account_id=?'); args.push(+q.account_id); }
  if (q.assignee) { where.push(q.assignee === 'none' ? 'i.assignee IS NULL' : 'i.assignee=?'); if (q.assignee !== 'none') args.push(+q.assignee); }
  if (q.sentiment) { where.push('i.sentiment=?'); args.push(q.sentiment); }
  if (q.q) { where.push(`(i.body LIKE ? ESCAPE '\\' OR i.author LIKE ? ESCAPE '\\' OR i.author_handle LIKE ? ESCAPE '\\')`); const s = `%${likeText(q.q)}%`; args.push(s, s, s); }
  return all(`SELECT i.*, a.name account_name, a.network, m.name assignee_name,
      (SELECT COUNT(*) FROM inbox_replies r WHERE r.item_id=i.id) reply_count
    FROM inbox_items i LEFT JOIN accounts a ON a.id=i.account_id LEFT JOIN members m ON m.id=i.assignee
    WHERE ${where.join(' AND ')} ORDER BY i.received_at DESC LIMIT 300`, ...args).map((r) => ({ ...r, tags: jparse(r.tags, []) }));
}

// ---------- Sending ----------
// Automatic messages per account per hour. A guard against runaway loops and against a network blocking the account.
const HOURLY_CAP = 60;
async function deliver(item, text, via, automated = false) {
  const acc = item.account_id ? get('SELECT * FROM accounts WHERE id=? AND ws=?', item.account_id, item.ws) : null;
  if (automated && acc && get('SELECT COUNT(*) n FROM inbox_replies r JOIN inbox_items i ON i.id=r.item_id WHERE i.account_id=? AND r.automated=1 AND r.status=? AND r.sent_at>?', acc.id, 'sent', now() - 3600000).n >= HOURLY_CAP)
    return { status: 'manual', error: `Held back: ${HOURLY_CAP} automatic messages from this account in the last hour.` };
  // Items collected from the network are answered through that network's own channel.
  const ch = acc && item.source === 'collected' ? CHANNELS[acc.adapter] : null;
  if (ch) return deliverChannel(ch, acc, item, text, item.kind === 'dm' ? 'dm' : via);
  const ad = acc && ADAPTERS[acc.adapter];
  const can = ad && (via === 'dm' ? ad.sendDm : ad.reply);
  if (!can) return { status: 'manual', error: 'This account cannot send replies from here. Copy the text and send it on the network.' };
  try {
    const to = { external_id: item.external_id, handle: item.author_handle, name: item.author };
    await (via === 'dm' ? ad.sendDm : ad.reply).call(ad, { account: acc, cfg: accountConfig(acc), text, to });
    return { status: 'sent', error: '' };
  } catch (e) { return { status: 'failed', error: String(e.message).slice(0, 300) }; }
}

async function deliverChannel(ch, acc, item, text, via) {
  const row = get('SELECT meta, author_handle, contact_id FROM inbox_items WHERE id=?', item.id);
  const meta = jparse(row?.meta, {});
  const isPrivate = via === 'dm' && item.kind !== 'dm';
  const fn = via === 'dm' ? (isPrivate && ch.privateReply) || ch.sendDm : ch.reply;
  if (!fn) return { status: 'manual', error: 'This network does not let apps send that. Send it on the network.' };
  if (isPrivate && ch.oneMessagePerComment && meta.messaged) return { status: 'manual', error: 'Only one private message is allowed per comment until the person answers.' };
  try {
    const r = await fn.call(ch, { account: acc, cfg: accountConfig(acc), text, item: { ...item, author_handle: row.author_handle }, meta });
    if (isPrivate) {
      run('UPDATE inbox_items SET meta=? WHERE id=?', JSON.stringify({ ...meta, messaged: true, ...(r?.recipient_id ? { recipient_id: r.recipient_id } : {}) }), item.id);
      if (r?.handle) {
        run('UPDATE inbox_items SET author_handle=? WHERE id=?', r.handle, item.id);
        if (row.contact_id) run('UPDATE contacts SET handle=? WHERE id=?', r.handle, row.contact_id);
      }
    }
    return { status: 'sent', error: '' };
  } catch (e) { return { status: 'failed', error: String(e.message).slice(0, 300) }; }
}

export async function replyTo(ws, member, itemId, text, via = 'reply', template = null) {
  const item = get('SELECT * FROM inbox_items WHERE id=? AND ws=?', itemId, ws);
  if (!item) throw notFound();
  let r;
  if (template) {
    // A WhatsApp template: the way to message someone after the 24-hour window.
    const acc = item.account_id ? get('SELECT * FROM accounts WHERE id=? AND ws=?', item.account_id, ws) : null;
    if (acc?.adapter !== 'whatsapp') throw bad('Templates are only for WhatsApp.');
    try { const sent = await WA.sendTemplate(acc, item.author_handle, template); text = sent.text; r = { status: 'sent', error: '' }; }
    catch (e) { r = { status: 'failed', error: String(e.message).slice(0, 300) }; text = text || `[${template.name}]`; }
    via = 'dm';
  } else {
    if (!String(text || '').trim()) throw bad('Write a reply first.');
    r = await deliver(item, text, via === 'dm' ? 'dm' : 'reply');
  }
  run('INSERT INTO inbox_replies(item_id,member_id,body,sent_at,status,error,via) VALUES(?,?,?,?,?,?,?)', itemId, member?.id ?? null, text, now(), r.status, r.error, via);
  if (r.status !== 'failed') run(`UPDATE inbox_items SET status=CASE WHEN status='open' THEN 'done' ELSE status END, first_reply_at=COALESCE(first_reply_at,?) WHERE id=?`, now(), itemId);
  audit(ws, member?.id, 'inbox.reply', `#${itemId} ${r.status}`);
  return { ...r, item: getItem(itemId) };
}

// ---------- Automations ----------
// steps: [{type:'reply_comment'|'send_dm'|'ask'|'tag'|'lead'|'assign', text, field, tag, member_id}]
export function matches(auto, body) {
  const kws = jparse(auto.keywords, []).map((k) => String(k).toLowerCase().trim()).filter(Boolean);
  if (!kws.length) return true;
  const t = String(body || '').toLowerCase();
  const word = (k) => new RegExp(`(^|[^\\p{L}\\p{N}])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(t);
  if (auto.match_mode === 'all') return kws.every(word);
  if (auto.match_mode === 'exact') return kws.some((k) => t.trim() === k);
  return kws.some(word);
}

function vars(item, contact, extra = {}) {
  return { first_name: firstName(item.author), name: item.author, handle: item.author_handle, ...jparse(contact?.fields, {}), email: contact?.email || '', ...extra };
}

// Run steps starting at `from`. Stops (and remembers where) at an "ask" step. Returns a log of what happened.
async function execute(ws, auto, item, contact, from, dry) {
  const steps = jparse(auto.steps, []);
  const log = [];
  const acc = item.account_id ? get('SELECT adapter FROM accounts WHERE id=?', item.account_id) : null;
  const oneMessage = item.kind === 'comment' && item.source === 'collected' && CHANNELS[acc?.adapter]?.oneMessagePerComment;
  let held = '';
  for (let i = from; i < steps.length; i++) {
    const s = steps[i];
    let text = fill(s.text, vars(item, contact));
    if (oneMessage && ['send_dm', 'ask'].includes(s.type)) {
      // Join this message with the next private one, so both arrive.
      if (s.type === 'send_dm' && steps.slice(i + 1).some((n) => ['send_dm', 'ask'].includes(n.type)) && !steps.slice(0, i).some((n) => n.type === 'ask')) { held += text + '\n\n'; continue; }
      text = held + text; held = '';
    }
    if (s.type === 'reply_comment' || s.type === 'send_dm') {
      const via = s.type === 'send_dm' ? 'dm' : 'reply';
      if (dry) log.push({ step: i, type: s.type, text, status: 'would send' });
      else {
        const r = await deliver(item, text, via, true);
        run('INSERT INTO inbox_replies(item_id,member_id,body,sent_at,status,error,automated,via) VALUES(?,?,?,?,?,?,1,?)', item.id, null, text, now(), r.status, r.error, via);
        log.push({ step: i, type: s.type, text, status: r.status, error: r.error });
      }
    } else if (s.type === 'ask') {
      if (dry) log.push({ step: i, type: 'ask', text, status: 'would ask for ' + (s.field || 'email') });
      else {
        const r = await deliver(item, text, 'dm', true);
        run('INSERT INTO inbox_replies(item_id,member_id,body,sent_at,status,error,automated,via) VALUES(?,?,?,?,?,?,1,?)', item.id, null, text, now(), r.status, r.error, 'dm');
        log.push({ step: i, type: 'ask', text, status: r.status });
        return { log, waiting: { step: i, field: s.field || 'email' } };
      }
      return { log, waiting: { step: i, field: s.field || 'email' } };
    } else if (s.type === 'tag') {
      if (!dry && contact) addTag('contacts', contact.id, s.tag);
      if (!dry) addTag('inbox_items', item.id, s.tag);
      log.push({ step: i, type: 'tag', text: s.tag, status: dry ? 'would tag' : 'tagged' });
    } else if (s.type === 'lead') {
      if (!dry && contact) run('UPDATE contacts SET lead=1 WHERE id=?', contact.id);
      log.push({ step: i, type: 'lead', status: dry ? 'would mark as lead' : 'marked as lead' });
    } else if (s.type === 'assign') {
      if (!dry && s.member_id) run('UPDATE inbox_items SET assignee=? WHERE id=?', +s.member_id, item.id);
      log.push({ step: i, type: 'assign', status: dry ? 'would assign' : 'assigned' });
    }
  }
  return { log, waiting: null };
}

export async function runAutomations(ws, item, { dry = false } = {}) {
  // 1. A waiting conversation (we asked for an email) takes priority over new triggers.
  if (!dry && item.kind === 'dm' && item.author_handle) {
    const waiting = get(`SELECT r.*, a.steps, a.name aname FROM automation_runs r JOIN automations a ON a.id=r.automation_id
      JOIN inbox_items i ON i.id=r.item_id WHERE r.ws=? AND r.status='waiting' AND a.active=1 AND r.at>? AND i.author_handle=? AND IFNULL(i.account_id,0)=IFNULL(?,0) ORDER BY r.id DESC`, ws, now() - DAY, item.author_handle, item.account_id);
    if (waiting) return resumeWaiting(ws, waiting, item);
  }
  const autos = all('SELECT * FROM automations WHERE ws=? AND active=1 AND trigger=? AND (account_id IS NULL OR account_id=?)', ws, item.kind, item.account_id ?? 0);
  const results = [];
  for (const a of autos) {
    if (!matches(a, item.body)) continue;
    const contact = item.contact_id ? get('SELECT * FROM contacts WHERE id=?', item.contact_id) : null;
    if (!dry && a.once_per_contact && contact && get('SELECT 1 x FROM automation_runs WHERE automation_id=? AND contact_id=?', a.id, contact.id)) continue;
    // Recorded before anything is sent: a second message arriving meanwhile must see this run.
    const runId = dry ? 0 : Number(run('INSERT INTO automation_runs(ws,automation_id,item_id,contact_id,at,result,status) VALUES(?,?,?,?,?,?,?)', ws, a.id, item.id, contact?.id ?? null, now(), '[]', 'running').lastInsertRowid);
    const r = await execute(ws, a, item, contact, 0, dry);
    if (!dry) {
      run('UPDATE automation_runs SET result=?,status=?,step_idx=?,waiting_field=? WHERE id=?', JSON.stringify(r.log).slice(0, 2000), r.waiting ? 'waiting' : 'done', r.waiting?.step ?? 0, r.waiting?.field ?? '', runId);
      run('UPDATE automations SET runs=runs+1 WHERE id=?', a.id);
      run('UPDATE inbox_items SET automated=1 WHERE id=?', item.id);
    }
    results.push({ automation: a.name, id: a.id, ...r });
    break; // first matching automation wins, so one message never triggers two flows
  }
  return results[0] || null;
}

async function resumeWaiting(ws, run0, item) {
  const field = run0.waiting_field || 'email';
  const val = String(item.body).trim();
  const contact = item.contact_id ? get('SELECT * FROM contacts WHERE id=?', item.contact_id) : null;
  const valid = field === 'email' ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val.match(/[^\s@]+@[^\s@]+\.[^\s@]+/)?.[0] || '') : val.length > 1;
  const auto = get('SELECT * FROM automations WHERE id=?', run0.automation_id);
  // Claim the run, so two messages arriving together cannot both answer it.
  if (!run(`UPDATE automation_runs SET status='running' WHERE id=? AND status='waiting'`, run0.id).changes) return null;
  if (!valid) {
    // Ask once more, then leave the person alone.
    const again = !String(run0.result).includes('"retried"');
    run('UPDATE automation_runs SET status=?,result=? WHERE id=?', again ? 'waiting' : 'done', JSON.stringify([{ retried: true }]), run0.id);
    if (!again) return null;
    const r = await deliver(item, `That does not look like a valid ${field}. Please try again.`, 'dm', true);
    run('INSERT INTO inbox_replies(item_id,body,sent_at,status,error,automated,via) VALUES(?,?,?,?,?,1,?)', item.id, `That does not look like a valid ${field}. Please try again.`, now(), r.status, r.error, 'dm');
    return { automation: auto.name, id: auto.id, log: [{ type: 'ask', status: 'invalid answer, asked again' }], waiting: { step: run0.step_idx, field } };
  }
  const clean = field === 'email' ? val.match(/[^\s@]+@[^\s@]+\.[^\s@]+/)[0] : val.slice(0, 200);
  if (contact) {
    if (field === 'email') run('UPDATE contacts SET email=?,lead=1 WHERE id=?', clean, contact.id);
    else if (field === 'phone') run('UPDATE contacts SET phone=?,lead=1 WHERE id=?', clean, contact.id);
    else { const f = jparse(contact.fields, {}); f[field] = clean; run('UPDATE contacts SET fields=?,lead=1 WHERE id=?', JSON.stringify(f), contact.id); }
  }
  const fresh = contact ? get('SELECT * FROM contacts WHERE id=?', contact.id) : null;
  const r = await execute(ws, auto, item, fresh, run0.step_idx + 1, false);
  run('UPDATE automation_runs SET status=?,step_idx=?,waiting_field=?,result=? WHERE id=?', r.waiting ? 'waiting' : 'done', r.waiting?.step ?? run0.step_idx, r.waiting?.field ?? '',
    JSON.stringify([{ captured: field }, ...r.log]).slice(0, 2000), run0.id);
  run('UPDATE inbox_items SET automated=1 WHERE id=?', item.id);
  return { automation: auto.name, id: auto.id, captured: { field, value: clean }, ...r };
}

// Dry run for the tester: never sends, never writes.
export async function testAutomation(ws, autoDraft, sample) {
  const item = { id: 0, ws, kind: sample.kind || autoDraft.trigger, author: sample.author || 'Sam Taylor', author_handle: 'sam', body: sample.body || '', account_id: null, contact_id: null };
  if (!matches({ keywords: JSON.stringify(autoDraft.keywords || []), match_mode: autoDraft.match_mode || 'any' }, item.body)) return { matched: false, log: [] };
  const r = await execute(ws, { steps: JSON.stringify(autoDraft.steps || []) }, item, null, 0, true);
  return { matched: true, ...r };
}

// ---------- Broadcast (direct message to every contact with a tag) ----------
export async function broadcast(ws, member, { account_id, tag, body, template }) {
  const acc = get('SELECT * FROM accounts WHERE id=? AND ws=?', +account_id, ws);
  if (!acc) throw bad('Pick an account.');
  if (template && acc.adapter !== 'whatsapp') throw bad('Templates are only for WhatsApp.');
  if (!template && !String(body || '').trim()) throw bad('Write the message.');
  const ad = ADAPTERS[acc.adapter];
  let shown = body, why = '';
  const contacts = all('SELECT * FROM contacts WHERE ws=? AND network=?', ws, acc.network).filter((c) => !tag || jparse(c.tags, []).includes(tag));
  let sent = 0, failed = 0, manual = 0;
  for (const c of contacts) {
    if (!ad?.sendDm || (!c.handle && acc.adapter !== 'sandbox')) { manual++; continue; }
    if (template) {
      try {
        const vars = { first_name: firstName(c.name), name: c.name, handle: c.handle };
        const out = await WA.sendTemplate(acc, c.handle, { ...template, params: (template.params || []).map((x) => fill(x, vars)) });
        if (shown === undefined || shown === body) shown = `${out.label}: ${out.text}`;
        sent++;
      } catch (e) { failed++; why = why || String(e.message).slice(0, 200); }
      continue;
    }
    try { await ad.sendDm({ account: acc, cfg: accountConfig(acc), text: fill(body, { first_name: firstName(c.name), name: c.name, handle: c.handle }), to: { handle: c.handle, name: c.name } }); sent++; }
    catch { failed++; }
  }
  const id = Number(run('INSERT INTO broadcasts(ws,account_id,tag,body,sent,failed,manual,created_at) VALUES(?,?,?,?,?,?,?,?)', ws, acc.id, tag || '', shown || template?.name || '', sent, failed, manual, now()).lastInsertRowid);
  audit(ws, member?.id, 'broadcast', `#${id} sent ${sent}`);
  return { id, audience: contacts.length, sent, failed, manual, ...(why ? { why } : {}) };
}
