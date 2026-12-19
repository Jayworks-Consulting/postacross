// LinkedIn: OAuth 2.0 (authorization code) and posting to a member profile ("Share on LinkedIn", scope w_member_social).
// Company pages need LinkedIn's Community Management API approval and are NOT handled here.
// Tokens last about 60 days and LinkedIn gives refresh tokens only to some partners, so expiry means "reconnect".
import './env.js';
import { readFileSync } from 'node:fs';
import { safeFetch } from './fetcher.js';
import { code, now } from './util.js';

const WWW = () => (process.env.POSTACROSS_ALLOW_PRIVATE === '1' && process.env.POSTACROSS_LINKEDIN_BASE) || 'https://www.linkedin.com';
export const API = () => (process.env.POSTACROSS_ALLOW_PRIVATE === '1' && process.env.POSTACROSS_LINKEDIN_API) || 'https://api.linkedin.com';
export const SCOPES = 'openid profile w_member_social';
// Company Pages: needs the Community Management API product (approved per app). Posting as a Page also requires the signed-in person to be an admin of it.
export const SCOPES_ORG = 'w_organization_social'; // the only one posting needs; reading (r_organization_social) is added later only if the app has it
// Optional per-account override, so the list can match exactly what the app's Auth tab shows as granted.
export const cleanScopes = (v) => { const x = String(v || '').trim().split(/[\s,]+/).filter(Boolean); if (!x.length) return ''; if (!x.every((t) => /^[a-z_]{3,60}$/.test(t))) throw new Error('Scopes may only contain lowercase letters and underscores, separated by spaces.'); return x.join(' '); };
export const orgIdOk = (v) => /^\d{3,15}$/.test(String(v || '').trim());

// LinkedIn's API version header is YYYYMM and old versions are retired after about a year.
// Default: two months ago, overridable per account ("API version") if LinkedIn changes things.
export function defaultVersion(d = new Date()) {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 2, 1));
  return `${x.getUTCFullYear()}${String(x.getUTCMonth() + 1).padStart(2, '0')}`;
}

// ---------- OAuth ----------
const pending = new Map(); // state -> {accountId, ws, redirect, at}
export function startAuth({ accountId, ws, clientId, redirect, scopes = SCOPES }) {
  if (!clientId) throw new Error('Save the Client ID and Client Secret first.');
  for (const [k, v] of pending) if (now() - v.at > 600000) pending.delete(k);
  const state = code(24);
  pending.set(state, { accountId, ws, redirect, at: now() });
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, state, scope: scopes });
  return `${WWW()}/oauth/v2/authorization?${q}`;
}
export const takeState = (s) => { const v = pending.get(s); pending.delete(s); return v && now() - v.at < 600000 ? v : null; };

async function json(res, what) {
  let body = {};
  try { body = await res.json(); } catch { /* not json */ }
  if (!res.ok) throw new Error(`${what} failed (${res.status}) ${body.error_description || body.message || body.error || ''}`.trim());
  return body;
}

export async function exchangeCode({ clientId, clientSecret, code: c, redirect, orgId = '' }) {
  const body = new URLSearchParams({ grant_type: 'authorization_code', code: c, client_id: clientId, client_secret: clientSecret, redirect_uri: redirect });
  const t = await json(await safeFetch(`${WWW()}/oauth/v2/accessToken`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body }), 'LinkedIn sign-in');
  if (orgId) return { access_token: t.access_token, expires_at: now() + (t.expires_in || 5184000) * 1000, author_urn: `urn:li:organization:${orgId}`, member_name: `Page ${orgId}` };
  const me = await json(await safeFetch(`${API()}/v2/userinfo`, { headers: { authorization: `Bearer ${t.access_token}` } }), 'LinkedIn profile lookup');
  return { access_token: t.access_token, expires_at: now() + (t.expires_in || 5184000) * 1000, author_urn: `urn:li:person:${me.sub}`, member_name: me.name || '' };
}

// ---------- Posting ----------
const URL_SPLIT = /(https?:\/\/[^\s<>"')\]]+)/g;
// LinkedIn's "little text" format treats these characters as markup. Escape them, but keep # (hashtags) and leave links untouched.
export function escapeCommentary(text) {
  return String(text).split(URL_SPLIT).map((part, i) => (i % 2 ? part : part.replace(/[\\|{}@[\]()<>*_~]/g, '\\$&'))).join('');
}

export function headers(cfg, extra = {}) {
  return { authorization: `Bearer ${cfg.access_token}`, 'linkedin-version': cfg.api_version || defaultVersion(), 'x-restli-protocol-version': '2.0.0', ...extra };
}
export function needConnected(cfg) {
  if (!cfg.access_token) throw new Error('Not connected. Press "Connect with LinkedIn" in Accounts.');
  if (cfg.expires_at && Number(cfg.expires_at) < now() + 60000) throw new Error('The LinkedIn connection has expired (they last about 60 days). Press "Reconnect" in Accounts.');
}

async function uploadImage(cfg, m) {
  const init = await json(await safeFetch(`${API()}/rest/images?action=initializeUpload`, { method: 'POST', headers: headers(cfg, { 'content-type': 'application/json' }),
    body: JSON.stringify({ initializeUploadRequest: { owner: cfg.author_urn } }) }), 'LinkedIn image setup');
  const { uploadUrl, image } = init.value || {};
  if (!uploadUrl || !image) throw new Error('LinkedIn did not return an upload address.');
  const put = await safeFetch(uploadUrl, { method: 'PUT', headers: { authorization: `Bearer ${cfg.access_token}`, 'content-type': m.mime || 'application/octet-stream' }, body: readFileSync(m.path) }, { timeout: 60000 });
  if (!put.ok) throw new Error(`LinkedIn image upload failed (${put.status})`);
  return image;
}

export async function publish(ctx) {
  const cfg = ctx.cfg;
  needConnected(cfg);
  const imgs = ctx.media.filter((m) => /^image\//.test(m.mime)).slice(0, 9);
  if (ctx.media.some((m) => /^video\//.test(m.mime))) throw new Error('Video posts to LinkedIn are not supported yet. Remove the video or post it by hand.');
  const ids = [];
  for (const m of imgs) ids.push({ id: await uploadImage(cfg, m), altText: m.alt || '' });
  const body = { author: cfg.author_urn, commentary: escapeCommentary(ctx.text), visibility: 'PUBLIC',
    distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] }, lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false };
  if (ids.length === 1) body.content = { media: ids[0] };
  else if (ids.length > 1) body.content = { multiImage: { images: ids } };
  const res = await safeFetch(`${API()}/rest/posts`, { method: 'POST', headers: headers(cfg, { 'content-type': 'application/json' }), body: JSON.stringify(body) });
  if (!res.ok) {
    let t = ''; try { t = (await res.json()).message || ''; } catch { /* ignore */ }
    if (res.status === 403) throw new Error('LinkedIn says you may not post as this account. For a Page you must be a Super admin or Content admin of it, and the app needs the approved Community Management API. ' + t);
    if (res.status === 401) throw new Error('LinkedIn rejected the connection. Press "Reconnect" in Accounts.');
    if (res.status === 426 || /version/i.test(t)) throw new Error('LinkedIn no longer accepts this API version. Set a newer "API version" (YYYYMM) on the account. ' + t);
    if (res.status === 429) throw new Error('LinkedIn daily posting limit reached. Try again tomorrow.');
    throw new Error(`LinkedIn post failed (${res.status}) ${t}`.trim());
  }
  const urn = res.headers.get('x-restli-id') || '';
  return { id: urn, url: urn ? `https://www.linkedin.com/feed/update/${urn}/` : '' };
}

export async function check(cfg) {
  needConnected(cfg);
  if (String(cfg.author_urn).includes(':organization:')) {
    const d = cfg.expires_at ? Math.max(0, Math.floor((Number(cfg.expires_at) - now()) / 864e5)) : null;
    return `Signed in. Posts will go out as the Page ${String(cfg.author_urn).split(':').pop()}${d != null ? `; the connection expires in ${d} days` : ''}. (LinkedIn cannot confirm Page access until the first post.)`;
  }
  const me = await json(await safeFetch(`${API()}/v2/userinfo`, { headers: { authorization: `Bearer ${cfg.access_token}` } }), 'LinkedIn check');
  const days = cfg.expires_at ? Math.max(0, Math.floor((Number(cfg.expires_at) - now()) / 864e5)) : null;
  return `Connected as ${me.name || 'your profile'}${days != null ? `; expires in ${days} days` : ''}.`;
}
