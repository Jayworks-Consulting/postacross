// X (Twitter) through the X API v2 with your own developer app: OAuth 2.0 authorization code + PKCE.
// Access tokens last ~2 hours; with the offline.access scope X also returns a refresh token. Refresh tokens ROTATE: each is
// single use, so the new pair is saved immediately and refreshes for one account never run at the same time.
// Posting needs an API plan that allows writes; X changes plans and prices often, so errors from X are shown as they come.
import './env.js';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { get, run } from './db.js';
import { seal, open } from './secrets.js';
import { safeFetch } from './fetcher.js';
import { code, now, sleep } from './util.js';

const T = () => process.env.POSTACROSS_ALLOW_PRIVATE === '1';
const WWW = () => (T() && process.env.POSTACROSS_X_WWW) || 'https://x.com';
export const API = () => (T() && process.env.POSTACROSS_X_API) || 'https://api.x.com';
export const SCOPES = 'tweet.read tweet.write users.read media.write offline.access';

const pending = new Map();
export function startAuth({ accountId, ws, clientId, redirect, extra = [] }) {
  if (!clientId) throw new Error('Save the Client ID first.');
  for (const [k, v] of pending) if (now() - v.at > 600000) pending.delete(k);
  const state = code(24), verifier = randomBytes(48).toString('base64url');
  pending.set(state, { accountId, ws, redirect, verifier, at: now() });
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, scope: [SCOPES, ...extra].join(' '), state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
  return `${WWW()}/i/oauth2/authorize?${q}`;
}
export const takeState = (s) => { const v = pending.get(s); pending.delete(s); return v && now() - v.at < 600000 ? v : null; };

async function xj(res, what) {
  let b = {};
  try { b = await res.json(); } catch { /* not json */ }
  if (!res.ok) {
    const msg = b.detail || b.error_description || b.title || b.error || '';
    if (res.status === 401) throw new Error(`${what}: X rejected the connection. Press "Reconnect" in Accounts. ${msg}`.trim());
    if (res.status === 402) throw new Error(`${what}: your X API plan has no posting credit left or does not include posting. ${msg}`.trim());
    if (res.status === 403) throw new Error(`${what}: not allowed. Check your app has "Read and write" permission and an API plan that allows posting. ${msg}`.trim());
    if (res.status === 429) throw new Error(`${what}: X rate limit or monthly post cap reached. Try later. ${msg}`.trim());
    throw new Error(`${what} failed (${res.status}) ${msg}`.trim());
  }
  return b;
}
const basic = (c) => (c.client_secret ? { authorization: 'Basic ' + Buffer.from(`${c.client_id}:${c.client_secret}`).toString('base64') } : {});
const tokenCall = async (cfg, fields, what) => xj(await safeFetch(`${API()}/2/oauth2/token`, { method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded', ...basic(cfg) }, body: new URLSearchParams({ client_id: cfg.client_id, ...fields }) }), what);

export async function exchangeCode({ clientId, clientSecret, code: c, redirect, verifier }) {
  const cfg = { client_id: clientId, client_secret: clientSecret };
  const t = await tokenCall(cfg, { grant_type: 'authorization_code', code: c, redirect_uri: redirect, code_verifier: verifier }, 'X sign-in');
  const me = await xj(await safeFetch(`${API()}/2/users/me`, { headers: { authorization: `Bearer ${t.access_token}` } }), 'X profile lookup');
  return { access_token: t.access_token, refresh_token: t.refresh_token || '', expires_at: now() + (t.expires_in || 7200) * 1000, username: me.data?.username || '', user_id: me.data?.id || '', member_name: me.data?.username ? '@' + me.data.username : '' };
}

// ---------- Token refresh (single flight per account, saved before use) ----------
const refreshing = new Map();
export async function fresh(account, cfg) {
  if (!cfg.access_token) throw new Error('Not connected. Press "Connect with X" in Accounts.');
  if (!cfg.expires_at || Number(cfg.expires_at) > now() + 120000) return cfg;
  if (!cfg.refresh_token) throw new Error('The X connection has expired. Press "Reconnect" in Accounts.');
  if (!refreshing.has(account.id)) {
    refreshing.set(account.id, (async () => {
      // Re-read inside the lock: another run may already have refreshed.
      const row = get('SELECT * FROM accounts WHERE id=?', account.id);
      const sec = JSON.parse(open(row.secret) || '{}');
      if (sec.expires_at && Number(sec.expires_at) > now() + 120000) return sec;
      let t;
      try { t = await tokenCall({ ...JSON.parse(row.config_public || '{}'), ...sec }, { grant_type: 'refresh_token', refresh_token: sec.refresh_token }, 'X token refresh'); }
      catch (e) { throw new Error(`${e.message} The X connection may have been revoked: press "Reconnect" in Accounts.`); }
      const next = { ...sec, access_token: t.access_token, refresh_token: t.refresh_token || sec.refresh_token, expires_at: now() + (t.expires_in || 7200) * 1000 };
      run('UPDATE accounts SET secret=? WHERE id=?', seal(JSON.stringify(next)), account.id);
      return next;
    })().finally(() => refreshing.delete(account.id)));
  }
  return { ...cfg, ...(await refreshing.get(account.id)) };
}

// ---------- Posting ----------
async function uploadImage(cfg, m) {
  const fd = new FormData();
  fd.set('media', new Blob([readFileSync(m.path)], { type: m.mime }), m.filename);
  fd.set('media_category', 'tweet_image');
  const r = await xj(await safeFetch(`${API()}/2/media/upload`, { method: 'POST', headers: { authorization: `Bearer ${cfg.access_token}` }, body: fd }, { timeout: 60000 }), 'X image upload');
  const id = r.data?.id || r.media_id_string || r.id;
  if (!id) throw new Error('X did not return a media id.');
  if (m.alt) { // alt text is nice to have; a failure here must not block the post
    try { await xj(await safeFetch(`${API()}/2/media/metadata`, { method: 'POST', headers: { authorization: `Bearer ${cfg.access_token}`, 'content-type': 'application/json' }, body: JSON.stringify({ id: String(id), metadata: { alt_text: { text: m.alt.slice(0, 1000) } } }) }), 'X alt text'); } catch { /* ignore */ }
  }
  return String(id);
}

// Video goes up in pieces (start, append, finish), then X processes it before it can be attached to a post.
const PIECE = 4 * 1024 * 1024;
async function uploadVideo(cfg, m) {
  const auth = { authorization: `Bearer ${cfg.access_token}` };
  const data = readFileSync(m.path);
  const call = async (url, opts, what) => xj(await safeFetch(`${API()}${url}`, { ...opts, headers: { ...auth, ...opts.headers } }, { timeout: 120000 }), what);
  const init = await call('/2/media/upload/initialize', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ media_type: m.mime, total_bytes: data.length, media_category: 'tweet_video' }) }, 'X video upload');
  const id = init.data?.id;
  if (!id) throw new Error('X did not return a media id.');
  for (let i = 0; i * PIECE < data.length; i++) {
    const fd = new FormData();
    fd.set('segment_index', String(i));
    fd.set('media', new Blob([data.subarray(i * PIECE, (i + 1) * PIECE)]), m.filename);
    await call(`/2/media/upload/${id}/append`, { method: 'POST', body: fd }, 'X video upload');
  }
  let state = (await call(`/2/media/upload/${id}/finalize`, { method: 'POST' }, 'X video upload')).data?.processing_info;
  const until = now() + 180000;
  while (state && state.state !== 'succeeded') {
    if (state.state === 'failed') throw new Error(`X could not process the video. ${state.error?.message || ''}`.trim());
    if (now() > until) throw new Error('X is still processing the video. Try again in a few minutes.');
    await sleep(Math.min(Number(state.check_after_secs ?? 5), 30) * 1000);
    state = (await call(`/2/media/upload?command=STATUS&media_id=${encodeURIComponent(id)}`, { method: 'GET' }, 'X video check')).data?.processing_info;
  }
  return String(id);
}

async function tweet(cfg, body) {
  const r = await xj(await safeFetch(`${API()}/2/tweets`, { method: 'POST', headers: { authorization: `Bearer ${cfg.access_token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }), 'X post');
  const id = r.data?.id;
  if (!id) throw new Error('X did not return a post id.');
  return { id: String(id), url: `https://x.com/${cfg.username || 'i'}/status/${id}` };
}

export async function publish(ctx) {
  const cfg = await fresh(ctx.account, ctx.cfg);
  const video = ctx.media.find((m) => /^video\//.test(m.mime));
  if (video && ctx.media.length > 1) throw new Error('X takes one video on its own, or up to 4 pictures. Remove the other files.');
  const ids = [];
  if (video) ids.push(await uploadVideo(cfg, video));
  else for (const m of ctx.media.filter((x) => /^image\//.test(x.mime)).slice(0, 4)) ids.push(await uploadImage(cfg, m));
  return tweet(cfg, { text: ctx.text, ...(ids.length ? { media: { media_ids: ids } } : {}) });
}
// First comment or inbox reply: a reply to the given post.
export async function reply(ctx) {
  const cfg = await fresh(ctx.account, ctx.cfg);
  return tweet(cfg, { text: ctx.text, reply: { in_reply_to_tweet_id: String(ctx.to.external_id) } });
}

export async function check(ctx) {
  const cfg = await fresh(ctx.account, ctx.cfg);
  const me = await xj(await safeFetch(`${API()}/2/users/me`, { headers: { authorization: `Bearer ${cfg.access_token}` } }), 'X check');
  return `Connected as @${me.data?.username}${cfg.refresh_token ? '; renews itself' : '; expires in about 2 hours (no refresh token)'}.`;
}
