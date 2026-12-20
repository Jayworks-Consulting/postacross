// Alerts to the owner by email, Telegram, the ntfy app, or a notification on a device with PostAcross installed. One scan looks for what is new, so no other part of the
// app has to remember to raise an alert. Nothing from before alerts were switched on is reported. At most one alert
// every five minutes. Message text is never put in an alert; phone push carries counts only, because a topic is not private.
import './env.js';
import { get, all, setting, setSetting } from './db.js';
import { seal, open } from './secrets.js';
import { safeFetch } from './fetcher.js';
import { sendMail, emailOk } from './mail.js';
import * as WP from './webpush.js';
import { createHash } from 'node:crypto';
import { jparse, now, code, bad, DAY } from './util.js';

export const EVENTS = ['failed', 'approval', 'message', 'connection'];
const GAP = 5 * 60000;
const test = () => process.env.POSTACROSS_ALLOW_PRIVATE === '1';
const cfgOf = (ws) => jparse(open(setting(`alerts_${ws}`)), {});
const stateOf = (ws) => jparse(setting(`alerts_state_${ws}`), {});
const saveState = (ws, s) => setSetting(`alerts_state_${ws}`, JSON.stringify(s));
const anyOn = (c) => !!(c.email?.on || c.telegram?.on || c.push?.on || c.device?.on);
const deviceId = (endpoint) => createHash('sha256').update(endpoint).digest('hex').slice(0, 12);
const keep = (ws, c) => setSetting(`alerts_${ws}`, seal(JSON.stringify(c)));
// Start watching from now, when the first way of being told is switched on.
const begin = (ws) => saveState(ws, { since: now(), inbox_id: get('SELECT MAX(id) n FROM inbox_items').n || 0, keys: [] });

export function addDevice(ws, subscription, name) {
  const c = cfgOf(ws), was = anyOn(c), sub = WP.cleanSubscription(subscription);
  const list = (c.device?.list || []).filter((d) => d.endpoint !== sub.endpoint);
  if (list.length >= 10) throw bad('Up to 10 devices. Remove one you no longer use.');
  list.push({ ...sub, name: String(name || 'This device').slice(0, 60), added: now() });
  c.device = { on: true, list };
  keep(ws, c);
  if (!was) begin(ws);
  return view(ws);
}
function forget(ws, gone) {
  const c = cfgOf(ws);
  const list = (c.device?.list || []).filter((d) => !gone(d));
  c.device = { on: list.length > 0, list };
  keep(ws, c);
}
export function removeDevice(ws, id) { forget(ws, (d) => deviceId(d.endpoint) === id); return view(ws); }
const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

export function view(ws) {
  const c = cfgOf(ws), s = stateOf(ws);
  const { pass, ...email } = c.email || {};
  const { bot_token, ...telegram } = c.telegram || {};
  return { email: { ...email, pass_set: !!pass }, telegram: { ...telegram, token_set: !!bot_token }, push: c.push || {}, key: WP.publicKey(), devices: (c.device?.list || []).map((d) => ({ id: deviceId(d.endpoint), name: d.name, added: d.added })), events: Object.fromEntries(EVENTS.map((k) => [k, c.events?.[k] !== false])), error: s.error || '', sent_at: s.sent_at || null };
}

export function save(ws, body) {
  const c = cfgOf(ws), was = anyOn(c);
  const str = (v) => String(v ?? '').trim().slice(0, 300);
  if (body.email) {
    const e = body.email, prev = c.email || {};
    const next = { on: !!e.on, host: str(e.host), port: +e.port || 465, user: str(e.user), pass: str(e.pass) || prev.pass || '', from: str(e.from) || str(e.user), to: str(e.to) };
    // A saved password is only ever sent to the server it was typed for.
    if (!str(e.pass) && (next.host !== prev.host || next.user !== prev.user)) next.pass = '';
    if (next.on) {
      if (!/^[a-z0-9.-]+$/i.test(next.host)) throw bad('Enter the mail server, such as smtp.gmail.com.');
      if (![465, 587, 2525].includes(next.port) && !test()) throw bad('Use port 465 or 587.');
      if (!emailOk(next.from) || !emailOk(next.to)) throw bad('Enter a full email address to send from and to.');
      if (next.user && !next.pass) throw bad('Enter the mail password.');
    }
    c.email = next;
  }
  if (body.telegram) {
    const t = body.telegram, next = { on: !!t.on, bot_token: str(t.bot_token) || c.telegram?.bot_token || '', chat_id: str(t.chat_id) };
    if (next.on && !/^\d+:[\w-]+$/.test(next.bot_token)) throw bad('Paste the bot token from BotFather.');
    if (next.on && !/^(-?\d+|@\w+)$/.test(next.chat_id)) throw bad('Enter your chat ID, or press "Find it".');
    c.telegram = next;
  }
  if (body.push) c.push = { on: !!body.push.on, topic: c.push?.topic || `postacross-${code(20)}` };
  if (body.events) c.events = Object.fromEntries(EVENTS.map((k) => [k, body.events[k] !== false]));
  keep(ws, c);
  if (!was && anyOn(c)) begin(ws);
  return view(ws);
}

const api = (token, method) => `${(test() && process.env.POSTACROSS_TELEGRAM_API) || 'https://api.telegram.org'}/bot${token}/${method}`;

export async function findChat(ws, token) {
  const bot = String(token || '').trim() || cfgOf(ws).telegram?.bot_token;
  if (!/^\d+:[\w-]+$/.test(bot || '')) throw bad('Paste the bot token first.');
  const res = await safeFetch(api(bot, 'getUpdates?timeout=0&limit=100'));
  const r = await res.json().catch(() => ({}));
  if (!r.ok) throw bad(`Telegram said: ${r.description || res.status}`);
  const chat = (r.result || []).map((u) => u.message?.chat).filter((c) => c?.type === 'private').at(-1);
  if (!chat) throw bad('No message found. Open your bot in Telegram, send it "hello", then press Find it again.');
  return { chat_id: String(chat.id), name: [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username || '' };
}

const SENDERS = {
  email: (c, a) => sendMail(c, a.subject, a.text),
  async telegram(c, a) {
    const res = await safeFetch(api(c.bot_token, 'sendMessage'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: c.chat_id, text: `${a.subject}\n\n${a.text}`.slice(0, 4000) }) });
    const r = await res.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Telegram said: ${r.description || res.status}`);
  },
  // Counts only, like the other phone alerts: a lock screen is not private.
  async device(c, a, ws) {
    const gone = new Set(), errors = [];
    let sent = 0;
    for (const d of c.list || []) {
      try { if (await WP.push(d, { title: 'PostAcross', body: a.short, url: a.url || '/' }) === 'gone') gone.add(d.endpoint); else sent++; } catch (e) { errors.push(String(e.message)); }
    }
    if (gone.size) forget(ws, (d) => gone.has(d.endpoint));
    if (!sent) throw new Error(errors[0] || 'No device is receiving notifications any more. Turn them on again.');
  },
  async push(c, a) {
    const res = await safeFetch(`${(test() && process.env.POSTACROSS_NTFY) || 'https://ntfy.sh'}/${c.topic}`, { method: 'POST', headers: { title: 'PostAcross' }, body: a.short });
    if (!res.ok) throw new Error(`ntfy refused the alert (${res.status}).`);
  },
};

async function deliver(ws, cfg, alert) {
  const errors = [];
  let sent = 0;
  for (const k of Object.keys(SENDERS)) {
    if (!cfg[k]?.on) continue;
    try { await SENDERS[k](cfg[k], alert, ws); sent++; } catch (e) { errors.push(`${k}: ${String(e.message).slice(0, 200)}`); }
  }
  return { sent, error: errors.join(' ') };
}

export async function sendTest(ws, channel) {
  const c = cfgOf(ws);
  if (!SENDERS[channel] || !c[channel]?.on) throw bad('Save and switch this on first.');
  try { await SENDERS[channel](c[channel], { subject: 'PostAcross test alert', text: 'Alerts are working.', short: 'Test: alerts are working.' }, ws); }
  catch (e) { throw bad(e.message); }
  return { ok: true };
}

// What is new since the last alert. Returns lines grouped by kind, plus the keys that mark them as reported.
function collect(ws, cfg, s) {
  const wants = (k) => cfg.events?.[k] !== false;
  const seen = new Set(s.keys || []);
  const found = [];
  const add = (kind, key, line) => { if (wants(kind) && !seen.has(key)) found.push({ kind, key, line }); };
  for (const p of all(`SELECT id,title,body,status,updated_at FROM posts WHERE ws=? AND updated_at>=? AND status IN ('failed','partial','manual_due','pending_approval') ORDER BY updated_at`, ws, s.since)) {
    const name = `"${clip(p.title || p.body || 'media post', 60)}"`;
    if (p.status === 'pending_approval') { add('approval', `ap:${p.id}`, `Waiting for approval: ${name}`); continue; }
    const why = get(`SELECT error FROM post_targets WHERE post_id=? AND status='failed' LIMIT 1`, p.id)?.error;
    add('failed', `po:${p.id}:${p.status}:${p.updated_at}`, p.status === 'manual_due' ? `Time to post by hand: ${name}` : `Post failed: ${name}. ${clip(why, 160)}`);
  }
  for (const m of all(`SELECT i.id, i.author, i.kind, a.name account FROM inbox_items i LEFT JOIN accounts a ON a.id=i.account_id WHERE i.ws=? AND i.id>? AND i.status='open' AND i.source IN ('collected','api') ORDER BY i.id`, ws, s.inbox_id || 0))
    add('message', `in:${m.id}`, `New ${m.kind === 'dm' ? 'message' : m.kind} from ${clip(m.author, 40)}${m.account ? ` on ${m.account}` : ''}`);
  const day = new Date(now()).toISOString().slice(0, 10);
  for (const a of all('SELECT * FROM accounts WHERE ws=? AND active=1', ws)) {
    if (a.collect && a.collect_error) add('connection', `co:${a.id}:${day}`, `${a.name}: collecting has a problem. ${clip(a.collect_error, 160)}`);
    const sec = jparse(open(a.secret), {});
    if (sec.expires_at && !sec.refresh_token && Number(sec.expires_at) < now() + 5 * DAY)
      add('connection', `ex:${a.id}:${sec.expires_at}:${Number(sec.expires_at) < now()}`, `${a.name}: the sign-in ${Number(sec.expires_at) < now() ? 'has expired' : 'expires within 5 days'}. Reconnect it in Accounts.`);
  }
  return found;
}

const WORDS = { failed: ['post needs attention', 'posts need attention'], approval: ['post to approve', 'posts to approve'], message: ['new message', 'new messages'], connection: ['account problem', 'account problems'] };

const busy = new Set();
export async function scan(ws) {
  if (busy.has(ws)) return null;
  busy.add(ws);
  try {
    const cfg = cfgOf(ws), s = stateOf(ws);
    if (!anyOn(cfg) || !s.since || now() - (s.tried_at || 0) < GAP) return null;
    const started = now();
    const found = collect(ws, cfg, s);
    if (!found.length) return null;
    const w = get('SELECT name, public_base_url FROM workspaces WHERE id=?', ws);
    if (!w) return null;
    const short = EVENTS.map((k) => { const n = found.filter((f) => f.kind === k).length; return n ? `${n} ${WORDS[k][n > 1 ? 1 : 0]}` : ''; }).filter(Boolean).join(', ');
    const text = [...found.slice(0, 15).map((f) => '- ' + f.line), found.length > 15 ? `and ${found.length - 15} more` : '', w.public_base_url ? `\nOpen PostAcross: ${w.public_base_url}` : '\nOpen PostAcross to deal with these.'].filter(Boolean).join('\n');
    const url = found.every((f) => f.kind === 'approval') ? '/#/approvals' : found.every((f) => f.kind === 'message') ? '/#/inbox' : '/#/dashboard';
    const r = await deliver(ws, cfg, { url, subject: `PostAcross (${clip(w.name, 40)}): ${short}`, text, short: `${short}.` });
    const next = { ...s, tried_at: started, error: r.error };
    // Only forget these once at least one alert got through.
    if (r.sent) {
      next.sent_at = started; next.since = started;
      next.inbox_id = Math.max(s.inbox_id || 0, ...found.filter((f) => f.kind === 'message').map((f) => +f.key.slice(3)));
      next.keys = [...(s.keys || []), ...found.map((f) => f.key)].slice(-500);
    }
    saveState(ws, next);
    return { found: found.length, ...r };
  } finally { busy.delete(ws); }
}

export async function scanAll() { for (const w of all('SELECT id FROM workspaces')) await scan(w.id); }
