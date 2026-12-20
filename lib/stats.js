// Fetching results for published posts, and follower counts, from the networks that let an app read them.
// Only reads. A figure a network does not give is left as it was (never invented, never overwritten with zero).
// Every request goes through safeFetch (directly, or through the helpers imported here).
import './env.js';
import { get, all, run } from './db.js';
import { ADAPTERS } from './adapters.js';
import { call, https } from './channels.js';
import * as META from './meta.js';
import * as X from './x.js';
import * as LI from './linkedin.js';
import { now, bad, DAY } from './util.js';

const HOUR = 3600000;
const bearer = (t) => ({ headers: { authorization: `Bearer ${t}` } });
const num = (v) => (Number.isFinite(+v) && v !== null && v !== '' ? Math.round(+v) : undefined);
const FIELDS = ['impressions', 'reach', 'likes', 'comments', 'shares', 'saves', 'video_views'];

// Meta insights come back as [{name, values:[{value}]}].
const insight = (r) => Object.fromEntries((r.data || []).map((m) => [m.name, num(m.values?.[0]?.value ?? m.total_value?.value)]));

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

const facebook = {
  scopes: ['read_insights'], detail: 'views and reach, for posts and the whole Page',
  note: 'Reactions, comments and shares. Views and reach need one extra permission.',
  async post({ cfg, id, detail, warn }) {
    META.needPage(cfg);
    const fields = 'reactions.limit(0).summary(total_count),comments.limit(0).summary(total_count)';
    let r;
    // Videos have no "shares" field, so ask again without it.
    try { r = await META.getJson(cfg, `/${id}`, { fields: fields + ',shares' }, 'Facebook figures'); }
    catch { r = await META.getJson(cfg, `/${id}`, { fields }, 'Facebook figures'); r.noShares = true; }
    const out = { likes: num(r.reactions?.summary?.total_count), comments: num(r.comments?.summary?.total_count), shares: r.noShares ? undefined : num(r.shares?.count ?? 0) };
    if (detail) {
      try {
        const i = insight(await META.getJson(cfg, `/${id}/insights`, { metric: 'post_media_view,post_total_media_view_unique' }, 'Facebook views and reach'));
        out.impressions = i.post_media_view; out.reach = i.post_total_media_view_unique;
      } catch (e) { warn(e.message); }
    }
    return out;
  },
  // Meta's value marks the end of the day it counts, so the day is the one before. A Page under 100 likes gets nothing.
  async daily({ cfg }) {
    META.needPage(cfg);
    const names = { page_media_view: 'views', page_total_media_view_unique: 'reach', page_post_engagements: 'engagements' };
    const r = await META.getJson(cfg, `/${cfg.page_id}/insights`, { metric: Object.keys(names).join(','), period: 'day' }, 'Facebook Page figures');
    const days = {};
    for (const m of r.data || []) for (const v of m.values || []) {
      const end = Date.parse(v.end_time);
      if (names[m.name] && end) (days[dayOf(end - DAY)] ||= {})[names[m.name]] = num(v.value);
    }
    return days;
  },
  async followers({ cfg }) { META.needPage(cfg); return (await META.getJson(cfg, `/${cfg.page_id}`, { fields: 'followers_count' }, 'Facebook followers')).followers_count; },
};

const instagram = {
  scopes: ['instagram_manage_insights'], detail: 'views, reach, saves and shares, for posts and the whole account',
  note: 'Likes and comments. Views, reach, saves and shares need one extra permission.',
  async post({ cfg, id, detail, warn }) {
    META.needPage(cfg);
    const r = await META.getJson(cfg, `/${id}`, { fields: 'like_count,comments_count' }, 'Instagram figures');
    const out = { likes: num(r.like_count), comments: num(r.comments_count) };
    if (detail) {
      try {
        const i = insight(await META.getJson(cfg, `/${id}/insights`, { metric: 'views,reach,saved,shares' }, 'Instagram views and reach'));
        Object.assign(out, { impressions: i.views, reach: i.reach, saves: i.saved, shares: i.shares });
      } catch (e) { warn(e.message); }
    }
    return out;
  },
  // The last two full days (UTC); Meta can be up to 48 hours late, so both are asked for again each time.
  async daily({ cfg }) {
    META.needPage(cfg);
    const days = {}, today = Math.floor(now() / DAY) * DAY;
    for (const start of [today - 2 * DAY, today - DAY]) {
      const i = insight(await META.getJson(cfg, `/${cfg.ig_id}/insights`, { metric: 'views,reach,total_interactions', period: 'day', metric_type: 'total_value', since: start / 1000, until: (start + DAY) / 1000 }, 'Instagram account figures'));
      days[dayOf(start)] = { views: i.views, reach: i.reach, engagements: i.total_interactions };
    }
    return days;
  },
  async followers({ cfg }) { META.needPage(cfg); return (await META.getJson(cfg, `/${cfg.ig_id}`, { fields: 'followers_count' }, 'Instagram followers')).followers_count; },
};

const x = {
  off: true, every: 24 * HOUR, days: 14,
  note: 'X charges for reading through its API, so this is off until you switch it on. Once a day, posts from the last 14 days.',
  async post({ account, cfg, id }) {
    const c = await X.fresh(account, cfg);
    const r = await call(`${X.API()}/2/tweets/${encodeURIComponent(id)}?tweet.fields=public_metrics`, bearer(c.access_token), 'X figures');
    const m = r.data?.public_metrics;
    if (!m) throw new Error(r.errors?.[0]?.detail || 'X returned no figures for this post.');
    return { impressions: num(m.impression_count), likes: num(m.like_count), comments: num(m.reply_count), shares: num((m.retweet_count || 0) + (m.quote_count || 0)), saves: num(m.bookmark_count) };
  },
  async followers({ account, cfg }) {
    const c = await X.fresh(account, cfg);
    return (await call(`${X.API()}/2/users/me?user.fields=public_metrics`, bearer(c.access_token), 'X followers')).data?.public_metrics?.followers_count;
  },
};

const mastodon = {
  note: 'Favourites, replies and boosts.',
  async post({ cfg, id }) {
    const s = await call(`${https(cfg.instance)}/api/v1/statuses/${encodeURIComponent(id)}`, bearer(cfg.token), 'Mastodon figures');
    return { likes: num(s.favourites_count), comments: num(s.replies_count), shares: num(s.reblogs_count) };
  },
  async followers({ cfg }) { return (await call(`${https(cfg.instance)}/api/v1/accounts/verify_credentials`, bearer(cfg.token), 'Mastodon followers')).followers_count; },
};

const bluesky = {
  note: 'Likes, replies, reposts and quotes.',
  async post({ cfg, id }) {
    const s = await ADAPTERS.bluesky.session(cfg);
    const p = (await call(`${s.svc}/xrpc/app.bsky.feed.getPosts?uris=${encodeURIComponent(id)}`, bearer(s.jwt), 'Bluesky figures')).posts?.[0];
    if (!p) throw new Error('Bluesky no longer has this post.');
    return { likes: num(p.likeCount), comments: num(p.replyCount), shares: num((p.repostCount || 0) + (p.quoteCount || 0)) };
  },
  async followers({ cfg }) {
    const s = await ADAPTERS.bluesky.session(cfg);
    return (await call(`${s.svc}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(s.did)}`, bearer(s.jwt), 'Bluesky followers')).followersCount;
  },
};

const telegram = {
  note: 'Member count only. Telegram does not give bots figures for posts.',
  async followers({ cfg }) {
    const api = (process.env.POSTACROSS_ALLOW_PRIVATE === '1' && process.env.POSTACROSS_TELEGRAM_API) || 'https://api.telegram.org';
    return (await call(`${api}/bot${cfg.bot_token}/getChatMemberCount?chat_id=${encodeURIComponent(cfg.chat_id)}`, {}, 'Telegram members')).result;
  },
};

const linkedinPage = {
  scopes: ['r_organization_social'], detail: 'likes and comments (required for LinkedIn)', needsDetail: true,
  note: 'Likes and comments on Page posts, and followers where your app is allowed to read them.',
  // Its own switch: LinkedIn only gives Page totals with its wider "manage organisation" permission.
  page: { label: 'whole-Page impressions, reach and engagements', scopes: ['rw_organization_admin'] },
  // The last seven full days (UTC). Organic posts only; sponsored activity is not included by LinkedIn.
  async daily({ cfg }) {
    LI.needConnected(cfg);
    const end = Math.floor(now() / DAY) * DAY;
    const r = await call(`${LI.API()}/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${encodeURIComponent(cfg.author_urn)}&timeIntervals=(timeRange:(start:${end - 7 * DAY},end:${end}),timeGranularityType:DAY)`, { headers: LI.headers(cfg) }, 'LinkedIn Page figures');
    const days = {};
    for (const e of r.elements || []) {
      const s = e.totalShareStatistics, start = e.timeRange?.start;
      if (!s || !start) continue;
      const parts = [s.likeCount, s.commentCount, s.shareCount, s.clickCount].map(num).filter((n) => n !== undefined);
      days[dayOf(start)] = { views: num(s.impressionCount), reach: num(s.uniqueImpressionsCount ?? s.uniqueImpressionsCounts), engagements: parts.length ? Math.max(0, parts.reduce((a, b) => a + b, 0)) : undefined };
    }
    return days;
  },
  async post({ cfg, id }) {
    LI.needConnected(cfg);
    const r = await call(`${LI.API()}/rest/socialActions/${encodeURIComponent(id)}`, { headers: LI.headers(cfg) }, 'LinkedIn figures');
    return { likes: num(r.likesSummary?.totalLikes), comments: num(r.commentsSummary?.aggregatedTotalComments) };
  },
  async followers({ cfg }) {
    LI.needConnected(cfg);
    return (await call(`${LI.API()}/rest/networkSizes/${encodeURIComponent(cfg.author_urn)}?edgeType=COMPANY_FOLLOWED_BY_MEMBER`, { headers: LI.headers(cfg) }, 'LinkedIn followers')).firstDegreeSize;
  },
};

export const FETCHERS = { facebook_page: facebook, instagram, x, mastodon, bluesky, telegram, linkedin_page: linkedinPage };

const WHY = {
  linkedin: 'LinkedIn does not let apps read figures for personal profiles. Enter or import them.',
  sandbox: 'Test account. Nothing to fetch.',
};
const isOn = (a) => !!FETCHERS[a.adapter] && (a.stats_on == null ? !FETCHERS[a.adapter].off : !!a.stats_on);
export const extraScopes = (a) => (isOn(a) ? [...(a.stats_detail ? FETCHERS[a.adapter].scopes || [] : []), ...(a.stats_page ? FETCHERS[a.adapter].page?.scopes || [] : [])] : []);

export function statList(ws) {
  return all('SELECT * FROM accounts WHERE ws=? ORDER BY id', ws).map((a) => {
    const f = FETCHERS[a.adapter];
    return { id: a.id, name: a.name, network: a.network, adapter: a.adapter, supported: !!f, on: isOn(a), detail: !!a.stats_detail, detailLabel: f?.detail || '', scopes: f?.scopes || [], page: !!a.stats_page, pageLabel: f?.page?.label || '', pageScopes: f?.page?.scopes || [],
      note: f?.note || WHY[a.adapter] || 'PostAcross cannot fetch figures for this connection. Enter or import them, or send them in from Zapier, Make or n8n.',
      checked_at: a.stats_at, error: a.stats_error || '' };
  });
}

export function setStats(ws, id, { on, detail, page }) {
  const a = get('SELECT * FROM accounts WHERE id=? AND ws=?', id, ws);
  if (!a) throw bad('Unknown account.');
  if (!FETCHERS[a.adapter]) throw bad('Figures cannot be fetched for this connection.');
  if (on !== undefined) run("UPDATE accounts SET stats_on=?,stats_at=NULL,stats_error='' WHERE id=?", on === true ? 1 : 0, a.id);
  if (page !== undefined) run("UPDATE accounts SET stats_page=?,stats_at=NULL,stats_error='' WHERE id=?", page === true && FETCHERS[a.adapter].page ? 1 : 0, a.id);
  if (detail !== undefined) run("UPDATE accounts SET stats_detail=?,stats_at=NULL,stats_error='' WHERE id=?", detail === true ? 1 : 0, a.id);
}

// Stores a new snapshot only when something changed. Figures the network did not give are carried forward.
function save(ws, targetId, got) {
  const prev = get('SELECT * FROM post_metrics WHERE target_id=? ORDER BY captured_at DESC, id DESC LIMIT 1', targetId);
  const fetched = FIELDS.filter((k) => got[k] !== undefined);
  if (!fetched.length) return false;
  const v = {};
  for (const k of [...FIELDS, 'clicks']) v[k] = got[k] ?? prev?.[k] ?? (['impressions', 'reach', 'video_views'].includes(k) ? null : 0);
  if (prev && [...FIELDS, 'clicks'].every((k) => v[k] === prev[k])) return false;
  const kept = prev && prev.source !== 'network' && [...FIELDS, 'clicks'].some((k) => got[k] === undefined && prev[k] > 0);
  run('INSERT INTO post_metrics(ws,target_id,captured_at,impressions,reach,likes,comments,shares,saves,clicks,video_views,source) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
    ws, targetId, now(), v.impressions, v.reach, v.likes, v.comments, v.shares, v.saves, v.clicks, v.video_views, kept ? 'network + entered' : 'network');
  return true;
}

const busy = new Set();
export async function fetchAccount(id, config) {
  if (busy.has(id)) return { updated: 0, busy: true };
  busy.add(id);
  try {
    const a = get('SELECT * FROM accounts WHERE id=?', id);
    if (!a || !a.active || !isOn(a)) return { updated: 0 };
    const f = FETCHERS[a.adapter];
    const warnings = new Set();
    const warn = (m) => warnings.add(String(m).slice(0, 200));
    let updated = 0, checked = 0;
    try {
      const cfg = config(a);
      const ctx = { account: a, cfg, detail: !!a.stats_detail, warn };
      if (f.needsDetail && !a.stats_detail) throw new Error('Tick the permission box below first.');
      if (f.post) {
        const targets = all(`SELECT t.id, t.external_id FROM post_targets t WHERE t.account_id=? AND t.status='published' AND t.external_id<>'' AND t.settings NOT LIKE '%"format":"story"%' AND t.published_at>?
          ORDER BY t.published_at DESC LIMIT 25`, a.id, now() - (f.days || 30) * DAY);
        let failed = 0;
        for (const t of targets) {
          try { if (save(a.ws, t.id, await f.post({ ...ctx, id: t.external_id }))) updated++; checked++; }
          // Three failures with nothing working means the connection or a limit is the problem: stop asking.
          catch (e) { warn(e.message); if (++failed >= 3 && !checked) break; }
        }
      }
      if (f.daily && (f.page ? a.stats_page : a.stats_detail)) {
        try {
          // A day or figure the network leaves out stays empty, or keeps what it said before. Never zero.
          for (const [day, v] of Object.entries(await f.daily(ctx))) {
            if ([v.views, v.reach, v.engagements].every((n) => n === undefined)) continue;
            run(`INSERT INTO account_insights(ws,account_id,day,views,reach,engagements) VALUES(?,?,?,?,?,?) ON CONFLICT(account_id,day) DO UPDATE SET
              views=COALESCE(excluded.views,views), reach=COALESCE(excluded.reach,reach), engagements=COALESCE(excluded.engagements,engagements)`, a.ws, a.id, day, v.views ?? null, v.reach ?? null, v.engagements ?? null);
          }
        } catch (e) { warn(e.message); }
      }
      try {
        const n = num(await f.followers(ctx));
        // A count you typed for today stays.
        if (n !== undefined) run(`INSERT INTO account_stats(ws,account_id,day,followers,source) VALUES(?,?,?,?,'network')
          ON CONFLICT(account_id,day) DO UPDATE SET followers=excluded.followers WHERE account_stats.source='network'`, a.ws, a.id, new Date(now()).toISOString().slice(0, 10), n);
      } catch (e) { warn(e.message); }
    } catch (e) { warn(e.message); }
    const error = [...warnings].slice(0, 2).join(' ').slice(0, 500);
    run('UPDATE accounts SET stats_at=?,stats_error=? WHERE id=?', now(), error, a.id);
    return { updated, checked, error };
  } finally { busy.delete(id); }
}

export const due = () => all('SELECT * FROM accounts WHERE active=1')
  .filter((a) => isOn(a) && (!a.stats_at || now() - a.stats_at >= (FETCHERS[a.adapter].every || 6 * HOUR))).map((a) => a.id);
