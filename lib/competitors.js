// Competitors' public posts, and what did well in a month.
// Automatic only where the network offers an official way to read another account: Instagram professional accounts
// (Business Discovery, through your own connected account), Bluesky and Mastodon. Everything else is typed or imported.
// Nothing is scraped. YouTube is deliberately left out: its developer policy does not allow new figures to be worked
// out from its data or channels with different owners to be combined.
import './env.js';
import { get, all, run, tx } from './db.js';
import { safeFetch, readText } from './fetcher.js';
import { NETWORKS } from './networks.js';
import { open } from './secrets.js';
import * as META from './meta.js';
import { now, DAY, bad, jparse, csvObjects, zonedParts, zonedToEpoch } from './util.js';

const T = () => process.env.POSTACROSS_ALLOW_PRIVATE === '1';
const BSKY = () => (T() && process.env.POSTACROSS_BSKY_API) || 'https://public.api.bsky.app';
const mastodonBase = (host) => (T() && process.env.POSTACROSS_MASTODON_API) || `https://${host}`;

export const AUTOMATIC = ['instagram', 'bluesky', 'mastodon'];
const WAIT = 10 * 60000; // between two checks of one account

// ---------- Reading a pasted profile address ----------
const HOSTS = { 'instagram.com': 'instagram', 'bsky.app': 'bluesky', 'facebook.com': 'facebook', 'x.com': 'x', 'twitter.com': 'x', 'linkedin.com': 'linkedin',
  'tiktok.com': 'tiktok', 'youtube.com': 'youtube', 'threads.net': 'threads', 'threads.com': 'threads', 'pinterest.com': 'pinterest' };

// First parts of an address that lead to a post or a page of the site itself, not to somebody's profile.
const NOT_A_NAME = new Set(['p', 'reel', 'reels', 'tv', 'stories', 'explore', 'accounts', 'i', 'home', 'search', 'intent', 'hashtag', 'watch', 'shorts', 'playlist', 'results', 'feed', 'live', 'embed',
  'groups', 'share', 'sharer', 'events', 'photo', 'photo.php', 'story.php', 'permalink.php', 'pin', 'video', 'tag', 'posts']);

export function parseLink(link) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(String(link).trim()) ? String(link).trim() : `https://${String(link).trim()}`); } catch { throw bad('That does not look like a profile address.'); }
  // "www." and the like are only dropped from the big sites: m.social is a server's real name.
  const full = u.hostname.toLowerCase(), short = full.replace(/^(www|m|mobile|[a-z]{2})\./, '');
  const host = HOSTS[short] ? short : full.replace(/^www\./, '');
  const parts = u.pathname.split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  let network = HOSTS[host], handle = '';
  if (network === 'bluesky') handle = parts[0] === 'profile' ? parts[1] : '';
  else if (network === 'linkedin') handle = ['company', 'in', 'school'].includes(parts[0]) ? parts[1] : '';
  else if (network === 'youtube') handle = ['channel', 'c', 'user'].includes(parts[0]) ? parts[1] : NOT_A_NAME.has(parts[0]) ? '' : parts[0];
  else if (network === 'tiktok' || network === 'threads') handle = parts[0]?.startsWith('@') ? parts[0] : '';
  else if (network === 'facebook') handle = parts[0] === 'profile.php' ? u.searchParams.get('id') : ['pages', 'people'].includes(parts[0]) ? parts[1] : NOT_A_NAME.has(parts[0]) ? '' : parts[0];
  else if (network) handle = NOT_A_NAME.has(parts[0]) ? '' : parts[0];
  else if (parts.length === 1 && /^@[\w.]+(@[\w.-]+)?$/.test(parts[0]) && host.includes('.')) {
    network = 'mastodon';
    const [, user, other] = parts[0].split('@');
    handle = `${user}@${other || host}`;
  }
  handle = String(handle || '').replace(/^@/, '');
  if (!network || !handle) throw bad('Paste the address of a profile, for example https://instagram.com/name or https://bsky.app/profile/name.bsky.social');
  if (!/^[\w.@-]{1,200}$/.test(handle) && !['linkedin', 'facebook'].includes(network)) throw bad('That profile name has characters that are not allowed.');
  return { network, handle: handle.slice(0, 200), name: handle.split('@')[0].slice(0, 80) };
}

// ---------- Fetching ----------
async function json(url, what, opts) {
  const res = await safeFetch(url, opts);
  const text = await readText(res, 5e6);
  if (!res.ok) throw bad(`${what} answered ${res.status}. Check the name is right and the account is public.`);
  try { return JSON.parse(text); } catch { throw bad(`${what} sent something that could not be read.`); }
}
const count = (v) => (Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
const OLD = () => now() - 100 * DAY; // far enough back for this month and the two before

async function bluesky(c) {
  const actor = encodeURIComponent(c.handle.replace(/^@/, ''));
  const profile = await json(`${BSKY()}/xrpc/app.bsky.actor.getProfile?actor=${actor}`, 'Bluesky');
  const posts = []; let cursor = '';
  for (let page = 0; page < 3; page++) {
    const r = await json(`${BSKY()}/xrpc/app.bsky.feed.getAuthorFeed?actor=${actor}&limit=100&filter=posts_no_replies${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, 'Bluesky');
    for (const { post: p, reason } of r.feed || []) {
      if (reason || !p) continue; // someone else's post, passed on
      const kind = String(p.embed?.$type || '');
      posts.push({ ext_id: p.uri, published_at: Date.parse(p.record?.createdAt), url: `https://bsky.app/profile/${c.handle}/post/${String(p.uri).split('/').pop()}`, text: p.record?.text,
        format: /video/.test(kind) ? 'video' : /images/.test(kind) ? 'image' : /external/.test(kind) ? 'link' : 'text', likes: count(p.likeCount), comments: count(p.replyCount), shares: count(p.repostCount) });
    }
    cursor = r.cursor || '';
    if (!cursor || posts.at(-1)?.published_at < OLD()) break;
  }
  return { followers: count(profile.followersCount), name: profile.displayName, posts };
}

const plain = (html) => String(html || '').replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();

async function mastodon(c) {
  const [user, host] = c.handle.replace(/^@/, '').split('@');
  if (!user || !/^[\w-]+(\.[\w-]+)+$/.test(host || '')) throw bad('A Mastodon name looks like name@server.social.');
  const base = mastodonBase(host);
  const acct = await json(`${base}/api/v1/accounts/lookup?acct=${encodeURIComponent(user)}`, 'Mastodon');
  const posts = []; let max = '';
  for (let page = 0; page < 3; page++) {
    const list = await json(`${base}/api/v1/accounts/${encodeURIComponent(acct.id)}/statuses?limit=40&exclude_replies=true&exclude_reblogs=true${max ? `&max_id=${encodeURIComponent(max)}` : ''}`, 'Mastodon');
    for (const s of list) {
      const media = s.media_attachments?.[0]?.type;
      posts.push({ ext_id: s.id, published_at: Date.parse(s.created_at), url: s.url, text: plain(s.content), format: media === 'video' || media === 'gifv' ? 'video' : media === 'image' ? 'image' : s.card ? 'link' : 'text',
        likes: count(s.favourites_count), comments: count(s.replies_count), shares: count(s.reblogs_count) });
    }
    max = list.at(-1)?.id;
    if (list.length < 40 || posts.at(-1)?.published_at < OLD()) break;
  }
  return { followers: count(acct.followers_count), name: acct.display_name, posts };
}

// Your own connected Instagram account that can be used to look others up.
function instagramLogin(ws) {
  for (const a of all("SELECT * FROM accounts WHERE ws=? AND adapter='instagram' AND active=1", ws)) {
    const cfg = { ...jparse(a.config_public, {}), ...jparse(open(a.secret), {}) };
    if (cfg.page_token && cfg.ig_id) return cfg;
  }
  return null;
}

async function instagram(c) {
  const cfg = instagramLogin(c.ws);
  if (!cfg) throw bad('Connect your own Instagram business or creator account in Accounts first. Instagram only allows looking up others through it.');
  const user = c.handle.replace(/^@/, '');
  if (!/^[\w.]{1,30}$/.test(user)) throw bad('That is not an Instagram user name.');
  const fields = `business_discovery.username(${user}){name,followers_count,media.limit(50){id,caption,like_count,comments_count,media_type,media_product_type,timestamp,permalink}}`;
  const r = await META.getJson(cfg, `/${cfg.ig_id}`, { fields }, 'Instagram lookup').catch((e) => { throw bad(`${e.message} Looking others up needs the extra permission: in Analytics > Automatic figures, switch figures on for your own Instagram account, tick the permission box and reconnect it. Only business and creator accounts can be looked up.`); });
  const d = r.business_discovery || {};
  return { followers: count(d.followers_count), name: d.name, posts: (d.media?.data || []).map((m) => ({ ext_id: m.id, published_at: Date.parse(m.timestamp), url: m.permalink, text: m.caption,
    format: m.media_product_type === 'REELS' || m.media_type === 'VIDEO' ? 'video' : m.media_type === 'CAROUSEL_ALBUM' ? 'carousel' : 'image', likes: count(m.like_count), comments: count(m.comments_count), shares: null })) };
}

const FETCH = { instagram, bluesky, mastodon };
const safeLink = (v) => (/^https?:\/\/[^\s]+$/i.test(String(v || '')) ? String(v).slice(0, 1000) : '');

function savePost(c, p, source) {
  run(`INSERT INTO competitor_posts(ws,competitor_id,ext_id,published_at,url,text,format,likes,comments,shares,source,fetched_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(competitor_id,ext_id) DO UPDATE SET published_at=excluded.published_at,url=excluded.url,text=excluded.text,format=excluded.format,likes=excluded.likes,comments=excluded.comments,shares=excluded.shares,source=excluded.source,fetched_at=excluded.fetched_at`,
    c.ws, c.id, String(p.ext_id), p.published_at, safeLink(p.url), String(p.text || '').slice(0, 3000), p.format || 'other', p.likes ?? null, p.comments ?? null, p.shares ?? null, source, now());
}

const bareUrl = (u) => String(u || '').replace(/[?#].*$/, '').replace(/\/+$/, '');

export function mine(ws, id) {
  const c = get('SELECT * FROM competitors WHERE id=? AND ws=?', id, ws);
  if (!c) throw bad('Unknown competitor.');
  return c;
}

export async function refresh(ws, id) {
  const c = mine(ws, id);
  if (!FETCH[c.network]) throw bad(`${NETWORKS[c.network]?.label || c.network} does not let an app read other accounts. Add their posts by hand or paste a spreadsheet.`);
  if (c.fetched_at && now() - c.fetched_at < WAIT) throw bad('Checked a few minutes ago. Try again shortly.');
  let got;
  try { got = await FETCH[c.network](c); } catch (e) {
    run('UPDATE competitors SET fetch_error=? WHERE id=? AND ws=?', String(e.message).slice(0, 300), id, ws);
    throw e.status ? e : bad(e.message);
  }
  // The row may have been removed (and its number reused) while we were waiting.
  if (!get('SELECT 1 x FROM competitors WHERE id=? AND ws=? AND handle=? AND network=?', id, ws, c.handle, c.network)) throw bad('That competitor was changed. Try again.');
  const posts = got.posts.filter((p) => p.ext_id && Number.isFinite(p.published_at));
  tx(() => {
    // The network's copy of a post replaces one typed in by hand, so it is not counted twice.
    const typed = all("SELECT id,url FROM competitor_posts WHERE competitor_id=? AND source='typed' AND url<>''", id);
    for (const p of posts) {
      for (const t of typed) if (p.url && bareUrl(t.url) === bareUrl(p.url)) run('DELETE FROM competitor_posts WHERE id=?', t.id);
      savePost(c, p, 'api');
    }
    run("UPDATE competitors SET fetched_at=?, fetch_error='' WHERE id=?", now(), id);
    if (got.followers == null) return;
    // Keep the follower comparison up to date from the same visit.
    const week = posts.filter((p) => p.published_at > now() - 7 * DAY).length;
    const recent = posts.slice(0, 20), avg = (k) => { const v = recent.map((p) => p[k]).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    // A day you typed yourself is left as you wrote it.
    run(`INSERT INTO competitor_stats(ws,competitor_id,day,followers,posts,avg_likes,avg_comments,avg_shares,source) VALUES(?,?,?,?,?,?,?,?,'api')
      ON CONFLICT(competitor_id,day) DO UPDATE SET followers=excluded.followers,posts=excluded.posts,avg_likes=excluded.avg_likes,avg_comments=excluded.avg_comments,avg_shares=excluded.avg_shares WHERE competitor_stats.source<>'typed'`,
      ws, id, new Date().toISOString().slice(0, 10), got.followers, week, avg('likes'), avg('comments'), avg('shares'));
  });
  return { found: posts.length };
}

// Start following an account from its address. Automatic networks are read straight away.
export async function addByLink(ws, link, name) {
  const p = parseLink(link);
  let c = get('SELECT * FROM competitors WHERE ws=? AND network=? AND lower(handle)=lower(?)', ws, p.network, p.handle);
  if (!c) {
    const id = Number(run('INSERT INTO competitors(ws,name,network,handle,created_at) VALUES(?,?,?,?,?)', ws, String(name || '').trim().slice(0, 80) || p.name, p.network, p.handle, now()).lastInsertRowid);
    c = mine(ws, id);
  }
  if (!FETCH[p.network]) return { competitor: c, automatic: false, found: 0 };
  try { return { competitor: c, automatic: true, ...(await refresh(ws, c.id)) }; } catch (e) { return { competitor: c, automatic: true, found: 0, error: e.message }; }
}

// ---------- Typed and imported posts ----------
const FORMATS = ['image', 'video', 'carousel', 'text', 'link', 'other'];
const figure = (v) => (String(v ?? '').trim() === '' ? null : Number.isFinite(+v) && +v >= 0 ? Math.round(+v) : NaN);

export function addPosts(ws, id, body, tz) {
  const c = mine(ws, id);
  const rows = body.csv ? csvObjects(body.csv) : [body];
  if (rows.length > 500) throw bad(`Up to 500 rows at a time. This has ${rows.length}: split it and paste each part.`);
  let n = 0; const errors = [];
  const read = new Set(all("SELECT url FROM competitor_posts WHERE competitor_id=? AND source='api'", c.id).map((p) => bareUrl(p.url)));
  rows.forEach((r, i) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(r.day || '').trim());
    const fig = { likes: figure(r.likes), comments: figure(r.comments), shares: figure(r.shares) };
    const text = String(r.text || '').trim(), url = String(r.url || '').trim();
    const real = m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toISOString().slice(0, 10) === m[0]; // no 31 February
    const error = !real ? 'needs a real day like 2026-01-31' : url && read.has(bareUrl(url)) ? 'already read from the network' : !text && !url ? 'needs the words or the address of the post' : url && !safeLink(url) ? 'the address must start with http:// or https://'
      : Object.values(fig).some(Number.isNaN) ? 'likes, comments and shares must be numbers' : '';
    if (error) { errors.push({ row: i + 2, error }); return; }
    const format = FORMATS.includes(String(r.format || '').toLowerCase()) ? String(r.format).toLowerCase() : 'other';
    savePost(c, { ext_id: url || `typed:${m[0]}:${text.slice(0, 120)}`, published_at: zonedToEpoch(+m[1], +m[2], +m[3], 12, 0, tz), url, text, format, ...fig }, 'typed');
    n++;
  });
  return { updated: n, errors };
}

export function deletePost(ws, id) {
  if (!run('DELETE FROM competitor_posts WHERE id=? AND ws=?', id, ws).changes) throw bad('Unknown post.');
}

// ---------- What did well in a month ----------
const engagement = (p) => (p.likes == null && p.comments == null && p.shares == null ? null : (p.likes || 0) + (p.comments || 0) + (p.shares || 0));
const median = (v) => { if (!v.length) return null; const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const tags = (t) => [...new Set((String(t || '').match(/#[\p{L}\p{N}_]+/gu) || []).map((x) => x.toLowerCase()))];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WORD = { image: 'single pictures', video: 'videos', carousel: 'carousels (several pictures)', text: 'text-only posts', link: 'posts with a link' };
const MIN = 3; // posts in a group before anything is said about it

function group(posts, key) {
  const m = new Map();
  for (const p of posts) for (const k of [key(p)].flat()) { if (!m.has(k)) m.set(k, []); m.get(k).push(p); }
  return [...m].map(([k, list]) => { const scored = list.map((p) => p.lift).filter((x) => x != null); return { key: k, posts: list.length, scored: scored.length, lift: scored.length ? Math.round(median(scored) * 100) / 100 : null }; })
    .sort((a, b) => (b.lift ?? -1) - (a.lift ?? -1) || b.posts - a.posts);
}

export function report(ws, { month, network, tz = 'UTC' }) {
  const t = zonedParts(now(), tz);
  const [y, m] = /^\d{4}-(0[1-9]|1[0-2])$/.test(month || '') ? month.split('-').map(Number) : [t.y, t.mo];
  const from = zonedToEpoch(y, m, 1, 0, 0, tz), to = zonedToEpoch(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 1, 0, 0, tz);
  const comps = all('SELECT * FROM competitors WHERE ws=? ORDER BY name', ws).filter((c) => !network || c.network === network);
  const posts = [], accounts = [];
  for (const c of comps) {
    const rows = all('SELECT * FROM competitor_posts WHERE ws=? AND competitor_id=? ORDER BY published_at DESC', ws, c.id);
    // "Usual" is that account's own middle post, so a small account and a large one can be compared fairly.
    const usual = median(rows.slice(0, 100).map(engagement).filter((x) => x != null));
    const inMonth = rows.filter((p) => p.published_at >= from && p.published_at < to).map((p) => {
      const e = engagement(p);
      return { ...p, engagement: e, lift: e != null && usual > 0 ? Math.round((e / usual) * 100) / 100 : null, competitor: c.name, network: c.network };
    });
    posts.push(...inMonth);
    accounts.push({ id: c.id, name: c.name, network: c.network, handle: c.handle, automatic: AUTOMATIC.includes(c.network), fetched_at: c.fetched_at, fetch_error: c.fetch_error,
      posts: inMonth.length, typical: usual, saved: rows.length });
  }
  const formats = group(posts.filter((p) => p.format !== 'other'), (p) => p.format);
  const weekdays = group(posts, (p) => DAYS[zonedParts(p.published_at, tz).dow]);
  const hashtags = group(posts.filter((p) => tags(p.text).length), (p) => tags(p.text)).filter((g) => g.scored >= 2).slice(0, 12);
  const top = posts.filter((p) => p.lift != null).sort((a, b) => b.lift - a.lift).slice(0, 10);

  const directions = [];
  const best = (list) => list.filter((g) => g.scored >= MIN && g.lift > 1.1)[0];
  const f = best(formats);
  if (f) directions.push({ text: `Try more ${WORD[f.key] || f.key}.`, why: `${f.scored} of these this month; the middle one got ${f.lift} times what that account usually gets.` });
  const d = best(weekdays);
  if (d) directions.push({ text: `Test posting on ${d.key}.`, why: `${d.scored} posts on ${d.key}s; the middle one got ${d.lift} times usual.` });
  const h = hashtags.filter((g) => g.scored >= MIN && g.lift > 1.1).slice(0, 4);
  if (h.length) directions.push({ text: `Look at the subjects behind ${h.map((g) => g.key).join(', ')}.`, why: `Posts carrying these did better than usual (${h.map((g) => `${g.lift}x`).join(', ')}).` });
  const busy = accounts.filter((a) => a.posts).sort((a, b) => b.posts - a.posts)[0];
  if (busy && busy.posts >= MIN) directions.push({ text: `Set a steady posting rhythm. The busiest account here is ${busy.name}.`, why: `${busy.posts} posts saved for them this month.` });

  return { current: `${t.y}-${String(t.mo).padStart(2, '0')}`, month: `${y}-${String(m).padStart(2, '0')}`, accounts, posts: posts.length, scored: posts.filter((p) => p.lift != null).length, top, formats, weekdays, hashtags, directions,
    basis: 'Public likes, comments and shares, from the network’s official service or typed by you. "Times usual" is calculated against that account’s own middle post. It shows what drew a response, not why, and newer posts have had less time to collect it.' };
}

// Only figures and hashtags go to the writing assistant, never other people's words.
export function topicFor(r, brand) {
  const t = r.directions.map((d) => d.text).join(' ');
  return `${brand}: fresh, original post ideas for the coming month. What drew responses for similar accounts: ${t} ${r.hashtags.slice(0, 5).map((h) => h.key).join(' ')}`.slice(0, 500);
}
