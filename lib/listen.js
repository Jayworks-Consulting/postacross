// RSS/Atom reading for content curation and social listening (brand and keyword monitors).
// Free sources only: Google News search feed and Reddit search feed, read through safeFetch. Sentiment is an estimate.
import { get, all, run } from './db.js';
import { safeFetch, readText } from './fetcher.js';
import { sentiment } from './text.js';
import { now, jparse, bad, DAY } from './util.js';
import * as P from './posts.js';

const decode = (s) => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&')
  .replace(/&#(x[0-9a-f]+|\d+);/gi, (all_, n) => { const c = Number(/^x/i.test(n) ? '0' + n : n); return c <= 0x10ffff ? String.fromCodePoint(c) : all_; });
const strip = (s) => decode(s).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const tag = (x, t) => x.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`, 'i'))?.[1] ?? '';

// Found by walking forward once: a single expression over a hostile feed can take minutes and stall everything else.
function blocksOf(xml, max = 60) {
  const found = [], open = /<(item|entry)[\s>]/gi, gone = new Set();
  let m;
  while (found.length < max && (m = open.exec(xml))) {
    const name = m[1].toLowerCase();
    if (gone.has(name)) continue;
    const close = new RegExp(`</${name}>`, 'gi');
    close.lastIndex = open.lastIndex;
    const end = close.exec(xml);
    if (!end) { gone.add(name); continue; }
    found.push(xml.slice(m.index, Math.min(close.lastIndex, m.index + 50000))); // the field expressions below stay cheap
    open.lastIndex = close.lastIndex;
  }
  return found;
}
export function parseFeed(xml) {
  const items = [];
  for (const b of blocksOf(String(xml))) {
    let link = strip(tag(b, 'link'));
    if (!link) link = b.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1] || '';
    const title = strip(tag(b, 'title'));
    const when = Date.parse(strip(tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date')));
    const summary = strip(tag(b, 'description') || tag(b, 'summary') || tag(b, 'content')).slice(0, 400);
    const guid = strip(tag(b, 'guid') || tag(b, 'id')) || link || title;
    if (title && /^https?:\/\//i.test(link)) items.push({ title, link: decode(link), summary, published_at: Number.isFinite(when) ? when : now(), guid });
  }
  return items;
}

async function fetchFeed(url) {
  const res = await safeFetch(url, { headers: { 'user-agent': 'PostAcross/1.0 (feed reader)', accept: 'application/rss+xml, application/atom+xml, text/xml, */*' } });
  if (!res.ok) throw new Error(`The feed answered ${res.status}`);
  return parseFeed(await readText(res));
}

// ---------- Curation feeds ----------
// A feed can turn new articles into drafts. Never anything else: a person reviews each draft in Compose.
const MAX_DRAFTS_PER_REFRESH = 5;
export function draftText(template, item) {
  const t = String(template || '{title}').trim() || '{title}';
  return t.replace(/\{title\}/g, item.title).replace(/\{summary\}/g, item.summary || '').replace(/\{link\}/g, item.link).trim();
}
export function draftFromItem(ws, feed, itemId) {
  const it = get('SELECT * FROM feed_items WHERE id=? AND ws=?', itemId, ws);
  if (!it) throw bad('Article not found');
  if (it.post_id && get('SELECT 1 x FROM posts WHERE id=? AND ws=?', it.post_id, ws)) throw bad('This article already has a draft.');
  const ids = jparse(feed.draft_accounts, []).map(Number).filter((id) => get('SELECT 1 x FROM accounts WHERE id=? AND ws=?', id, ws));
  const [post] = P.savePost(ws, { id: null, role: 'editor' }, {
    mode: 'draft', title: it.title.slice(0, 120), body: draftText(feed.draft_template, it), link: it.link, notes: `From ${feed.name}: ${it.link}`,
    targets: ids.map((account_id) => ({ account_id })),
  });
  run(`UPDATE feed_items SET status='drafted',post_id=? WHERE id=?`, post.id, it.id);
  return post;
}
function autoDraft(ws, feed, newIds) {
  if (!feed.auto_draft) { if (feed.auto_since) run('UPDATE feeds SET auto_since=NULL WHERE id=?', feed.id); return 0; }
  if (!feed.auto_since) { run('UPDATE feeds SET auto_since=? WHERE id=?', now(), feed.id); return 0; } // only articles that arrive after it was switched on
  let made = 0;
  for (const id of newIds) {
    const it = get('SELECT published_at FROM feed_items WHERE id=?', id);
    if (it.published_at < feed.auto_since - DAY) continue; // an old article that merely appeared in the feed
    if (made >= MAX_DRAFTS_PER_REFRESH) break;
    try { draftFromItem(ws, feed, id); made++; } catch { /* leave it as a normal article */ }
  }
  return made;
}
export async function refreshFeed(ws, feedId) {
  const f = get('SELECT * FROM feeds WHERE id=? AND ws=?', feedId, ws);
  if (!f) throw bad('Feed not found');
  try {
    const items = await fetchFeed(f.url);
    let added = 0;
    const newIds = [];
    for (const it of items) {
      const r = run('INSERT OR IGNORE INTO feed_items(ws,feed_id,guid,title,link,summary,published_at) VALUES(?,?,?,?,?,?,?)', ws, f.id, it.guid, it.title, it.link, it.summary, it.published_at);
      added += Number(r.changes);
      if (Number(r.changes)) newIds.push(Number(r.lastInsertRowid));
    }
    run('UPDATE feeds SET last_fetched=?,last_error=? WHERE id=?', now(), '', f.id);
    const drafted = autoDraft(ws, get('SELECT * FROM feeds WHERE id=?', f.id), newIds.reverse());
    return { added, total: items.length, drafted };
  } catch (e) {
    run('UPDATE feeds SET last_fetched=?,last_error=? WHERE id=?', now(), String(e.message).slice(0, 200), f.id);
    throw e;
  }
}

// ---------- Listening ----------
export function sourceUrl(kind, query) {
  const q = encodeURIComponent(query);
  if (kind === 'news') return `https://news.google.com/rss/search?q=${q}&hl=en&gl=US&ceid=US:en`;
  if (kind === 'reddit') return `https://www.reddit.com/search.rss?q=${q}&sort=new`;
  return null;
}

export async function runMonitor(ws, id) {
  const m = get('SELECT * FROM monitors WHERE id=? AND ws=?', id, ws);
  if (!m) throw bad('Monitor not found');
  let added = 0;
  const errors = [];
  for (const kind of jparse(m.sources, ['news'])) {
    const url = sourceUrl(kind, m.query);
    if (!url) continue;
    try {
      for (const it of await fetchFeed(url)) {
        const host = (() => { try { return new URL(it.link).hostname.replace(/^www\./, ''); } catch { return kind; } })();
        const src = kind === 'reddit' ? 'Reddit' : (it.title.split(' - ').pop() || host);
        const r = run('INSERT OR IGNORE INTO mentions(ws,monitor_id,title,url,source,snippet,published_at,sentiment) VALUES(?,?,?,?,?,?,?,?)',
          ws, m.id, it.title.slice(0, 300), it.link, src.slice(0, 80), it.summary, it.published_at, sentiment(`${it.title} ${it.summary}`));
        added += Number(r.changes);
      }
    } catch (e) { errors.push(`${kind}: ${e.message}`); }
  }
  run('UPDATE monitors SET last_run=?,last_error=? WHERE id=?', now(), errors.join('; ').slice(0, 300), m.id);
  return { added, errors };
}

export function listeningSummary(ws, days = 30, monitorId = 0) {
  const since = now() - days * DAY;
  const one = monitorId ? ' AND mn.monitor_id=?' : '';
  const extra = monitorId ? [monitorId] : [];
  const found = all(`SELECT mn.*, m.name monitor_name FROM mentions mn JOIN monitors m ON m.id=mn.monitor_id WHERE mn.ws=? AND mn.published_at>=?${one} ORDER BY mn.published_at DESC`, ws, since, ...extra);
  // Hidden ("not relevant") mentions stay listed so they can be restored, but are left out of every count.
  const rows = found.filter((r) => r.status !== 'hidden');
  const previous = get(`SELECT COUNT(*) n FROM mentions mn WHERE mn.ws=? AND mn.published_at>=? AND mn.published_at<? AND mn.status<>'hidden'${one}`, ws, since - days * DAY, since, ...extra).n;
  const byDay = {}, bySource = {}, sent = { positive: 0, neutral: 0, negative: 0 };
  for (const r of rows) {
    const d = new Date(r.published_at).toISOString().slice(0, 10);
    byDay[d] = (byDay[d] || 0) + 1;
    bySource[r.source] = (bySource[r.source] || 0) + 1;
    if (sent[r.sentiment] != null) sent[r.sentiment]++;
  }
  return {
    total: rows.length, sentiment: sent,
    byDay: Object.entries(byDay).sort().map(([day, n]) => ({ day, n })),
    topSources: Object.entries(bySource).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([source, n]) => ({ source, n })),
    previous,
    mentions: [...rows.slice(0, 120), ...found.filter((r) => r.status === 'hidden').slice(0, 40)],
    basis: 'Public articles and posts found by the search feeds you enabled. It is a sample of the web, not every mention. Sentiment is an estimate from simple word lists.',
  };
}
