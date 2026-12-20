// Threads, Pinterest, YouTube, Google Business Profile and TikTok, each through your own developer app (OAuth 2.0).
// Written from the providers' documentation; none has been tried against the live service. TikTok's token exchange,
// Pinterest's board list and Google Business posting could not be fully confirmed from official pages.
// Every request goes through safeFetch.
import './env.js';
import { readFileSync, statSync } from 'node:fs';
import net from 'node:net';
import { get, run } from './db.js';
import { seal, open } from './secrets.js';
import { safeFetch, isPrivateIp } from './fetcher.js';
import { code, now, DAY, sleep } from './util.js';

const T = () => process.env.POSTACROSS_ALLOW_PRIVATE === '1';
// Tests point every provider at one local server, keeping the path.
const at = (u) => { const base = T() && process.env.POSTACROSS_SOCIAL_BASE; if (!base) return u; const x = new URL(u); return base + x.pathname + x.search; };
const form = (o) => new URLSearchParams(o);
const clip = (s, n) => [...String(s || '')].slice(0, n).join('');
const firstLine = (s) => String(s || '').trim().split('\n')[0];
const manual = (note) => Object.assign(new Error('manual'), { manual: true, note });

async function call(url, opts, what, timeout) {
  const res = await safeFetch(at(url), opts, timeout ? { timeout } : {});
  const text = await res.text();
  let body = {};
  try { body = JSON.parse(text); } catch { /* not json */ }
  const err = body.error;
  if (!res.ok || (err && err.code !== 'ok')) {
    const why = body.error_description || err?.message || body.message || (typeof err === 'string' ? err : err?.code) || '';
    throw new Error(`${what} failed (${res.status}) ${String(why).slice(0, 200)}${res.status === 401 ? ' Press "Reconnect" in Accounts.' : ''}`.trim());
  }
  return { body, text, res };
}
const bearer = (cfg) => ({ authorization: `Bearer ${cfg.access_token}` });
const postForm = (url, fields, what, headers = {}) => call(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: form(fields) }, what);
const postJson = (url, cfg, data, what, timeout) => call(url, { method: 'POST', headers: { ...bearer(cfg), 'content-type': 'application/json; charset=UTF-8' }, body: JSON.stringify(data) }, what, timeout);
const tokens = (b, old = {}) => ({ access_token: b.access_token, refresh_token: b.refresh_token || old.refresh_token || '', expires_at: b.expires_in ? now() + b.expires_in * 1000 : 0 });

function publicUrl(u, who) {
  if (T()) return u;
  let h = '';
  try { h = new URL(u).hostname.replace(/^\[|\]$/g, ''); } catch { /* handled below */ }
  if (!h || h === 'localhost' || h.endsWith('.localhost') || (net.isIP(h) && isPrivateIp(h)) || !/^https:/i.test(u))
    throw new Error(`${who} fetches your media from the internet. Set a public https "Public address" in Settings, then try again.`);
  return u;
}
const isImage = (m) => /^image\//.test(m.mime);
const isVideo = (m) => /^video\//.test(m.mime);
const oneVideo = (ctx, who) => { const v = ctx.media.find(isVideo); if (!v) throw new Error(`${who} needs a video.`); return v; };
const POLL = () => (T() ? 5 : 5000);

// ---------- Threads ----------
const TH = 'https://graph.threads.com';
const threads = {
  label: 'Threads', scope: 'threads_basic,threads_content_publish',
  authorize: (q) => `https://threads.com/oauth/authorize?${form(q)}`,
  async exchange(cfg, c, redirect) {
    const short = await postForm(`${TH}/oauth/access_token`, { client_id: cfg.client_id, client_secret: cfg.client_secret, code: c, grant_type: 'authorization_code', redirect_uri: redirect }, 'Threads sign-in');
    // The user id is a long number that would lose digits if read as one.
    const user = /"user_id"\s*:\s*"?(\d+)/.exec(short.text)?.[1];
    if (!user) throw new Error('Threads did not say who signed in.');
    const long = (await call(`${TH}/access_token?${form({ grant_type: 'th_exchange_token', client_secret: cfg.client_secret, access_token: short.body.access_token })}`, {}, 'Threads token exchange')).body;
    const me = (await call(`${TH}/v1.0/${user}?${form({ fields: 'id,username', access_token: long.access_token })}`, {}, 'Threads profile')).body;
    return { ...tokens(long), user_id: user, member_name: me.username ? '@' + me.username : '' };
  },
  // Threads renews a token with itself, only while it is still valid.
  early: 30 * DAY,
  async refresh(cfg) {
    if (Number(cfg.expires_at) < now()) throw new Error('The Threads connection has expired. Press "Reconnect" in Accounts.');
    try { return tokens((await call(`${TH}/refresh_access_token?${form({ grant_type: 'th_refresh_token', access_token: cfg.access_token })}`, {}, 'Threads renewal')).body); }
    catch { return {}; } // too new to renew, or a passing fault: the current token still works
  },
  async publish(ctx) {
    const cfg = ctx.cfg, base = `${TH}/v1.0/${cfg.user_id}`, st = ctx.settings || {};
    const extra = { ...(st.reply_control ? { reply_control: st.reply_control } : {}), ...(st.topic_tag ? { topic_tag: st.topic_tag } : {}) };
    const create = async (fields) => (await postForm(`${base}/threads`, fields, 'Threads post setup', bearer(cfg))).body.id;
    const media = (m) => (isVideo(m) ? { media_type: 'VIDEO', video_url: publicUrl(m.url, 'Threads') } : { media_type: 'IMAGE', image_url: publicUrl(m.url, 'Threads'), ...(m.alt ? { alt_text: clip(m.alt, 1000) } : {}) });
    const ready = async (id) => {
      for (let i = 0; i < 24; i++) {
        const s = (await call(`${TH}/v1.0/${id}?fields=status,error_message`, { headers: bearer(cfg) }, 'Threads processing check')).body;
        if (s.status === 'ERROR' || s.status === 'EXPIRED') throw new Error(`Threads could not process the post. ${s.error_message || ''}`.trim());
        if (!s.status || s.status === 'FINISHED' || s.status === 'PUBLISHED') return;
        await new Promise((r) => setTimeout(r, POLL()));
      }
      throw new Error('Threads is still processing the media. Try again in a few minutes.');
    };
    let creation;
    if (ctx.media.length > 1) {
      const kids = [];
      for (const m of ctx.media.slice(0, 20)) { const id = await create({ ...media(m), is_carousel_item: 'true' }); await ready(id); kids.push(id); }
      creation = await create({ media_type: 'CAROUSEL', children: kids.join(','), text: ctx.text, ...extra });
    } else creation = await create({ ...(ctx.media.length ? media(ctx.media[0]) : { media_type: 'TEXT' }), text: ctx.text, ...extra });
    await ready(creation);
    const id = (await postForm(`${base}/threads_publish`, { creation_id: creation }, 'Threads publish', bearer(cfg))).body.id;
    let url = '';
    try { url = (await call(`${TH}/v1.0/${id}?fields=permalink`, { headers: bearer(cfg) }, 'Threads link')).body.permalink || ''; } catch { /* the post is live even if this fails */ }
    return { id: String(id), url };
  },
  async check(cfg) { const me = (await call(`${TH}/v1.0/${cfg.user_id}?fields=username`, { headers: bearer(cfg) }, 'Threads check')).body; return `Connected as @${me.username}.`; },
};

// ---------- Pinterest ----------
const PIN = 'https://api.pinterest.com/v5';
const basic = (cfg) => ({ authorization: 'Basic ' + Buffer.from(`${cfg.client_id}:${cfg.client_secret}`).toString('base64') });
const boards = async (cfg) => ((await call(`${PIN}/boards?page_size=100`, { headers: bearer(cfg) }, 'Pinterest boards')).body.items || []).map((b) => ({ id: String(b.id), name: b.name }));
const pinterest = {
  label: 'Pinterest', scope: 'boards:read,pins:read,pins:write,user_accounts:read', picks: 'board',
  authorize: (q) => `https://www.pinterest.com/oauth/?${form(q)}`,
  async exchange(cfg, c, redirect) {
    const t = tokens((await postForm(`${PIN}/oauth/token`, { grant_type: 'authorization_code', code: c, redirect_uri: redirect, continuous_refresh: 'true' }, 'Pinterest sign-in', basic(cfg))).body);
    const me = (await call(`${PIN}/user_account`, { headers: bearer(t) }, 'Pinterest profile')).body;
    const choices = await boards(t);
    if (!choices.length) throw new Error('This Pinterest account has no boards. Create one, then connect again.');
    return { ...t, member_name: me.username || '', choices };
  },
  async refresh(cfg) { return tokens((await postForm(`${PIN}/oauth/token`, { grant_type: 'refresh_token', refresh_token: cfg.refresh_token }, 'Pinterest renewal', basic(cfg))).body, cfg); },
  async publish(ctx) {
    const cfg = ctx.cfg, st = ctx.settings || {};
    const video = ctx.media.find(isVideo);
    const link = st.link || (ctx.link ? ctx.text.match(/https?:\/\/\S+/g)?.at(-1) : ctx.text.match(/https?:\/\/\S+/)?.[0]);
    const pin = async (media_source, alt) => {
      const r = (await postJson(`${PIN}/pins`, cfg, {
        board_id: st.board || cfg.choice, title: clip(st.title || ctx.title || firstLine(ctx.text), 100), description: clip(ctx.text, 800),
        ...(link ? { link } : {}), ...(alt ? { alt_text: clip(alt, 500) } : {}), media_source,
      }, 'Pinterest pin', 90000)).body;
      return { id: String(r.id), url: `https://www.pinterest.com/pin/${r.id}/` };
    };
    if (video) {
      // One picture alongside the video is used as its cover; otherwise a frame from the first second.
      const others = ctx.media.filter((m) => m !== video), cover = others[0];
      if (others.length > 1 || (cover && !/^image\/(jpeg|png)$/.test(cover.mime))) throw new Error('A video pin takes the video and, if you like, one JPEG or PNG picture for its cover.');
      const up = (await postJson(`${PIN}/media`, cfg, { media_type: 'video' }, 'Pinterest video setup')).body;
      if (!up.media_id || !up.upload_url) throw new Error('Pinterest did not return an upload address.');
      // The upload address is a storage service: it gets the fields Pinterest gave, never our token.
      const fd = new FormData();
      for (const [key, value] of Object.entries(up.upload_parameters || {})) fd.set(key, value);
      fd.set('file', new Blob([readFileSync(video.path)], { type: video.mime }), video.filename);
      await call(up.upload_url, { method: 'POST', body: fd }, 'Pinterest video upload', 300000);
      for (let n = 0; ; n++) {
        const { status } = (await call(`${PIN}/media/${encodeURIComponent(up.media_id)}`, { headers: bearer(cfg) }, 'Pinterest video check')).body;
        if (status === 'succeeded') break;
        if (status === 'failed') throw new Error('Pinterest could not process the video.');
        if (n >= 36) throw new Error('Pinterest is still processing the video. Try again in a few minutes.');
        await sleep(POLL());
      }
      return pin({ source_type: 'video_id', media_id: String(up.media_id), ...(cover ? { cover_image_content_type: cover.mime, cover_image_data: readFileSync(cover.path).toString('base64') } : { cover_image_key_frame_time: 1 }) }, cover?.alt || video.alt);
    }
    const imgs = ctx.media.filter(isImage).slice(0, 5);
    if (!imgs.length) throw new Error('A pin needs a picture or a video.');
    if (imgs.some((m) => !/^image\/(jpeg|png)$/.test(m.mime))) throw new Error('Pinterest takes JPEG or PNG pictures. Use Crop or resize to save a JPEG copy.');
    const data = (m) => ({ content_type: m.mime, data: readFileSync(m.path).toString('base64') });
    return pin(imgs.length === 1 ? { source_type: 'image_base64', ...data(imgs[0]) } : { source_type: 'multiple_image_base64', items: imgs.map(data) }, imgs[0].alt);
  },
  async check(cfg) { return `Connected as ${(await call(`${PIN}/user_account`, { headers: bearer(cfg) }, 'Pinterest check')).body.username}.`; },
};

// ---------- Google: shared sign-in ----------
const googleSignIn = {
  authorize: (q) => `https://accounts.google.com/o/oauth2/v2/auth?${form({ ...q, access_type: 'offline', prompt: 'consent' })}`,
  async token(cfg, c, redirect) {
    const b = (await postForm('https://oauth2.googleapis.com/token', { client_id: cfg.client_id, client_secret: cfg.client_secret, code: c, redirect_uri: redirect, grant_type: 'authorization_code' }, 'Google sign-in')).body;
    if (!b.refresh_token) throw new Error('Google did not give a renewal token. Remove PostAcross under your Google Account > Security > third-party access, then connect again.');
    return tokens(b);
  },
  async refresh(cfg) {
    try { return tokens((await postForm('https://oauth2.googleapis.com/token', { client_id: cfg.client_id, client_secret: cfg.client_secret, refresh_token: cfg.refresh_token, grant_type: 'refresh_token' }, 'Google renewal')).body, cfg); }
    catch (e) { throw new Error(`${e.message} Press "Reconnect" in Accounts. (Apps left in "Testing" lose access every 7 days.)`); }
  },
};

// ---------- YouTube ----------
const channel = async (cfg) => (await call('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: bearer(cfg) }, 'YouTube channel')).body.items?.[0]?.snippet?.title;
const youtube = {
  label: 'YouTube', scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
  authorize: googleSignIn.authorize, refresh: googleSignIn.refresh,
  async exchange(cfg, c, redirect) {
    const t = await googleSignIn.token(cfg, c, redirect);
    const name = await channel(t);
    if (!name) throw new Error('That Google account has no YouTube channel.');
    return { ...t, member_name: name };
  },
  async publish(ctx) {
    const cfg = ctx.cfg, st = ctx.settings || {}, video = oneVideo(ctx, 'YouTube');
    const clean = (s) => String(s || '').replace(/[<>]/g, '');
    const kids = String(st.made_for_kids || cfg.made_for_kids || '').toLowerCase();
    if (!['yes', 'no'].includes(kids)) throw new Error('Say whether your videos are made for kids (yes or no) on the account.');
    const wantPrivacy = String(st.privacy || cfg.privacy).toLowerCase(), privacy = ['public', 'unlisted', 'private'].includes(wantPrivacy) ? wantPrivacy : 'public';
    const tags = String(st.tags || '').split(',').map((t) => clean(t).trim()).filter(Boolean);
    const size = statSync(video.path).size;
    const start = await call('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', { method: 'POST',
      headers: { ...bearer(cfg), 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(size), 'x-upload-content-type': video.mime },
      body: JSON.stringify({ snippet: { title: clip(clean(st.title || ctx.title || firstLine(ctx.text)) || 'Video', 100), description: clip(clean(ctx.text), 5000), categoryId: '22', ...(tags.length ? { tags } : {}) }, status: { privacyStatus: privacy, selfDeclaredMadeForKids: kids === 'yes' } }) }, 'YouTube upload setup');
    const session = start.res.headers.get('location');
    if (!session) throw new Error('YouTube did not return an upload address.');
    const r = (await call(session, { method: 'PUT', headers: { ...bearer(cfg), 'content-type': video.mime }, body: readFileSync(video.path) }, 'YouTube upload', 300000)).body;
    return { id: String(r.id), url: `https://youtu.be/${r.id}` };
  },
  async check(cfg) { return `Connected to the channel "${await channel(cfg)}".`; },
};

// ---------- Google Business Profile ----------
async function locations(cfg) {
  const h = { headers: bearer(cfg) };
  const out = [];
  for (const a of ((await call('https://mybusinessaccountmanagement.googleapis.com/v1/accounts', h, 'Google Business accounts')).body.accounts || []).slice(0, 10)) {
    const r = (await call(`https://mybusinessbusinessinformation.googleapis.com/v1/${a.name}/locations?readMask=name,title&pageSize=100`, h, 'Google Business locations')).body;
    for (const l of r.locations || []) out.push({ id: `${a.name}/${l.name}`, name: l.title || l.name });
  }
  return out;
}
const google = {
  label: 'Google Business', scope: 'https://www.googleapis.com/auth/business.manage', picks: 'location',
  authorize: googleSignIn.authorize, refresh: googleSignIn.refresh,
  async exchange(cfg, c, redirect) {
    const t = await googleSignIn.token(cfg, c, redirect);
    const choices = await locations(t);
    if (!choices.length) throw new Error('No business locations found for that Google account.');
    return { ...t, member_name: '', choices };
  },
  async publish(ctx) {
    const cfg = ctx.cfg, st = ctx.settings || {};
    if (ctx.media.some(isVideo)) throw new Error('Google Business posts take pictures only here.');
    const img = ctx.media.find(isImage);
    const r = (await postJson(`https://mybusiness.googleapis.com/v4/${cfg.choice}/localPosts`, cfg, {
      languageCode: String(cfg.language || 'en-US'), summary: ctx.text, topicType: 'STANDARD',
      ...(st.cta ? { callToAction: { actionType: st.cta, ...(st.cta !== 'CALL' ? { url: st.cta_url } : {}) } } : {}),
      ...(img ? { media: [{ mediaFormat: 'PHOTO', sourceUrl: publicUrl(img.url, 'Google') }] } : {}),
    }, 'Google Business post')).body;
    return { id: String(r.name || ''), url: String(r.searchUrl || '') };
  },
  async check(cfg) { const n = (await locations(cfg)).find((l) => l.id === cfg.choice); if (!n) throw new Error('The chosen location is no longer available.'); return `Connected to ${n.name}.`; },
};

// ---------- TikTok ----------
const TT = 'https://open.tiktokapis.com/v2';
const who = async (cfg) => (await call(`${TT}/user/info/?fields=open_id,display_name`, { headers: bearer(cfg) }, 'TikTok profile')).body.data?.user?.display_name || '';
const tiktok = {
  label: 'TikTok', scope: 'user.info.basic,video.upload', idParam: 'client_key',
  authorize: (q) => `https://www.tiktok.com/v2/auth/authorize/?${form(q)}`,
  async exchange(cfg, c, redirect) {
    const t = tokens((await postForm(`${TT}/oauth/token/`, { client_key: cfg.client_id, client_secret: cfg.client_secret, code: c, grant_type: 'authorization_code', redirect_uri: redirect }, 'TikTok sign-in')).body);
    return { ...t, member_name: await who(t) };
  },
  async refresh(cfg) { return tokens((await postForm(`${TT}/oauth/token/`, { client_key: cfg.client_id, client_secret: cfg.client_secret, grant_type: 'refresh_token', refresh_token: cfg.refresh_token }, 'TikTok renewal')).body, cfg); },
  // Uploads to the TikTok inbox as a draft. It is not public until you finish it in the app, so it is never marked posted.
  async publish(ctx) {
    const cfg = ctx.cfg, video = oneVideo(ctx, 'TikTok'), size = statSync(video.path).size;
    // Up to 64 MB goes in one piece; larger videos in 10 MB pieces, the last one taking the remainder.
    const piece = size <= 64 * 1024 * 1024 ? size : 10 * 1024 * 1024, count = Math.floor(size / piece);
    const r = (await postJson(`${TT}/post/publish/inbox/video/init/`, cfg, { source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: piece, total_chunk_count: count } }, 'TikTok upload setup')).body.data;
    if (!r?.upload_url) throw new Error('TikTok did not return an upload address.');
    const bytes = readFileSync(video.path);
    for (let n = 0; n < count; n++) {
      const from = n * piece, to = n === count - 1 ? size : from + piece;
      await call(r.upload_url, { method: 'PUT', headers: { 'content-type': video.mime, 'content-range': `bytes ${from}-${to - 1}/${size}` }, body: bytes.subarray(from, to) }, 'TikTok upload', 300000);
    }
    throw manual('The video is in your TikTok inbox. Open TikTok, add the caption and post it, then mark it posted here.');
  },
  async check(cfg) { return `Connected as ${await who(cfg) || 'your TikTok account'}. Videos go to your TikTok inbox to finish there.`; },
};

export const PROVIDERS = { threads, pinterest, youtube, google, tiktok };

// ---------- Sign-in ----------
const pending = new Map();
export function startAuth({ provider, accountId, ws, clientId, redirect }) {
  const p = PROVIDERS[provider];
  if (!clientId) throw new Error('Save the ID and secret first.');
  if (['threads', 'tiktok'].includes(provider) && !T() && !/^https:/i.test(redirect)) throw new Error(`${p.label} only allows https addresses. Set a public https address in Settings > Publishing first.`);
  for (const [k, v] of pending) if (now() - v.at > 600000) pending.delete(k);
  const state = code(24);
  pending.set(state, { provider, accountId, ws, redirect, at: now() });
  return p.authorize({ [p.idParam || 'client_id']: clientId, redirect_uri: redirect, response_type: 'code', scope: p.scope, state });
}
export const takeState = (s) => { const v = pending.get(s); pending.delete(s); return v && now() - v.at < 600000 ? v : null; };

export async function exchangeCode(provider, cfg, c, redirect) {
  const r = await PROVIDERS[provider].exchange(cfg, c, redirect);
  if (r.choices?.length === 1) r.choice = r.choices[0].id;
  return { choice: '', choices: [], ...r, choice_name: r.choices?.length === 1 ? r.choices[0].name : '' };
}

// ---------- Token renewal: one at a time for each account, saved before use ----------
const refreshing = new Map();
export async function fresh(provider, account, cfg) {
  const p = PROVIDERS[provider];
  if (!cfg.access_token) throw new Error('Not connected. Press "Connect" in Accounts.');
  const margin = p.early || 120000;
  if (!cfg.expires_at || Number(cfg.expires_at) > now() + margin) return cfg;
  if (!refreshing.has(account.id)) {
    refreshing.set(account.id, (async () => {
      const row = get('SELECT * FROM accounts WHERE id=?', account.id);
      const sec = JSON.parse(open(row.secret) || '{}');
      if (sec.expires_at && Number(sec.expires_at) > now() + margin) return sec;
      const next = { ...sec, ...await p.refresh({ ...JSON.parse(row.config_public || '{}'), ...sec }) };
      run('UPDATE accounts SET secret=? WHERE id=?', seal(JSON.stringify(next)), account.id);
      return next;
    })().finally(() => refreshing.delete(account.id)));
  }
  return { ...cfg, ...(await refreshing.get(account.id)) };
}

// ---------- The connection types shown in Accounts ----------
const keys = (idLabel = 'Client ID', secretLabel = 'Client Secret') => [{ k: 'client_id', label: idLabel, placeholder: 'From your developer app' }, { k: 'client_secret', label: secretLabel, secret: true, placeholder: 'Same page' }];
const adapter = (provider, label, help, fields) => ({
  label, help, fields, oauth: provider,
  async publish(ctx) {
    const p = PROVIDERS[provider];
    const cfg = await fresh(provider, ctx.account, ctx.cfg);
    if (p.picks && !cfg.choice && !(p.picks === 'board' && ctx.settings?.board)) throw new Error(`Choose a ${p.picks} for this account first.`);
    return p.publish({ ...ctx, cfg });
  },
  async test(ctx) { return PROVIDERS[provider].check(await fresh(provider, ctx.account, ctx.cfg)); },
});
export const SOCIAL_ADAPTERS = {
  threads: adapter('threads', 'Threads (direct, your own Meta app)', 'Posts text, pictures and video to your Threads profile. Pictures and video need a public https address.', keys('Threads App ID', 'Threads App Secret')),
  pinterest: adapter('pinterest', 'Pinterest (direct, your own developer app)', 'Creates picture or video pins on a board you choose. For a video, attach one picture too if you want to pick the cover.', keys('App ID', 'App secret key')),
  youtube: adapter('youtube', 'YouTube (direct, your own Google project)', 'Uploads videos to your channel. The first line of your post becomes the video title.', [...keys(),
    { k: 'made_for_kids', label: 'Are your videos made for kids? (yes or no)', placeholder: 'YouTube requires this answer' }, { k: 'privacy', label: 'Visibility (public, unlisted or private)', placeholder: 'public' }]),
  google_business: adapter('google', 'Google Business Profile (direct, needs Google’s approval)', 'Posts updates to a business location. Google must approve API access for your project first.', keys()),
  tiktok: adapter('tiktok', 'TikTok (upload to your drafts)', 'Sends the video to your TikTok inbox. You add the caption and post it in the TikTok app.', keys('Client key', 'Client secret')),
};
