// Client review links: a private web address a client can open without an account to see the posts waiting for
// approval, then approve them, ask for changes or comment. Made and removed by the workspace owner.
// The page is server-rendered with no scripts, every stored value goes through escHtml, and the address is the only secret:
// it is long, random, expires, and can be removed at once. A link can be view-and-comment only.
import { createHash, randomBytes } from 'node:crypto';
import { db, get, all, run, audit } from './db.js';
import { seal, open } from './secrets.js';
import * as P from './posts.js';
import { SOURCE_URL } from './source.js';
import { NETWORKS } from './networks.js';
import { escHtml as e, bad, notFound, now, DAY, jparse } from './util.js';

db.exec(`CREATE TABLE IF NOT EXISTS review_links(
  id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, name TEXT NOT NULL, token TEXT NOT NULL, hash TEXT NOT NULL UNIQUE,
  can_approve INTEGER DEFAULT 1, campaign_id INTEGER, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER)`);
for (const [col, def] of [['author', "TEXT DEFAULT ''"], ['review_link_id', 'INTEGER']]) {
  if (!db.prepare('PRAGMA table_info(post_comments)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE post_comments ADD COLUMN ${col} ${def}`);
}

const hash = (t) => createHash('sha256').update(t).digest('hex');

// ---------- owner side ----------
export function createLink(ws, { name, can_approve = true, campaign_id = null, days = 30 }) {
  const label = String(name || '').trim().slice(0, 60);
  if (!label) throw bad('Give the link a name, such as the client’s name.');
  if (get('SELECT COUNT(*) n FROM review_links WHERE ws=?', ws).n >= 30) throw bad('Up to 30 links. Delete ones you no longer need.');
  const camp = campaign_id ? +campaign_id : null;
  if (camp && !get('SELECT 1 x FROM campaigns WHERE id=? AND ws=?', camp, ws)) throw bad('Unknown campaign.');
  const d = Math.min(90, Math.max(1, Math.round(+days || 30)));
  const token = 'rv_' + randomBytes(24).toString('base64url');
  const id = Number(run('INSERT INTO review_links(ws,name,token,hash,can_approve,campaign_id,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?)',
    ws, label, seal(token), hash(token), can_approve ? 1 : 0, camp, now() + d * DAY, now()).lastInsertRowid);
  audit(ws, null, 'review.link', `#${id} ${label}`);
  return id;
}
export function listLinks(ws) {
  const base = P.baseUrl(P.wsRow(ws));
  return all('SELECT * FROM review_links WHERE ws=? ORDER BY id DESC', ws).map((l) => ({
    id: l.id, name: l.name, can_approve: !!l.can_approve, campaign_id: l.campaign_id, expires_at: l.expires_at, expired: l.expires_at < now(),
    last_seen_at: l.last_seen_at, created_at: l.created_at, url: `${base}/review/${open(l.token)}`,
    waiting: pending(l).length,
  }));
}
export function deleteLink(ws, id) {
  if (!get('SELECT 1 x FROM review_links WHERE id=? AND ws=?', id, ws)) throw notFound();
  forgetLink(id);
}
// Link numbers are reused: what was said through a deleted link stays on the post, but belongs to no link any more.
export function forgetLink(id) {
  run('UPDATE post_comments SET review_link_id=-1 WHERE review_link_id=?', id);
  run('DELETE FROM review_links WHERE id=?', id);
}

// ---------- client side ----------
export const findLink = (token) => {
  if (!/^rv_[\w-]{20,60}$/.test(String(token))) return null;
  const l = get('SELECT * FROM review_links WHERE hash=?', hash(token));
  return l && l.expires_at >= now() ? l : null;
};
const pending = (l) => all(`SELECT id FROM posts WHERE ws=? AND status='pending_approval' ${l.campaign_id ? 'AND campaign_id=' + (+l.campaign_id) : ''} ORDER BY COALESCE(scheduled_at, created_at)`, l.ws);

const hits = new Map();
const allowed = (id) => { const t = now(), c = hits.get(id); if (!c || t - c.at > 3600000) { hits.set(id, { at: t, n: 1 }); return true; } return ++c.n <= 60; };

// Applies a client's choice. Returns a plain message for the page.
export function decide(l, postId, { name, decision, text }) {
  const who = String(name || '').trim().slice(0, 60);
  const note = String(text || '').trim().slice(0, 1000);
  if (!who) throw bad('Please type your name first.');
  if (!allowed(l.id)) throw bad('Too many actions from this link for now. Try again later.');
  const p = get('SELECT * FROM posts WHERE id=? AND ws=?', postId, l.ws);
  if (!p || (l.campaign_id && p.campaign_id !== l.campaign_id)) throw notFound('That post is not on this page.');
  // Only posts this page shows: ones waiting for a decision, or ones this link has already spoken on.
  if (p.status !== 'pending_approval' && !get('SELECT 1 x FROM post_comments WHERE post_id=? AND review_link_id=?', p.id, l.id)) throw notFound('That post is not on this page.');
  const author = `${who} (client)`;
  const log = (kind, body) => run('INSERT INTO post_comments(post_id,member_id,kind,body,created_at,author,review_link_id) VALUES(?,?,?,?,?,?,?)', p.id, null, kind, body, now(), author, l.id);
  if (decision === 'comment') {
    if (!note) throw bad('Write a comment first.');
    log('comment', note);
    return 'Comment sent.';
  }
  if (p.status !== 'pending_approval') throw bad('This post is no longer waiting for a decision.');
  if (!l.can_approve) throw bad('This link is for comments only.');
  if (decision === 'approve') {
    run('UPDATE posts SET status=?,updated_at=? WHERE id=?', P.approvedStatus(p), now(), p.id);
    log('approve', note);
    audit(l.ws, null, 'review.approve', `#${p.id} by ${author}`);
    return 'Approved. Thank you.';
  }
  if (decision === 'changes') {
    if (!note) throw bad('Please say what needs to change.');
    run(`UPDATE posts SET status='rejected',updated_at=? WHERE id=?`, now(), p.id);
    log('reject', note);
    audit(l.ws, null, 'review.changes', `#${p.id} by ${author}`);
    return 'Sent back with your notes. Thank you.';
  }
  throw bad('Unknown choice.');
}

const STATE = { approved: ['Approved', 'ok'], scheduled: ['Approved', 'ok'], rejected: ['Changes requested', 'warn'], published: ['Published', 'ok'] };

function when(ms, tz) {
  try { return new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeStyle: 'short', timeZone: tz || 'UTC' }).format(new Date(ms)); } catch { return new Date(ms).toISOString(); }
}

function postCard(l, ws, p, name) {
  const post = P.getPost(p.id);
  // Only what came in through client links: the team's own comments are private.
  const thread = P.comments(p.id).filter((c) => c.review_link_id && c.kind !== 'request');
  const media = (post.media || []).map(Number).map((id) => get('SELECT id,filename,mime,alt FROM media WHERE id=? AND ws=?', id, l.ws)).filter(Boolean);
  const live = post.status === 'pending_approval';
  return `<article class="card" id="p${post.id}">
<header><h2>${e(post.title || 'Post for your approval')}</h2>${post.scheduled_at ? `<p class="muted">Planned for ${e(when(post.scheduled_at, ws.tz))}</p>` : '<p class="muted">No date chosen yet</p>'}</header>
${post.targets.map((t) => `<section class="tgt"><div class="net">${e(NETWORKS[t.network]?.label || t.network)}${t.account_name && t.account_name !== (NETWORKS[t.network]?.label || t.network) ? ` <span class="muted">${e(t.account_name)}</span>` : ''}</div>
<div class="text">${e(t.body_override || post.body)}</div></section>`).join('') || `<section class="tgt"><div class="text">${e(post.body)}</div></section>`}
${media.length ? `<div class="media">${media.map((m) => (/^video/.test(m.mime) ? `<video controls preload="none" src="${P.mediaPath(m)}"></video>` : `<img alt="${e(m.alt || '')}" src="${P.mediaPath(m)}">`)).join('')}</div>` : ''}
${post.link ? `<p class="small">Link: ${e(post.link)}</p>` : ''}
${thread.length ? `<div class="thread">${thread.map((c) => `<div class="msg"><b>${e(c.member_name || 'Someone')}</b> <span class="muted">${e(c.kind === 'approve' ? 'approved' : c.kind === 'reject' ? 'asked for changes' : '')}</span>${c.body ? `<div>${e(c.body)}</div>` : ''}</div>`).join('')}</div>` : ''}
<form method="post" action="/review/${e(open(l.token))}/${post.id}">
<button name="decision" value="comment" class="enter" tabindex="-1" aria-hidden="true">Send comment</button>
<label>Your name <input name="name" value="${e(name)}" maxlength="60" required autocomplete="name"></label>
<label>Comment or what to change <textarea name="text" rows="3" maxlength="1000"></textarea></label>
<div class="btns">${live && l.can_approve ? '<button name="decision" value="approve" class="go">Approve</button><button name="decision" value="changes" class="ask">Request changes</button>' : ''}<button name="decision" value="comment">Send comment</button></div>
${live && !l.can_approve ? '<p class="muted small">This link is for comments only.</p>' : ''}</form></article>`;
}

export function reviewPage(token, { message = '', error = '', name = '' } = {}) {
  const l = findLink(token);
  if (!l) return null;
  run('UPDATE review_links SET last_seen_at=? WHERE id=?', now(), l.id);
  const ws = P.wsRow(l.ws);
  const posts = pending(l).slice(0, 50);
  const done = all(`SELECT DISTINCT p.id,p.title,p.body,p.status FROM post_comments c JOIN posts p ON p.id=c.post_id WHERE c.review_link_id=? AND c.kind IN ('approve','reject') ORDER BY p.id DESC LIMIT 20`, l.id);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Review posts · ${e(ws.brand_name || ws.name)}</title><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><style>
:root{color-scheme:light dark;--bg:#f6f7f9;--fg:#111827;--card:#fff;--line:#e5e7eb;--mut:#6b7280;--ac:#0f766e}
@media(prefers-color-scheme:dark){:root{--bg:#0b0f14;--fg:#e8edf2;--card:#141a21;--line:#26303a;--mut:#9aa7b4;--ac:#2dd4bf}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:680px;margin:0 auto;padding:28px 16px 60px}h1{font-size:24px;margin:0 0 4px}h2{font-size:18px;margin:0}
.muted{color:var(--mut)}.small{font-size:14px}.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px;margin:16px 0}
.tgt{border-top:1px solid var(--line);margin-top:12px;padding-top:12px}.net{font-weight:600;font-size:14px}.text{white-space:pre-wrap;overflow-wrap:anywhere;margin-top:4px}
.media{display:grid;gap:8px;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));margin-top:12px}.media img,.media video{width:100%;border-radius:10px;border:1px solid var(--line)}
.thread{margin-top:14px;border-left:3px solid var(--line);padding-left:12px}.msg{margin:6px 0;overflow-wrap:anywhere}
form{margin-top:16px;display:grid;gap:10px}label{display:grid;gap:4px;font-size:14px;color:var(--mut)}
input,textarea{font:inherit;color:var(--fg);background:transparent;border:1px solid var(--line);border-radius:10px;padding:10px}
.btns{display:flex;flex-wrap:wrap;gap:8px}button{font:inherit;font-weight:600;border-radius:10px;border:1px solid var(--line);background:transparent;color:var(--fg);padding:10px 16px;cursor:pointer;min-height:44px}
button.go{background:var(--ac);border-color:var(--ac);color:#fff}button:focus-visible,input:focus-visible,textarea:focus-visible{outline:3px solid var(--ac);outline-offset:2px}
.enter{position:absolute;left:-9999px}
@media(prefers-color-scheme:dark){button.go{color:#04201c}}
.note{padding:12px 14px;border-radius:10px;margin:14px 0}.note.ok{background:#0f766e22;border:1px solid var(--ac)}.note.bad{background:#dc262622;border:1px solid #dc2626}
.pill{display:inline-block;padding:2px 10px;border-radius:99px;border:1px solid var(--line);font-size:13px}
footer{margin-top:30px;text-align:center;color:var(--mut);font-size:13px}
</style></head><body><main>
<h1>${e(ws.brand_name || ws.name)}</h1>
<p class="muted">Hello ${e(l.name)}. These posts are waiting for your OK. Nothing goes out until it is approved.${l.can_approve ? '' : ' This link is for comments only.'}</p>
${message ? `<div class="note ok" role="status">${e(message)}</div>` : ''}${error ? `<div class="note bad" role="alert">${e(error)}</div>` : ''}
${posts.length ? posts.map((p) => postCard(l, ws, p, name)).join('') : '<div class="card"><b>All caught up.</b><p class="muted">Nothing is waiting for you right now. This page updates when new posts are ready.</p></div>'}
${done.length ? `<h2>Your decisions</h2><div class="card">${done.map((d) => `<div>${e(d.title || String(d.body || '').slice(0, 60) || 'Untitled post')} <span class="pill">${e((STATE[d.status] || [d.status])[0])}</span></div>`).join('')}</div>` : ''}
<footer>This private link expires on ${e(when(l.expires_at, ws.tz).split(' at ')[0])}. Made with PostAcross.${SOURCE_URL ? ` <a href="${e(SOURCE_URL)}" rel="noopener noreferrer">Source code</a>` : ''}</footer></main></body></html>`;
}
void jparse;
