// Posts: saving, queue slots, link tracking, approvals, publishing, retries, recycling.
import './env.js';
import { join } from 'node:path';
import { db, get, all, run, tx, DATA, audit } from './db.js';
import { ADAPTERS, mediaProblem } from './adapters.js';
import { open } from './secrets.js';
import { NETWORKS } from './networks.js';
import { cleanSettings, missing } from './settings.js';
import { checkPost, URL_RE, lengthFor } from './text.js';
import { PUBLIC_URL } from './hosting.js';
import { now, DAY, jparse, bad, notFound, code, slugify, zonedParts, zonedToEpoch, int, likeText } from './util.js';

export const PORT = Number(process.env.PORT || 3611);
export const baseUrl = (ws) => (ws?.public_base_url || PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
export const wsRow = (id) => get('SELECT * FROM workspaces WHERE id=?', id);

export function accountConfig(a) {
  return { ...jparse(a.config_public, {}), ...jparse(open(a.secret), {}) };
}

// ---------- Reading ----------
function enrich(p) {
  if (!p) return null;
  const targets = all(`SELECT t.*, a.network, a.name AS account_name, a.handle, a.adapter, a.color AS account_color
    FROM post_targets t JOIN accounts a ON a.id=t.account_id WHERE t.post_id=? ORDER BY t.id`, p.id);
  return { ...p, media: jparse(p.media, []), targets: targets.map((t) => ({ ...t, settings: jparse(t.settings, {}) })) };
}
export const getPost = (id) => enrich(get('SELECT * FROM posts WHERE id=?', id));

export function listPosts(ws, q = {}) {
  const where = ['p.ws=?'], args = [ws];
  if (q.status) { const st = String(q.status).split(','); where.push(`p.status IN (${st.map(() => '?').join(',')})`); args.push(...st); }
  if (q.from) { where.push('COALESCE(p.published_at,p.scheduled_at,p.created_at)>=?'); args.push(+q.from); }
  if (q.to) { where.push('COALESCE(p.published_at,p.scheduled_at,p.created_at)<?'); args.push(+q.to); }
  if (q.campaign_id) { where.push('p.campaign_id=?'); args.push(+q.campaign_id); }
  if (q.account_id) { where.push('EXISTS(SELECT 1 FROM post_targets t WHERE t.post_id=p.id AND t.account_id=?)'); args.push(+q.account_id); }
  if (q.q) { where.push(`p.body LIKE ? ESCAPE '\\'`); args.push(`%${likeText(q.q)}%`); }
  const order = q.order === 'desc' ? 'DESC' : 'ASC';
  const rows = all(`SELECT p.* FROM posts p WHERE ${where.join(' AND ')}
    ORDER BY COALESCE(p.scheduled_at,p.published_at,p.created_at) ${order} LIMIT ${Math.min(+q.limit || 500, 2000)}`, ...args);
  return rows.map(enrich);
}

// ---------- Queue slots ----------
export function nextSlot(wsId, accountId, after = now()) {
  const ws = wsRow(wsId);
  const slots = all('SELECT * FROM slots WHERE account_id=? ORDER BY dow, minute', accountId);
  if (!slots.length) throw bad('This account has no posting times yet. Add some under Queue.');
  const taken = all(`SELECT p.scheduled_at s FROM posts p JOIN post_targets t ON t.post_id=p.id
    WHERE t.account_id=? AND p.status IN ('scheduled','pending_approval','approved') AND p.scheduled_at IS NOT NULL`, accountId).map((r) => r.s);
  const start = zonedParts(after, ws.tz);
  const cands = [];
  for (let d = 0; d <= 70; d++) {
    const day = zonedParts(zonedToEpoch(start.y, start.mo, start.d + d, 12, 0, ws.tz), ws.tz);
    for (const s of slots.filter((x) => x.dow === day.dow)) {
      const at = zonedToEpoch(day.y, day.mo, day.d, Math.floor(s.minute / 60), s.minute % 60, ws.tz);
      if (at > after + 30000 && !taken.some((t) => Math.abs(t - at) < 60000)) cands.push(at);
    }
    if (cands.length) break;
  }
  if (!cands.length) throw bad('No free queue slot in the next 10 weeks. Add more posting times.');
  return Math.min(...cands);
}

// ---------- Saving ----------
export const inRange = (ms) => ms > 0 && ms < Date.UTC(2200, 0, 1); // far later dates cannot even be written out
const STATUS_EDITABLE = ['draft', 'pending_approval', 'approved', 'scheduled', 'rejected', 'failed'];

// Sending can take minutes (video). Changing the post then would send it twice, or mark new words as posted when the old ones were.
export function assertIdle(id) {
  if (locks.has(Number(id))) throw bad('This post is being sent right now. Wait until it finishes, then try again.');
}

export function savePost(wsId, member, input) {
  const ws = wsRow(wsId);
  const targets = (Array.isArray(input.targets) ? input.targets : []).filter((t) => t && typeof t === 'object');
  if (input.scheduled_at && !inRange(+input.scheduled_at)) throw bad('That date is not one that can be scheduled.');
  const mode = input.mode || 'draft';
  const body = String(input.body ?? '');
  const own = (table, id) => !!get(`SELECT 1 x FROM ${table} WHERE id=? AND ws=?`, +id || 0, wsId);
  const mediaIds = (Array.isArray(input.media) ? input.media : []).map(Number).filter((id) => own('media', id));
  const accIds = [...new Set(targets.map((t) => +t.account_id))];
  if (mode !== 'draft' && !accIds.length) throw bad('Pick at least one account.');
  if (mode !== 'draft' && !body.trim() && !mediaIds.length) throw bad('Write something or add media first.');
  const accounts = accIds.map((id) => {
    const a = get('SELECT * FROM accounts WHERE id=? AND ws=?', id, wsId);
    if (!a) throw bad('Unknown account.');
    if (NETWORKS[a.network]?.messaging && mode !== 'draft') throw bad(`${a.name} is for conversations only: ${NETWORKS[a.network].label} has no feed to post to.`);
    return a;
  });

  // Per-account settings: keep only known fields, and check what a post cannot go out without.
  const settingsOf = new Map(accounts.map((a) => {
    const t = targets.find((x) => +x.account_id === a.id);
    return [a.id, cleanSettings(a.adapter, t?.settings, { choices: jparse(open(a.secret), {}).choices || [] })];
  }));
  if (mode !== 'draft') for (const a of accounts) { const why = missing(a.adapter, accountConfig(a), settingsOf.get(a.id), mediaIds.length); if (why) throw bad(`${a.name}: ${why}`); }

  // Block hard errors (over the limit) for anything that will go out.
  if (mode !== 'draft') {
    for (const a of accounts) {
      const t = targets.find((x) => +x.account_id === a.id);
      const txt = t?.body_override || body;
      const media = mediaIds.map((id) => get('SELECT mime,alt FROM media WHERE id=? AND ws=?', id, wsId)).filter(Boolean);
      const final = prepareText({ id: +input.id || 999999, link: String(input.link || ''), link_mode: input.link_mode, campaign_id: own('campaigns', input.campaign_id) ? +input.campaign_id : null, body }, { body_override: t?.body_override || '' }, a, ws, true);
      const errs = checkPost({ network: a.network, text: final || txt, mediaCount: media.length }).filter((c) => c.level === 'error');
      if (errs.length) throw bad(`${a.name}: ${errs[0].msg}`);
      const why = mediaProblem(a.adapter, media, settingsOf.get(a.id));
      if (why) throw bad(`${a.name}: ${why}`);
    }
  }

  const needsReview = !!ws.require_approval && member?.role === 'editor';
  const base = {
    title: String(input.title || '').slice(0, 120), body, media: JSON.stringify(mediaIds), first_comment: String(input.first_comment || ''),
    link: String(input.link || ''), link_mode: ['', 'none', 'utm', 'short'].includes(input.link_mode) ? input.link_mode : '',
    campaign_id: own('campaigns', input.campaign_id) ? +input.campaign_id : null, category_id: own('categories', input.category_id) ? +input.category_id : null,
    recycle_days: Math.min(3650, Math.max(0, int(input.recycle_days))), notes: String(input.notes || ''),
  };

  const writeOne = (existingId, accountList, scheduledAt, status, groupId) => {
    const t0 = now();
    let id = existingId;
    if (id) {
      const cur = get('SELECT status FROM posts WHERE id=? AND ws=?', id, wsId);
      if (!cur) throw notFound('Post not found');
      assertIdle(id);
      if (!STATUS_EDITABLE.includes(cur.status)) throw bad('Published posts cannot be edited. Duplicate it instead.');
      // Saving rebuilds the list of accounts, so one that already has the post would be sent it again.
      if (get(`SELECT 1 x FROM post_targets WHERE post_id=? AND status IN ('published','manual_due')`, id)) throw bad('Part of this post has already gone out. Duplicate it to change the rest.');
      run(`UPDATE posts SET title=?,body=?,media=?,first_comment=?,link=?,link_mode=?,campaign_id=?,category_id=?,recycle_days=?,notes=?,
        status=?,scheduled_at=?,updated_at=? WHERE id=?`, base.title, base.body, base.media, base.first_comment, base.link, base.link_mode,
        base.campaign_id, base.category_id, base.recycle_days, base.notes, status, scheduledAt, t0, id);
      run('DELETE FROM post_targets WHERE post_id=?', id);
    } else {
      id = Number(run(`INSERT INTO posts(ws,group_id,title,body,status,scheduled_at,media,first_comment,link,link_mode,campaign_id,category_id,
        recycle_days,notes,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, wsId, groupId || '', base.title, base.body,
        status, scheduledAt, base.media, base.first_comment, base.link, base.link_mode, base.campaign_id, base.category_id, base.recycle_days,
        base.notes, member?.id ?? null, t0, t0).lastInsertRowid);
    }
    for (const a of accountList) {
      const t = targets.find((x) => +x.account_id === a.id);
      run('INSERT INTO post_targets(post_id,account_id,body_override,settings) VALUES(?,?,?,?)', id, a.id, String(t?.body_override || ''), JSON.stringify(settingsOf.get(a.id) || {}));
    }
    return id;
  };

  return tx(() => {
    const ids = [];
    const when = input.scheduled_at ? +input.scheduled_at : null;
    if (mode === 'draft') {
      ids.push(writeOne(input.id, accounts, when, 'draft'));
    } else if (mode === 'queue') {
      if (input.id) throw bad('Queue mode creates new posts. Save a draft and queue a copy.');
      const gid = code(8);
      for (const a of accounts) {
        const at = nextSlot(wsId, a.id, now());
        ids.push(writeOne(null, [a], at, needsReview ? 'pending_approval' : 'scheduled', gid));
        // Reserve this slot for the next account loop iteration within the same transaction.
      }
    } else if (mode === 'now') {
      if (needsReview) throw bad('This workspace needs approval before posting. Use "Send for approval".');
      ids.push(writeOne(input.id, accounts, now(), 'scheduled'));
    } else if (mode === 'approval') {
      ids.push(writeOne(input.id, accounts, when, 'pending_approval'));
    } else if (mode === 'schedule') {
      if (!when) throw bad('Pick a date and time.');
      if (when < now() - 60000) throw bad('That time has already passed.');
      ids.push(writeOne(input.id, accounts, when, needsReview ? 'pending_approval' : 'scheduled'));
    } else throw bad('Unknown save mode.');
    for (const id of ids) {
      audit(wsId, member?.id, 'post.save', `#${id} ${mode}`);
      if (get('SELECT status FROM posts WHERE id=?', id).status === 'pending_approval')
        run(`INSERT INTO post_comments(post_id,member_id,kind,body,created_at) VALUES(?,?,?,?,?)`, id, member?.id ?? null, 'request', 'Sent for approval', now());
    }
    return ids.map(getPost);
  });
}

export function duplicatePost(wsId, member, id) {
  const p = getPost(id);
  if (!p || p.ws !== wsId) throw notFound();
  return savePost(wsId, member, {
    body: p.body, media: p.media, first_comment: p.first_comment, link: p.link, link_mode: p.link_mode, campaign_id: p.campaign_id,
    category_id: p.category_id, title: p.title ? p.title + ' (copy)' : '', targets: p.targets.map((t) => ({ account_id: t.account_id, body_override: t.body_override, settings: t.settings })),
    mode: 'draft',
  })[0];
}

// ---------- Approvals ----------
// Approving long after the planned time must not send it that instant: it waits for a new time.
export const approvedStatus = (p) => (p.scheduled_at && p.scheduled_at > now() - 3600000 ? 'scheduled' : 'approved');
export function review(wsId, member, id, decision, text = '') {
  const p = get('SELECT * FROM posts WHERE id=? AND ws=?', id, wsId);
  if (!p) throw notFound();
  if (p.status !== 'pending_approval') throw bad('This post is not waiting for approval.');
  if (!['owner', 'approver'].includes(member?.role)) throw bad('Only an owner or approver can decide.');
  if (decision === 'reject' && !String(text).trim()) throw bad('Say what needs to change.');
  const status = decision === 'approve' ? approvedStatus(p) : 'rejected';
  run('UPDATE posts SET status=?,reviewed_by=?,updated_at=? WHERE id=?', status, member.id, now(), id);
  run('INSERT INTO post_comments(post_id,member_id,kind,body,created_at) VALUES(?,?,?,?,?)', id, member.id, decision, String(text).slice(0, 1000), now());
  audit(wsId, member.id, 'post.' + decision, `#${id}`);
  return getPost(id);
}
export function comment(wsId, member, id, text) {
  if (!get('SELECT 1 x FROM posts WHERE id=? AND ws=?', id, wsId)) throw notFound();
  if (!String(text || '').trim()) throw bad('Write a comment first.');
  run('INSERT INTO post_comments(post_id,member_id,kind,body,created_at) VALUES(?,?,?,?,?)', id, member?.id ?? null, 'comment', String(text).slice(0, 1000), now());
}
export const comments = (id) => all(`SELECT c.*, COALESCE(m.name, NULLIF(c.author,'')) member_name, m.color member_color FROM post_comments c LEFT JOIN members m ON m.id=c.member_id WHERE post_id=? ORDER BY c.id`, id);

// ---------- Link tracking ----------
function addUtm(u, { network, medium, campaign, content }) {
  try {
    const x = new URL(u);
    const set = (k, v) => { if (v && !x.searchParams.has(k)) x.searchParams.set(k, v); };
    set('utm_source', network); set('utm_medium', medium); set('utm_campaign', campaign); set('utm_content', content);
    return x.toString();
  } catch { return u; }
}

// preview: work out the length only, without making a short link.
export function prepareText(post, target, account, ws, preview = false) {
  let text = target.body_override || post.body || '';
  if (post.link && !text.includes(post.link)) text = `${text}${text ? '\n\n' : ''}${post.link}`;
  const mode = post.link_mode || ws.link_mode || 'utm';
  if (mode === 'none') return text;
  const camp = post.campaign_id ? get('SELECT * FROM campaigns WHERE id=?', post.campaign_id) : null;
  const meta = { network: account.network, medium: ws.utm_medium || 'social', campaign: camp ? (camp.utm_campaign || slugify(camp.name)) : '', content: `post-${post.id}` };
  const own = baseUrl(ws) + '/s/';
  return text.replace(URL_RE, (raw) => {
    const m = raw.match(/[.,;:!?]+$/);
    const trail = m ? m[0] : '';
    const u = trail ? raw.slice(0, -trail.length) : raw;
    if (u.startsWith(own)) return raw;
    const tagged = addUtm(u, meta);
    if (mode !== 'short') return tagged + trail;
    if (preview) return own + 'xxxxxx' + trail;
    const c = code(6);
    run('INSERT INTO links(ws,code,url,post_id,target_id,campaign_id,network,created_at) VALUES(?,?,?,?,?,?,?,?)', ws.id, c, tagged, post.id, target.id, post.campaign_id, account.network, now());
    return own + c + trail;
  });
}

// ---------- Publishing ----------
const locks = new Set();
export const mediaPath = (m) => `/media/${m.id}/${encodeURIComponent(m.filename)}?k=${m.file.split('.')[0]}`;
export function mediaFor(ids, ws) {
  return ids.map((id) => get('SELECT * FROM media WHERE id=? AND ws=?', id, ws.id)).filter(Boolean).map((m) => ({
    id: m.id, path: join(DATA, 'media', m.file), mime: m.mime, filename: m.filename, alt: m.alt, url: `${baseUrl(ws)}${mediaPath(m)}`,
  }));
}

async function publishTarget(post, t, ws) {
  const account = get('SELECT * FROM accounts WHERE id=?', t.account_id);
  const adapter = ADAPTERS[account?.adapter];
  let text;
  try {
    if (!account || !adapter) throw new Error('Account or connection missing.');
    if (!account.active) throw new Error('This account is switched off.');
    text = prepareText(post, t, account, ws);
    const over = lengthFor(account.network, text) - (NETWORKS[account.network]?.limit ?? 1e9);
    if (over > 0) throw new Error(`Text is ${over} characters over the ${account.network} limit after link tracking was added.`);
    const ctx = { account, cfg: accountConfig(account), text, media: mediaFor(post.media, ws), firstComment: post.first_comment, postId: post.id, title: post.title, link: post.link, settings: jparse(t.settings, {}) };
    const unfit = mediaProblem(account.adapter, ctx.media, ctx.settings);
    if (unfit) throw new Error(unfit);
    // Written down before anything leaves, so a crash part way is not answered by sending it again.
    run(`UPDATE post_targets SET status='sending' WHERE id=?`, t.id);
    const r = await adapter.publish(ctx);
    run(`UPDATE post_targets SET status='published',external_id=?,external_url=?,error='',published_at=?,final_text=?,attempts=attempts+1 WHERE id=?`,
      r.id || '', r.url || '', now(), text, t.id);
    if (post.first_comment && adapter.reply && r.id && account.adapter !== 'sandbox' && ctx.settings.format !== 'story') { // stories take no comments
      try { await adapter.reply({ ...ctx, text: post.first_comment, to: { external_id: r.id } }); } catch (e) { run('UPDATE post_targets SET error=? WHERE id=?', 'Posted, but the first comment failed: ' + e.message, t.id); }
    }
  } catch (e) {
    if (e.manual) {
      run(`UPDATE post_targets SET status='manual_due',final_text=?,error=? WHERE id=?`, text ?? (account ? prepareText(post, t, account, ws) : post.body), e.note || '', t.id);
    } else run(`UPDATE post_targets SET status='failed',error=?,attempts=attempts+1 WHERE id=?`, String(e.message).slice(0, 400), t.id);
  }
}

export function recompute(id) {
  const p = get('SELECT * FROM posts WHERE id=?', id);
  if (!p) return;
  const st = all('SELECT status FROM post_targets WHERE post_id=?', id).map((r) => r.status);
  let status = p.status, publishedAt = p.published_at;
  if (!st.length) return;
  if (st.includes('pending') || st.includes('sending')) status = 'scheduled';
  else if (st.includes('manual_due')) status = 'manual_due';
  else if (st.every((s) => s === 'published')) { status = 'published'; publishedAt = publishedAt || now(); }
  else if (st.includes('published')) status = 'partial';
  else status = 'failed';
  run('UPDATE posts SET status=?,published_at=?,updated_at=? WHERE id=?', status, publishedAt, now(), id);
  if (status === 'published' && p.recycle_days > 0 && p.recycle_count < 12) recycle(id);
}

function recycle(id) {
  const p = get('SELECT * FROM posts WHERE id=?', id);
  const at = now() + p.recycle_days * DAY;
  const nid = Number(run(`INSERT INTO posts(ws,group_id,title,body,status,scheduled_at,media,first_comment,link,link_mode,campaign_id,category_id,recycle_days,
    recycle_count,parent_id,notes,created_by,created_at,updated_at) VALUES(?,?,?,?,'scheduled',?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, p.ws, p.group_id, p.title, p.body, at, p.media,
    p.first_comment, p.link, p.link_mode, p.campaign_id, p.category_id, p.recycle_days, p.recycle_count + 1, p.id, 'Evergreen repeat', p.created_by, now(), now()).lastInsertRowid);
  for (const t of all('SELECT * FROM post_targets WHERE post_id=?', id)) run('INSERT INTO post_targets(post_id,account_id,body_override,settings) VALUES(?,?,?,?)', nid, t.account_id, t.body_override, t.settings || '{}');
  run('UPDATE posts SET recycle_days=0 WHERE id=?', id);
}

export async function publishPost(id) {
  if (locks.has(id)) return;
  locks.add(id);
  try {
    const p = getPost(id);
    if (!p || !['scheduled', 'failed', 'partial'].includes(p.status)) return;
    const ws = wsRow(p.ws);
    run(`UPDATE post_targets SET status='pending' WHERE post_id=? AND status='failed'`, id);
    for (const t of all(`SELECT * FROM post_targets WHERE post_id=? AND status='pending'`, id)) await publishTarget(p, t, ws);
    // One automatic retry five minutes later for targets that failed on their first attempt.
    const retry = all(`SELECT id FROM post_targets WHERE post_id=? AND status='failed' AND attempts<2`, id);
    if (retry.length) {
      for (const r of retry) run(`UPDATE post_targets SET status='pending' WHERE id=?`, r.id);
      run(`UPDATE posts SET status='scheduled',scheduled_at=?,updated_at=? WHERE id=?`, now() + 5 * 60000, now(), id);
    } else recompute(id);
  } finally { locks.delete(id); }
}

export function markManualPosted(wsId, targetId, url = '') {
  const t = get(`SELECT t.*, p.ws FROM post_targets t JOIN posts p ON p.id=t.post_id WHERE t.id=?`, targetId);
  if (!t || t.ws !== wsId) throw notFound();
  if (t.status !== 'manual_due') throw bad('This one is not waiting to be posted by hand.'); // otherwise it would get round approval
  run(`UPDATE post_targets SET status='published',external_url=?,published_at=? WHERE id=?`, String(url).slice(0, 500), now(), targetId);
  recompute(t.post_id);
}

export async function retryPost(wsId, id) {
  const p = get('SELECT * FROM posts WHERE id=? AND ws=?', id, wsId);
  if (!p) throw notFound();
  if (!['failed', 'partial'].includes(p.status)) throw bad('Nothing to retry.');
  run(`UPDATE post_targets SET status='pending' WHERE post_id=? AND status='interrupted'`, id);
  run(`UPDATE posts SET status='scheduled',scheduled_at=? WHERE id=?`, now(), id);
  await publishPost(id);
  return getPost(id);
}

// How many posts are being sent right now, so a shutdown can wait for them.
export const sending = () => locks.size;

// Called at startup. Whatever was mid-send when the program stopped may or may not have arrived: a person has to look.
export function recoverInterrupted() {
  const stuck = all(`SELECT id,post_id FROM post_targets WHERE status='sending'`);
  for (const t of stuck) run(`UPDATE post_targets SET status='interrupted',error=?,attempts=2 WHERE id=?`, 'PostAcross stopped while this was being sent. Check the network before retrying, so it is not posted twice.', t.id);
  for (const id of new Set(stuck.map((t) => t.post_id))) recompute(id);
  return stuck.length;
}

export async function tick() {
  const due = all(`SELECT id FROM posts WHERE status='scheduled' AND scheduled_at<=? ORDER BY scheduled_at LIMIT 20`, now());
  for (const d of due) {
    // An earlier post in this batch can take minutes (video), so look again: this one may have been moved or be waiting for its retry.
    if (!get(`SELECT 1 x FROM posts WHERE id=? AND status='scheduled' AND scheduled_at<=?`, d.id, now())) continue;
    try { await publishPost(d.id); } catch (e) { console.error('publish error', d.id, e.message); }
  }
  return due.length;
}

export function deletePost(wsId, id) {
  const p = get('SELECT * FROM posts WHERE id=? AND ws=?', id, wsId);
  if (!p) throw notFound();
  assertIdle(id);
  tx(() => {
    run('DELETE FROM post_metrics WHERE target_id IN (SELECT id FROM post_targets WHERE post_id=?)', id);
    run('DELETE FROM post_targets WHERE post_id=?', id);
    run('DELETE FROM post_comments WHERE post_id=?', id);
    // Post numbers are reused: nothing may keep pointing at this one.
    for (const t of ['feed_items', 'inbox_items']) run(`UPDATE ${t} SET post_id=NULL WHERE post_id=?`, id);
    run('UPDATE links SET post_id=NULL,target_id=NULL WHERE post_id=?', id);
    run('UPDATE posts SET parent_id=NULL WHERE parent_id=?', id);
    run('DELETE FROM posts WHERE id=?', id);
  });
}

// ---------- Bulk (CSV rows already parsed into objects) ----------
// What one spreadsheet row would become. Problems are listed, never guessed around.
function planRow(wsId, ws, accounts, r) {
  const errors = [], warnings = [];
  const text = String(r.text || r.body || r.caption || '');
  const names = String(r.accounts || r.account || r.networks || '').split(/[|;]/).map((s) => s.trim()).filter(Boolean);
  const matches = (a, n) => a.name.toLowerCase() === n || a.network === n || (a.handle || '').replace(/^@/, '').toLowerCase() === n.replace(/^@/, '');
  const picked = accounts.filter((a) => names.some((n) => matches(a, n.toLowerCase())));
  const unknown = names.filter((n) => !accounts.some((a) => matches(a, n.toLowerCase())));
  if (!names.length) errors.push('no account named');
  else if (unknown.length) errors.push(`no matching account for "${unknown.join('", "')}" (use account name, handle or network)`);
  let at = null;
  const raw = String(r.datetime || (r.date ? `${r.date} ${r.time || '09:00'}` : '')).trim();
  if (raw) {
    const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})/);
    const [y, mo, d, h, mi] = m ? m.slice(1).map(Number) : [];
    if (!m || mo < 1 || mo > 12 || d < 1 || new Date(Date.UTC(y, mo - 1, d)).getUTCDate() !== d || h > 23 || mi > 59) errors.push('date must look like 2026-01-31 14:30');
    else at = zonedToEpoch(y, mo, d, h, mi, ws.tz);
  }
  // "draft" always wins: a draft row is never scheduled, even when it has a date.
  const draft = String(r.status || '').trim().toLowerCase() === 'draft';
  const mode = draft ? 'draft' : String(r.queue || '').toLowerCase() === 'yes' || !raw ? 'queue' : 'schedule';
  if (mode === 'schedule' && at && at < now()) errors.push('that time has already passed');
  if (mode !== 'draft') {
    if (!text.trim()) errors.push('no text');
    for (const a of picked) {
      for (const c of checkPost({ network: a.network, text })) {
        if (c.level === 'error' && text.trim()) errors.push(`${a.name}: ${c.msg}`);
        else if (c.level === 'warn') warnings.push(`${a.name}: ${c.msg}`);
      }
      if (mode === 'queue' && !get('SELECT 1 x FROM slots WHERE account_id=?', a.id)) errors.push(`${a.name} has no posting times yet (add them under Queue)`);
    }
  }
  return { text, picked, at, mode, errors, warnings, link: r.link || '', first_comment: r.first_comment || '' };
}

export function bulkImport(wsId, member, rows, dry = false) {
  const accounts = all('SELECT * FROM accounts WHERE ws=? AND active=1', wsId);
  const ws = wsRow(wsId);
  const result = { created: 0, errors: [], rows: [], review: !!ws.require_approval && member?.role === 'editor' };
  rows.forEach((r, i) => {
    const plan = planRow(wsId, ws, accounts, r);
    const { picked, errors, warnings, text, at, mode } = plan;
    if (!errors.length && !dry) {
      try {
        savePost(wsId, member, { body: text, link: plan.link, first_comment: plan.first_comment, targets: picked.map((a) => ({ account_id: a.id })), scheduled_at: at, mode });
        result.created++;
      } catch (e) { errors.push(e.message); }
    }
    if (errors.length) result.errors.push({ row: i + 2, error: errors.join('; ') });
    result.rows.push({ row: i + 2, text, at, mode, accounts: picked.map((a) => ({ name: a.name, network: a.network })), errors, warnings, source: r });
  });
  return result;
}
