// Meta (Facebook Pages + Instagram professional accounts) through the Graph API with your own Meta developer app.
// One sign-in returns the Pages you manage and their Page tokens; the user picks one Page per PostAcross account.
// Instagram publishing goes through the Page's linked Instagram professional account, and Meta fetches the media from a
// PUBLIC address, so a public address must be set for Instagram.
import './env.js';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { safeFetch } from './fetcher.js';
import { isPrivateIp } from './fetcher.js';
import { code, now } from './util.js';

const T = () => process.env.POSTACROSS_ALLOW_PRIVATE === '1';
const GRAPH = () => (T() && process.env.POSTACROSS_META_GRAPH) || 'https://graph.facebook.com';
const DIALOG = () => (T() && process.env.POSTACROSS_META_DIALOG) || 'https://www.facebook.com';
const POLL_MS = () => (T() && Number(process.env.POSTACROSS_META_POLL_MS)) || 5000;
// Ask only for what the account type needs: Meta refuses the whole sign-in if the app lacks any one of them.
// pages_manage_engagement (first comments, replies) is left out: it drags in pages_read_user_content, which most new apps lack.
export const PAGE_SCOPES = 'pages_show_list,pages_read_engagement,pages_manage_posts';
export const IG_SCOPES = 'pages_show_list,pages_read_engagement,instagram_basic,instagram_content_publish,instagram_manage_comments';
export function cleanScopes(v) {
  const x = String(v || '').split(/[\s,]+/).filter(Boolean);
  if (!x.every((t) => /^[a-z_]{3,60}$/.test(t))) throw new Error('Permissions may only contain lowercase letters and underscores, separated by commas or spaces.');
  return x.join(',');
}

// Unversioned calls use the version Meta assigns the app, which avoids hard-coding one that Meta later retires.
const ver = (cfg) => (/^v?\d+\.\d+$/.test(cfg.api_version || '') ? '/v' + cfg.api_version.replace(/^v/, '') : '');
const base = (cfg) => GRAPH() + ver(cfg);

const pending = new Map();
export function startAuth({ accountId, ws, appId, redirect, version, kind = 'instagram', scopes = '', configId = '' }) {
  if (!appId) throw new Error('Save the App ID and App Secret first.');
  for (const [k, v] of pending) if (now() - v.at > 600000) pending.delete(k);
  const state = code(24);
  pending.set(state, { accountId, ws, redirect, at: now() });
  const q = new URLSearchParams({ client_id: appId, redirect_uri: redirect, state, response_type: 'code' });
  // "Facebook Login for Business" apps pick permissions in a saved configuration and take its id instead of a scope list.
  if (configId) {
    if (!/^\d{5,30}$/.test(configId)) throw new Error('The Configuration ID is digits only.');
    q.set('config_id', configId);
  } else q.set('scope', cleanScopes(scopes) || (kind === 'facebook' ? PAGE_SCOPES : IG_SCOPES));
  return `${DIALOG()}${ver({ api_version: version })}/dialog/oauth?${q}`;
}
export const takeState = (s) => { const v = pending.get(s); pending.delete(s); return v && now() - v.at < 600000 ? v : null; };

async function gj(res, what) {
  let b = {};
  try { b = await res.json(); } catch { /* not json */ }
  if (!res.ok || b.error) {
    const e = b.error || {};
    if (e.code === 190) throw new Error(`${what}: Meta rejected the connection. Press "Reconnect" in Accounts. (${e.message || ''})`.trim());
    if (e.code === 10 || e.code === 200 || e.code === 803) throw new Error(`${what}: permission missing. Your app may need review, or you are not a tester/admin of it. (${e.message || ''})`.trim());
    throw new Error(`${what} failed (${res.status}) ${e.message || ''}`.trim());
  }
  return b;
}
const form = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]));
export const postForm = async (cfg, path, fields, what, token) => gj(await safeFetch(`${base(cfg)}${path}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ ...fields, access_token: token || cfg.page_token }) }, { timeout: 60000 }), what);
export const getJson = async (cfg, path, params, what, token) => gj(await safeFetch(`${base(cfg)}${path}?${form({ ...params, access_token: token || cfg.page_token })}`), what);

// ---------- Sign-in ----------
export async function exchangeCode({ appId, appSecret, code: c, redirect, version, kind = 'instagram' }) {
  const cfg = { api_version: version };
  const short = await gj(await safeFetch(`${base(cfg)}/oauth/access_token?${form({ client_id: appId, client_secret: appSecret, redirect_uri: redirect, code: c })}`), 'Meta sign-in');
  return pagesFor({ appId, appSecret, token: short.access_token, version, kind });
}

// Takes a user token (from sign-in, or pasted from Meta's Graph API Explorer), makes it long-lived so the Page tokens do
// not expire, and lists the Pages. The user token itself is not kept.
export async function pagesFor({ appId, appSecret, token, version, kind = 'instagram' }) {
  if (!appId || !appSecret) throw new Error('Save the App ID and App Secret first.');
  const cfg = { api_version: version };
  const long = await gj(await safeFetch(`${base(cfg)}/oauth/access_token?${form({ grant_type: 'fb_exchange_token', client_id: appId, client_secret: appSecret, fb_exchange_token: token })}`), 'Meta token exchange');
  const me = await getJson(cfg, '/me', { fields: 'name' }, 'Meta profile lookup', long.access_token);
  const pages = [];
  let next = `/me/accounts?${form({ fields: kind === 'facebook' ? 'id,name,access_token' : 'id,name,access_token,instagram_business_account{id,username}', limit: 50, access_token: long.access_token })}`;
  for (let i = 0; i < 4 && next; i++) {
    const r = await gj(await safeFetch(next.startsWith('http') ? next : `${base(cfg)}${next}`), 'Meta Pages lookup');
    for (const p of r.data || []) pages.push({ id: p.id, name: p.name, token: p.access_token, ig_id: p.instagram_business_account?.id || '', ig_username: p.instagram_business_account?.username || '' });
    next = r.paging?.next || '';
  }
  return { member_name: me.name || '', pages };
}

export function selectPage(sec, pageId) {
  const p = (sec.pages || []).find((x) => x.id === pageId);
  if (!p) throw new Error('That Page was not in the list. Press Reconnect.');
  return { ...sec, page_id: p.id, page_name: p.name, page_token: p.token, ig_id: p.ig_id, ig_username: p.ig_username };
}

// Stores a fresh Page list on an account's secrets. One Page connects directly; several wait for the user to choose.
export function withPages(sec, r) {
  if (!r.pages.length) throw new Error('Meta returned no Pages. Make sure you are an admin of the Page and granted pages_show_list. For a Page owned by a business portfolio, also grant business_management.');
  const { page_token, page_id, page_name, ig_id, ig_username, ...rest } = sec;
  const next = { ...rest, member_name: r.member_name, pages: r.pages };
  if (r.pages.length === 1) return { sec: selectPage(next, r.pages[0].id), message: `Connected to ${r.pages[0].name}.`, pick: false };
  return { sec: next, message: `Found ${r.pages.length} Pages. Choose which one this account posts to.`, pick: true };
}

export function needPage(cfg) {
  if (!cfg.page_token) throw new Error(cfg.pages?.length ? 'Pick which Page to use. Press "Choose Page" in Accounts.' : 'Not connected. Press "Connect with Meta" in Accounts.');
}

// ---------- Facebook Page ----------
const blob = (m) => new Blob([readFileSync(m.path)], { type: m.mime || 'application/octet-stream' });
async function fbPhoto(cfg, m, fields) {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ ...fields, access_token: cfg.page_token })) fd.set(k, String(v));
  fd.set('source', blob(m), m.filename);
  return gj(await safeFetch(`${base(cfg)}/${cfg.page_id}/photos`, { method: 'POST', body: fd }, { timeout: 90000 }), 'Facebook photo upload');
}
// ---------- Stories (no caption: neither network shows one) ----------
const isVideo = (m) => /^video\//.test(m.mime);
function oneForStory(ctx) {
  if (ctx.media.length !== 1) throw new Error('A story needs exactly one picture or video.');
  return ctx.media[0];
}
async function facebookStory(cfg, m) {
  if (!isVideo(m)) {
    const photo = await fbPhoto(cfg, m, { published: 'false' });
    const r = await postForm(cfg, `/${cfg.page_id}/photo_stories`, { photo_id: photo.id }, 'Facebook story');
    return { id: String(r.post_id || photo.id), url: '' };
  }
  const start = await postForm(cfg, `/${cfg.page_id}/video_stories`, { upload_phase: 'start' }, 'Facebook story setup');
  // The Page token goes with the upload, so only send it to Facebook's own upload host.
  const to = new URL(start.upload_url);
  if (!T() && !(to.protocol === 'https:' && to.hostname.endsWith('.facebook.com'))) throw new Error('Facebook story setup gave an unexpected upload address.');
  const bytes = readFileSync(m.path);
  await gj(await safeFetch(to.href, { method: 'POST', headers: { authorization: `OAuth ${cfg.page_token}`, offset: '0', file_size: String(bytes.length) }, body: bytes }, { timeout: 300000 }), 'Facebook story video upload');
  const r = await postForm(cfg, `/${cfg.page_id}/video_stories`, { upload_phase: 'finish', video_id: start.video_id }, 'Facebook story');
  return { id: String(r.post_id || start.video_id), url: '' };
}

export async function publishFacebook(ctx) {
  const cfg = ctx.cfg; needPage(cfg);
  if (ctx.settings?.format === 'story') return facebookStory(cfg, oneForStory(ctx));
  const imgs = ctx.media.filter((m) => /^image\//.test(m.mime)).slice(0, 10), vid = ctx.media.find((m) => /^video\//.test(m.mime));
  let id;
  if (vid) {
    const fd = new FormData(); fd.set('description', ctx.text); fd.set('access_token', cfg.page_token); fd.set('source', blob(vid), vid.filename);
    id = (await gj(await safeFetch(`${base(cfg)}/${cfg.page_id}/videos`, { method: 'POST', body: fd }, { timeout: 300000 }), 'Facebook video upload')).id;
  } else if (imgs.length === 1) {
    const r = await fbPhoto(cfg, imgs[0], { message: ctx.text, ...(imgs[0].alt ? { alt_text_custom: imgs[0].alt } : {}) });
    id = r.post_id || r.id;
  } else if (imgs.length > 1) {
    const ids = [];
    for (const m of imgs) ids.push((await fbPhoto(cfg, m, { published: 'false', ...(m.alt ? { alt_text_custom: m.alt } : {}) })).id);
    const attached = Object.fromEntries(ids.map((x, i) => [`attached_media[${i}]`, JSON.stringify({ media_fbid: x })]));
    id = (await postForm(cfg, `/${cfg.page_id}/feed`, { message: ctx.text, ...attached }, 'Facebook post')).id;
  } else {
    id = (await postForm(cfg, `/${cfg.page_id}/feed`, { message: ctx.text }, 'Facebook post')).id;
  }
  return { id: String(id), url: `https://www.facebook.com/${id}` };
}
// First comment on your own post, or (from the inbox) a reply to someone's comment. Instagram replies use /replies.
export async function commentOn(ctx, which = 'facebook') {
  needPage(ctx.cfg);
  const isInboxReply = ctx.to?.handle !== undefined;
  const edge = which === 'instagram' && isInboxReply ? 'replies' : 'comments';
  const r = await postForm(ctx.cfg, `/${ctx.to.external_id}/${edge}`, { message: ctx.text }, 'Comment');
  return { id: String(r.id || '') };
}

// ---------- Instagram ----------
function publicUrl(u) {
  if (T()) return;
  let h = '';
  try { h = new URL(u).hostname.replace(/^\[|\]$/g, ''); } catch { /* handled below */ }
  if (!h || h === 'localhost' || h.endsWith('.localhost') || (net.isIP(h) && isPrivateIp(h)) || !/^https:/i.test(u))
    throw new Error('Instagram fetches your image from the internet. Set a public https "Public address" in Settings so media links work, then try again.');
}
async function waitReady(cfg, id) {
  for (let i = 0; i < 30; i++) {
    const r = await getJson(cfg, `/${id}`, { fields: 'status_code,status' }, 'Instagram processing check');
    if (r.status_code === 'FINISHED' || !r.status_code) return;
    if (r.status_code === 'ERROR' || r.status_code === 'EXPIRED') throw new Error(`Instagram could not process the media (${r.status || r.status_code}).`);
    await new Promise((res) => setTimeout(res, POLL_MS()));
  }
  throw new Error('Instagram is still processing the video. Try again in a few minutes.');
}
export async function publishInstagram(ctx) {
  const cfg = ctx.cfg; needPage(cfg);
  if (!cfg.ig_id) throw new Error('The chosen Page has no linked Instagram professional account. Link one in Instagram settings, then press Reconnect.');
  const items = ctx.media.slice(0, 10);
  if (!items.length) throw new Error('Instagram posts need an image or video.');
  items.forEach((m) => publicUrl(m.url));
  const isVid = isVideo;
  let creation;
  if (ctx.settings?.format === 'story') {
    const m = oneForStory(ctx);
    creation = (await postForm(cfg, `/${cfg.ig_id}/media`, { media_type: 'STORIES', ...(isVid(m) ? { video_url: m.url } : { image_url: m.url }) }, 'Instagram story setup')).id;
    await waitReady(cfg, creation);
  } else if (items.length === 1) {
    const m = items[0];
    creation = (await postForm(cfg, `/${cfg.ig_id}/media`, { caption: ctx.text, ...(isVid(m) ? { media_type: 'REELS', video_url: m.url } : { image_url: m.url, ...(m.alt ? { alt_text: m.alt } : {}) }) }, 'Instagram media setup')).id;
    if (isVid(m)) await waitReady(cfg, creation);
  } else {
    const kids = [];
    for (const m of items) {
      const id = (await postForm(cfg, `/${cfg.ig_id}/media`, { is_carousel_item: 'true', ...(isVid(m) ? { media_type: 'VIDEO', video_url: m.url } : { image_url: m.url, ...(m.alt ? { alt_text: m.alt } : {}) }) }, 'Instagram carousel item')).id;
      if (isVid(m)) await waitReady(cfg, id);
      kids.push(id);
    }
    creation = (await postForm(cfg, `/${cfg.ig_id}/media`, { media_type: 'CAROUSEL', children: kids.join(','), caption: ctx.text }, 'Instagram carousel')).id;
  }
  const pub = await postForm(cfg, `/${cfg.ig_id}/media_publish`, { creation_id: creation }, 'Instagram publish');
  let url = '';
  try { url = (await getJson(cfg, `/${pub.id}`, { fields: 'permalink' }, 'Instagram link')).permalink || ''; } catch { /* the post is live even if the link lookup fails */ }
  return { id: String(pub.id), url };
}

export async function check(cfg, which) {
  needPage(cfg);
  const p = await getJson(cfg, `/${cfg.page_id}`, { fields: 'name' }, 'Meta check');
  if (which === 'instagram') {
    if (!cfg.ig_id) throw new Error(`Page "${p.name}" has no linked Instagram professional account.`);
    const i = await getJson(cfg, `/${cfg.ig_id}`, { fields: 'username' }, 'Instagram check');
    return `Connected to Instagram @${i.username} through Page "${p.name}".`;
  }
  return `Connected to Page "${p.name}".`;
}
