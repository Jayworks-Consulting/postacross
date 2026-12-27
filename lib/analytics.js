// Analytics. Everything is computed from stored rows. Every figure carries where it came from:
//  measured  = numbers fetched from the network or that you imported/entered/ingested, or clicks counted by this app's own links
//  sample    = demo data created by "Load sample workspace"
// Rates are derived from those figures and labelled "calculated". Nothing is predicted.
import { get, all } from './db.js';
import { hashtagsIn } from './text.js';
import { jparse, now, DAY, zonedParts } from './util.js';
import { STARTER_TIMES } from './networks.js';

const sum = (a, k) => a.reduce((s, x) => s + (x[k] || 0), 0);
export const engagement = (m) => (m.likes || 0) + (m.comments || 0) + (m.shares || 0) + (m.saves || 0);
export const rate = (m) => {
  const base = m.impressions || m.reach || 0;
  return base > 0 ? engagement(m) / base : null;
};

// One row per published target with its latest metrics.
export function targetRows(ws, { from = 0, to = now() + DAY, accountIds = null } = {}) {
  const rows = all(`SELECT t.id target_id, t.account_id, t.published_at, t.external_url, p.id post_id, p.body, p.media, p.campaign_id, p.category_id, p.link,
      a.network, a.name account_name, a.color account_color,
      m.impressions, m.reach, m.likes, m.comments, m.shares, m.saves, m.clicks, m.video_views, m.source, m.captured_at
    FROM post_targets t JOIN posts p ON p.id=t.post_id JOIN accounts a ON a.id=t.account_id
    LEFT JOIN post_metrics m ON m.id=(SELECT id FROM post_metrics WHERE target_id=t.id ORDER BY captured_at DESC, id DESC LIMIT 1)
    WHERE p.ws=? AND t.status='published' AND t.published_at>=? AND t.published_at<?`, ws, from, to);
  return rows.filter((r) => !accountIds || accountIds.includes(r.account_id)).map((r) => {
    const ids = jparse(r.media, []).map(Number).filter(Number.isInteger);
    const mime = ids.length ? (all(`SELECT mime FROM media WHERE id IN (${ids.join(',')})`).some((x) => /^video/.test(x.mime)) ? 'video' : 'image') : (/https?:\/\//.test(r.body || '') ? 'link' : 'text');
    return { ...r, type: mime, eng: r.source ? engagement(r) : null, rate: r.source ? rate(r) : null, hasMetrics: !!r.source };
  });
}

export function overview(ws, opts = {}) {
  const rows = targetRows(ws, opts);
  const withM = rows.filter((r) => r.hasMetrics);
  const sources = [...new Set(withM.map((r) => r.source))];
  const total = { impressions: sum(withM, 'impressions'), reach: sum(withM, 'reach'), likes: sum(withM, 'likes'), comments: sum(withM, 'comments'), shares: sum(withM, 'shares'), saves: sum(withM, 'saves'), clicks: sum(withM, 'clicks') };
  const eng = engagement(total);
  // A rate counts only posts that have a figure to divide by, post by post.
  const measured = withM.filter((r) => r.impressions || r.reach);
  const base = measured.reduce((t, r) => t + (r.impressions || r.reach), 0), baseEng = measured.reduce((t, r) => t + r.eng, 0);

  const byNetwork = {};
  for (const r of rows) {
    const k = r.network;
    byNetwork[k] ||= { network: k, posts: 0, withMetrics: 0, impressions: 0, engagement: 0, clicks: 0 };
    const b = byNetwork[k];
    b.posts++;
    if (r.hasMetrics) { b.withMetrics++; b.impressions += r.impressions || r.reach || 0; b.engagement += r.eng; if (r.impressions || r.reach) b.baseEng = (b.baseEng || 0) + r.eng; b.clicks += r.clicks || 0; }
  }
  const byDay = {};
  for (const r of rows) {
    const d = new Date(r.published_at).toISOString().slice(0, 10);
    byDay[d] ||= { day: d, posts: 0, engagement: 0, impressions: 0 };
    byDay[d].posts++;
    if (r.hasMetrics) { byDay[d].engagement += r.eng; byDay[d].impressions += r.impressions || r.reach || 0; }
  }
  const byType = {};
  for (const r of withM) {
    byType[r.type] ||= { type: r.type, posts: 0, rateSum: 0, rated: 0 };
    byType[r.type].posts++;
    if (r.rate != null) { byType[r.type].rateSum += r.rate; byType[r.type].rated++; }
  }
  const top = [...withM].filter((r) => r.rate != null).sort((a, b) => b.rate - a.rate).slice(0, 8).map(slim);
  const bottom = [...withM].filter((r) => r.rate != null).sort((a, b) => a.rate - b.rate).slice(0, 4).map(slim);
  const linkClicks = get(`SELECT COUNT(*) c FROM link_clicks c JOIN links l ON l.id=c.link_id WHERE l.ws=? AND c.at>=? AND c.at<?`, ws, opts.from || 0, opts.to || now() + DAY).c;

  return {
    posts: rows.length, postsWithMetrics: withM.length, sources,
    total, engagement: eng, engagementRate: base ? baseEng / base : null,
    byNetwork: Object.values(byNetwork).map((b) => ({ ...b, rate: b.impressions ? (b.baseEng || 0) / b.impressions : null })),
    byDay: Object.values(byDay).sort((a, b) => a.day.localeCompare(b.day)),
    byType: Object.values(byType).map((t) => ({ type: t.type, posts: t.posts, avgRate: t.rated ? t.rateSum / t.rated : null })),
    top, bottom, ownLinkClicks: linkClicks,
    basis: 'Figures are fetched from the network, or are those you imported, entered or sent in (the latest snapshot per post). Networks count views and reach differently. Rates are calculated: engagements divided by impressions, or by reach when impressions are missing.',
  };
}
const slim = (r) => ({ target_id: r.target_id, post_id: r.post_id, body: (r.body || '').slice(0, 140), network: r.network, account_name: r.account_name, type: r.type, rate: r.rate, impressions: r.impressions, eng: r.eng, published_at: r.published_at, url: r.external_url, source: r.source });

// Day-of-week x hour grid from your own measured posts, in the workspace time zone.
export function bestTimes(wsId, { accountId = null, minPosts = 2 } = {}) {
  const ws = get('SELECT tz FROM workspaces WHERE id=?', wsId);
  const rows = targetRows(wsId, { from: now() - 180 * DAY }).filter((r) => r.hasMetrics && r.rate != null && (!accountId || r.account_id === accountId));
  const cells = {};
  for (const r of rows) {
    const p = zonedParts(r.published_at, ws.tz);
    const k = `${p.dow}-${p.h}`;
    cells[k] ||= { dow: p.dow, hour: p.h, n: 0, sum: 0 };
    cells[k].n++; cells[k].sum += r.rate;
  }
  const grid = Object.values(cells).map((c) => ({ dow: c.dow, hour: c.hour, posts: c.n, avgRate: c.sum / c.n, enough: c.n >= minPosts }));
  const best = grid.filter((c) => c.enough).sort((a, b) => b.avgRate - a.avgRate).slice(0, 5);
  let starter = null;
  if (best.length < 3) {
    const net = accountId ? get('SELECT network FROM accounts WHERE id=?', accountId)?.network : null;
    starter = (STARTER_TIMES[net] || STARTER_TIMES.default).map(([dow, hour]) => ({ dow, hour }));
  }
  return {
    grid, best, starter, postsUsed: rows.length,
    basis: best.length >= 3
      ? `Calculated from ${rows.length} of your posts with results (cells need at least ${minPosts} posts). It shows what happened, not what will happen.`
      : 'Not enough of your own results yet. The starter times are a generic pattern, not measured for your audience. Import post results to get your own.',
  };
}

export function hashtagStats(ws, opts = {}) {
  const rows = targetRows(ws, opts).filter((r) => r.hasMetrics && r.rate != null);
  const map = {};
  for (const r of rows) for (const h of new Set(hashtagsIn(r.body))) {
    map[h] ||= { tag: h, posts: 0, sum: 0, imp: 0 };
    map[h].posts++; map[h].sum += r.rate; map[h].imp += r.impressions || r.reach || 0;
  }
  const overall = rows.length ? rows.reduce((s, r) => s + r.rate, 0) / rows.length : null;
  return { overall, tags: Object.values(map).map((t) => ({ tag: t.tag, posts: t.posts, avgRate: t.sum / t.posts, impressions: t.imp })).sort((a, b) => b.avgRate - a.avgRate), basis: 'Average calculated engagement rate of your posts that used each hashtag. With few posts per tag, treat as a hint, not proof.' };
}

// Daily totals for a whole Facebook Page or Instagram account, as Meta reports them.
export function pageFigures(ws) {
  const since = new Date(now() - 28 * DAY).toISOString().slice(0, 10);
  const by = {};
  for (const r of all(`SELECT i.*, a.name, a.network FROM account_insights i JOIN accounts a ON a.id=i.account_id WHERE i.ws=? AND i.day>=? ORDER BY i.day`, ws, since))
    (by[r.account_id] ||= { account_id: r.account_id, name: r.name, network: r.network, days: [] }).days.push({ day: r.day, views: r.views, reach: r.reach, engagements: r.engagements });
  const known = (a, k) => a.days.map((d) => d[k]).filter((v) => v != null);
  return Object.values(by).map((a) => {
    const views = known(a, 'views'), reach = known(a, 'reach'), eng = known(a, 'engagements');
    const sum = (l) => (l.length ? l.reduce((s, v) => s + v, 0) : null);
    // People overlap between days, so daily reach is averaged, never added up.
    return { ...a, views: sum(views), engagements: sum(eng), avgReach: reach.length ? Math.round(sum(reach) / reach.length) : null };
  });
}

export function growth(ws, accountIds = null) {
  const rows = all(`SELECT s.*, a.name account_name, a.network, a.color FROM account_stats s JOIN accounts a ON a.id=s.account_id WHERE s.ws=? ORDER BY s.day`, ws);
  const by = {};
  for (const r of rows) { if (accountIds && !accountIds.includes(r.account_id)) continue; (by[r.account_id] ||= { account_id: r.account_id, name: r.account_name, network: r.network, color: r.color, points: [], source: r.source }).points.push({ day: r.day, followers: r.followers }); by[r.account_id].source = r.source; }
  return Object.values(by).map((a) => {
    const f = a.points[0]?.followers, l = a.points[a.points.length - 1]?.followers;
    return { ...a, change: f != null && l != null ? l - f : null, changePct: f ? (l - f) / f : null };
  });
}

export function inboxStats(ws, from = 0, to = now() + DAY) {
  const rows = all('SELECT status, sentiment, received_at, first_reply_at, automated FROM inbox_items WHERE ws=? AND received_at>=? AND received_at<?', ws, from, to);
  const replied = rows.filter((r) => r.first_reply_at);
  const times = replied.map((r) => r.first_reply_at - r.received_at).filter((x) => x >= 0).sort((a, b) => a - b);
  const sent = { positive: 0, neutral: 0, negative: 0 };
  rows.forEach((r) => { if (sent[r.sentiment] != null) sent[r.sentiment]++; });
  return { total: rows.length, open: rows.filter((r) => r.status === 'open').length, replied: replied.length, automated: rows.filter((r) => r.automated).length, medianFirstReplyMs: times.length ? times[Math.floor(times.length / 2)] : null, sentiment: sent, basis: 'Counts of messages in this app. Sentiment is an estimate from simple word lists.' };
}

export function linkStats(ws, from = 0, to = now() + DAY) {
  const rows = all(`SELECT l.network, l.campaign_id, l.member_id, COUNT(c.id) clicks FROM links l LEFT JOIN link_clicks c ON c.link_id=l.id AND c.at>=? AND c.at<?
    WHERE l.ws=? GROUP BY l.id`, from, to, ws);
  const byNet = {};
  for (const r of rows) byNet[r.network || 'other'] = (byNet[r.network || 'other'] || 0) + r.clicks;
  return { total: rows.reduce((s, r) => s + r.clicks, 0), byNetwork: Object.entries(byNet).map(([network, clicks]) => ({ network, clicks })).sort((a, b) => b.clicks - a.clicks), basis: 'Clicks counted by this app on its own short links. Bots and link previews can add a few.' };
}

// ---------- Competitors ----------
export function competitorBoard(ws) {
  const comps = all('SELECT * FROM competitors WHERE ws=? ORDER BY name', ws);
  const rows = comps.map((c) => {
    const stats = all('SELECT * FROM competitor_stats WHERE competitor_id=? ORDER BY day', c.id);
    const f = stats[0], l = stats[stats.length - 1];
    const eng = l && l.followers ? ((l.avg_likes || 0) + (l.avg_comments || 0) + (l.avg_shares || 0)) / l.followers : null;
    const days = f && l && f.day !== l.day ? (new Date(l.day) - new Date(f.day)) / DAY : null;
    return { ...c, stats, latest: l || null, followerChange: days ? l.followers - f.followers : null, followerChangePct: days && f.followers ? (l.followers - f.followers) / f.followers : null,
      engagementPerFollower: eng, postsPerWeek: l?.posts != null ? l.posts : null, spanDays: days };
  });
  // Your own accounts, on the same basis, from your measured post results.
  const mine = all('SELECT * FROM accounts WHERE ws=? AND active=1', ws).map((a) => {
    const prs = targetRows(ws, { from: now() - 30 * DAY, accountIds: [a.id] }).filter((r) => r.hasMetrics);
    const stats = all('SELECT day, followers FROM account_stats WHERE account_id=? AND followers IS NOT NULL ORDER BY day', a.id);
    const fol = stats[stats.length - 1]?.followers ?? null;
    const change = stats.length > 1 && stats[0].followers ? (fol - stats[0].followers) / stats[0].followers : null;
    const avg = (k) => (prs.length ? sum(prs, k) / prs.length : null);
    const epf = fol && prs.length ? (avg('likes') + avg('comments') + avg('shares')) / fol : null;
    return { id: a.id, name: a.name, network: a.network, followers: fol, stats, followerChangePct: change, posts30: targetRows(ws, { from: now() - 30 * DAY, accountIds: [a.id] }).length, engagementPerFollower: epf };
  });
  return { competitors: rows, mine, basis: 'Competitor figures are the ones you typed or imported, or (Instagram, Bluesky, Mastodon) read from the network’s official service; see "Saved numbers" for which. Sample figures are demo data. "Engagement per follower" = (average likes + comments + shares) / followers, calculated the same way for you and them, so it is a fair comparison but not a network-official rate.' };
}
