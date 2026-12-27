import { h, state, get, post, put, mount, empty, sel, guard, toast, modal, field, skeleton, lineChart, basis, sourceBadge, fmtNum, fmtPct, fmtDate, netChip, netTile, netInfo, ago, DOW, hourLabel, dur, icon, zparts, zToEpoch, pickFile } from '../ui.js';
import { openPost } from './_post.js';

const canWrite = () => ['owner', 'editor'].includes(state.member?.role);

const RANGES = [[7, '7 days'], [30, '30 days'], [90, '90 days'], [365, '12 months']];
const TABS = [['overview', 'Overview'], ['posts', 'Posts'], ['best', 'Best time'], ['content', 'Hashtags & formats'], ['audience', 'Audience'], ['sources', 'Automatic figures']];
const FORMAT = { text: 'Text only', link: 'Link', image: 'Image', video: 'Video' };
const DAY = 864e5;

export default async function render(root, ctx) {
  const asked = ctx.query.tab === 'hashtags' ? 'content' : ctx.query.tab;
  const S = { tab: TABS.some(([k]) => k === asked) ? asked : 'overview', days: 30, account: '', metric: 'engagement', sort: 'published_at', desc: true, missing: false };
  const tabHost = h('div'), host = h('div'), rangeHost = h('div', { class: 'seg', role: 'group', 'aria-label': 'Date range' });
  let seq = 0;
  const go = (tab) => { S.tab = tab; history.replaceState(null, '', '#/analytics?tab=' + tab); draw(); };

  async function draw() {
    const n = ++seq;
    mount(rangeHost, RANGES.map(([v, l]) => h('button', { 'aria-pressed': String(S.days === v), onclick: () => { S.days = v; draw(); } }, l)));
    mount(tabHost, h('div', { class: 'tabs', role: 'tablist' }, TABS.map(([k, l]) => h('button', { role: 'tab', 'aria-selected': String(S.tab === k), onclick: () => go(k) }, l))));
    const q = { from: Date.now() - S.days * DAY, to: Date.now() + 1, accounts: S.account || undefined };
    const wait = setTimeout(() => { if (n === seq) mount(host, skeleton()); }, 160);
    let body;
    try { body = await { overview, posts, best, content, audience, sources }[S.tab](q, S, draw, go); }
    catch (e) { body = empty('Could not load these figures', e.message, h('button', { class: 'btn', onclick: draw }, 'Try again'), 'alert'); }
    clearTimeout(wait);
    if (n === seq) mount(host, body);
  }
  mount(root,
    h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', 'Analytics'), h('p', 'What your posts achieved, from results fetched from your networks or added by you.')),
      h('a', { class: 'btn', href: '#/reports' }, icon('report'), 'Make a report')),
    h('div', { class: 'row', style: { marginBottom: '8px', gap: '10px' } }, rangeHost, h('span', { class: 'right' }),
      h('div', { style: { width: '200px' } }, sel([['', 'All accounts'], ...state.accounts.map((a) => [a.id, a.name])], '', (v) => { S.account = v; draw(); }, { 'aria-label': 'Account' }))),
    tabHost, host);
  await draw();
}

// ---------- shared pieces ----------
// Change against the period before. Shown only when both periods have something to compare.
function delta(now, before, { points = false, days } = {}) {
  if (now == null || before == null || (!points && !before)) return h('div', { class: 'delta none' }, 'No earlier figures to compare');
  const d = points ? (now - before) * 100 : ((now - before) / before) * 100;
  const flat = Math.abs(d) < (points ? 0.05 : 0.5);
  return h('div', { class: 'delta ' + (flat ? '' : d > 0 ? 'up' : 'down') }, flat ? 'No change' : `${d > 0 ? 'Up' : 'Down'} ${Math.abs(d).toFixed(1)}${points ? ' points' : '%'}`, h('span', {}, ` vs previous ${days === 365 ? '12 months' : days + ' days'}`));
}
const stat = (label, value, change, note) => h('div', { class: 'card kpi' }, h('span', label), h('b', value), change, note ? h('div', { class: 'small muted' }, note) : null);
const barRow = (label, share, value, sub) => h('div', { class: 'bar-row' }, h('div', { class: 'row between', style: { flexWrap: 'nowrap' } }, h('span', { class: 'row', style: { gap: '8px', flexWrap: 'nowrap', minWidth: 0 } }, label), h('b', { class: 'nowrap' }, value)),
  h('div', { class: 'bar' }, h('i', { style: { width: Math.max(2, Math.min(100, share * 100)) + '%' } })), sub ? h('div', { class: 'small muted' }, sub) : null);

// Columns over time. Long ranges are grouped into weeks or months so each column stays readable.
function timeChart(byDay, days, metric) {
  const found = Object.fromEntries(byDay.map((d) => [d.day, d]));
  const size = days <= 31 ? 1 : days <= 92 ? 7 : 30.5;
  const count = Math.ceil(days / size), start = Date.now() - days * DAY;
  const cols = [...Array(count)].map(() => ({ engagement: 0, impressions: 0, posts: 0 }));
  for (let i = 0; i <= days; i++) {
    const t = start + i * DAY, key = new Date(t).toISOString().slice(0, 10), c = cols[Math.min(count - 1, Math.floor(i / size))];
    c.from ||= t; c.to = t;
    const d = found[key];
    if (d) { c.engagement += d.engagement; c.impressions += d.impressions; c.posts += d.posts; }
  }
  const max = Math.max(1, ...cols.map((c) => c[metric]));
  const day = (t) => new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(t);
  const readout = h('div', { class: 'readout small muted', 'aria-live': 'polite' }, 'Hover or focus a column for its figures.');
  const show = (c) => mount(readout, h('b', size === 1 ? day(c.from) : `${day(c.from)} – ${day(c.to)}`), `  ${fmtNum(c.engagement)} engagements · ${fmtNum(c.impressions)} impressions or reach · ${c.posts} post${c.posts === 1 ? '' : 's'}`);
  const every = Math.ceil(cols.length / 7);
  return h('div', {}, readout,
    h('div', { class: 'cols' }, h('span', { class: 'ymax small muted' }, fmtNum(max)),
      cols.map((c) => h('button', { class: 'col-b', 'aria-label': `${day(c.from)}: ${c[metric]} ${metric}`, onmouseenter: () => show(c), onfocus: () => show(c), onclick: () => show(c) }, h('i', { style: { height: (c[metric] / max) * 100 + '%' } })))),
    h('div', { class: 'cols-x small muted' }, cols.map((c, i) => h('span', {}, i % every === 0 ? day(c.from) : ''))));
}

const topPost = (t, redo) => h('button', { class: 'plain-row', onclick: () => openPost(t.post_id, redo) }, netTile(t.network, 34),
  h('div', { class: 'grow' }, h('div', { class: 'truncate', style: { fontWeight: 500 } }, t.body || '(media post)'), h('div', { class: 'small muted' }, `${t.account_name} · ${fmtDate(t.published_at)} · ${fmtNum(t.eng)} engagements`)), h('b', fmtPct(t.rate)));

// ---------- tabs ----------
async function overview(q, S, redo, go) {
  const span = q.to - q.from;
  const [o, prev, bt] = await Promise.all([get('/analytics/overview', q), get('/analytics/overview', { from: q.from - span, to: q.from, accounts: q.accounts }), get('/analytics/besttimes', { account_id: S.account || undefined })]);
  if (!o.posts) return empty('No published posts in this period', 'Choose a longer range, or publish a post and come back.', h('a', { class: 'btn primary', href: '#/compose' }, 'Write a post'), 'chart');
  const missing = o.posts - o.postsWithMetrics, has = o.postsWithMetrics > 0, hadPrev = prev.postsWithMetrics > 0;
  const reach = o.total.impressions || o.total.reach;
  const chartHost = h('div'), seg = h('div', { class: 'seg' });
  const drawChart = () => {
    mount(seg, [['engagement', 'Engagements'], ['impressions', 'Impressions'], ['posts', 'Posts']].map(([k, l]) => h('button', { 'aria-pressed': String(S.metric === k), onclick: () => { S.metric = k; drawChart(); } }, l)));
    mount(chartHost, timeChart(o.byDay, S.days, S.metric));
  };
  drawChart();

  // Plain observations, only where there is enough to say something.
  const insights = [];
  const nets = o.byNetwork.filter((n) => n.withMetrics >= 3 && n.rate != null).sort((a, b) => b.rate - a.rate);
  if (nets.length > 1) insights.push(['chart', `${netInfo(nets[0].network).label} had the highest engagement rate among networks with 3 or more posts (${fmtPct(nets[0].rate)}, from ${nets[0].withMetrics} posts).`]);
  const formats = o.byType.filter((t) => t.posts >= 3 && t.avgRate != null).sort((a, b) => b.avgRate - a.avgRate);
  if (formats.length > 1) insights.push(['file', `${FORMAT[formats[0].type]} posts averaged ${fmtPct(formats[0].avgRate)}, against ${fmtPct(formats[formats.length - 1].avgRate)} for ${FORMAT[formats[formats.length - 1].type].toLowerCase()} posts.`]);
  if (bt.best.length >= 3) insights.push(['clock', `Your posts did best on ${DOW[bt.best[0].dow]} around ${hourLabel(bt.best[0].hour)} (last 6 months).`]);
  const maxRate = Math.max(0.0001, ...o.byNetwork.map((n) => n.rate || 0));

  return h('div', { class: 'col gap-lg' },
    missing ? h('div', { class: 'note warn row' }, h('span', { class: 'grow' }, `${missing} of ${o.posts} posts have no results yet, so the totals leave them out.`), h('button', { class: 'btn sm', onclick: () => { S.missing = true; go('posts'); } }, 'Add results')) : null,
    o.sources.includes('sample') ? h('div', { class: 'small muted row' }, sourceBadge('sample'), 'These figures include generated demo numbers.') : null,
    h('div', { class: 'grid g4' },
      stat('Posts published', fmtNum(o.posts), delta(o.posts, prev.posts, { days: S.days })),
      stat(o.total.impressions ? 'Impressions' : 'Reach', has ? fmtNum(reach) : '–', delta(has ? reach : null, hadPrev ? prev.total.impressions || prev.total.reach : null, { days: S.days })),
      stat('Engagements', has ? fmtNum(o.engagement) : '–', delta(has ? o.engagement : null, hadPrev ? prev.engagement : null, { days: S.days }), 'likes, comments, shares, saves'),
      stat('Engagement rate', fmtPct(o.engagementRate), delta(o.engagementRate, prev.engagementRate, { days: S.days, points: true }), 'calculated')),
    h('div', { class: 'card' }, h('div', { class: 'row between', style: { marginBottom: '8px' } }, h('h2', { style: { margin: 0 } }, 'Over time'), seg), chartHost),
    insights.length ? h('div', { class: 'card' }, h('h2', 'What stands out'), h('div', { class: 'list' }, insights.map(([i, t]) => h('div', { class: 'action-row' }, h('div', { class: 'ico' }, icon(i)), h('div', { class: 'txt' }, t)))), basis('Observations about what already happened, from your own figures. They are not predictions, and with few posts they can be chance.')) : null,
    h('div', { class: 'grid g2' },
      h('div', { class: 'card' }, h('h2', 'Networks'), o.byNetwork.map((n) => barRow([netTile(n.network, 22), netInfo(n.network).label], (n.rate || 0) / maxRate, fmtPct(n.rate), `${n.posts} posts · ${fmtNum(n.engagement)} engagements`)), basis('Ranked by calculated engagement rate.')),
      h('div', { class: 'card' }, h('div', { class: 'row between' }, h('h2', 'Best posts'), h('button', { class: 'btn ghost sm', onclick: () => go('posts') }, 'All posts')), o.top.length ? h('div', { class: 'list' }, o.top.slice(0, 5).map((t) => topPost(t, redo))) : h('div', { class: 'muted' }, 'Appears once posts have results.'))),
    h('div', { class: 'grid g2' },
      h('div', { class: 'card' }, h('h2', 'Link clicks'), h('div', { class: 'big' }, fmtNum(o.links.total)), o.links.byNetwork.filter((n) => n.clicks).map((n) => h('div', { class: 'row between small', style: { padding: '3px 0' } }, netChip(n.network), h('b', n.clicks))), basis(o.links.basis)),
      h('div', { class: 'card' }, h('h2', 'Conversations'), h('div', { class: 'row', style: { gap: '32px' } }, h('div', {}, h('div', { class: 'big' }, fmtNum(o.inbox.total)), h('div', { class: 'small muted' }, 'messages')), h('div', {}, h('div', { class: 'big' }, dur(o.inbox.medianFirstReplyMs)), h('div', { class: 'small muted' }, 'typical first reply'))), basis(o.inbox.basis))),
    basis(o.basis));
}

async function posts(q, S, redo) {
  const all = await get('/analytics/posts', q);
  const host = h('div');
  const value = (r, k) => (k === 'impressions' ? r.impressions ?? r.reach : k === 'account_name' ? r.account_name : r[k]);
  const table = () => {
    const rows = all.filter((r) => !S.missing || !r.hasMetrics).sort((a, b) => {
      const x = value(a, S.sort), y = value(b, S.sort);
      if (x == null) return 1; if (y == null) return -1;
      return (x > y ? 1 : x < y ? -1 : 0) * (S.desc ? -1 : 1);
    });
    const head = (k, label, num) => h('th', { class: num ? 'n' : '', 'aria-sort': S.sort === k ? (S.desc ? 'descending' : 'ascending') : 'none' }, h('button', { class: 'th-b', onclick: () => { S.desc = S.sort === k ? !S.desc : true; S.sort = k; table(); } }, label, S.sort === k ? (S.desc ? ' ↓' : ' ↑') : ''));
    mount(host, rows.length ? h('div', { class: 'scroll-x' }, h('table', { class: 'table posts-t' }, h('thead', h('tr', head('body', 'Post'), head('published_at', 'Published'), head('impressions', 'Impressions', true), head('eng', 'Engagements', true), head('rate', 'Rate', true), h('th', 'Results'))),
      h('tbody', rows.map((r) => h('tr', { class: 'click', tabindex: '0', onclick: () => openPost(r.post_id, redo), onkeydown: (e) => { if (e.key === 'Enter') openPost(r.post_id, redo); } },
        h('td', {}, h('div', { class: 'row', style: { flexWrap: 'nowrap', gap: '10px' } }, netTile(r.network, 30), h('div', { style: { minWidth: 0 } }, h('div', { class: 'truncate', style: { maxWidth: '340px', fontWeight: 500 } }, r.body || '(media post)'), h('div', { class: 'small muted' }, `${r.account_name} · post #${r.post_id}`)))),
        h('td', { class: 'nowrap' }, fmtDate(r.published_at)), h('td', { class: 'n' }, r.hasMetrics ? fmtNum(r.impressions ?? r.reach) : '—'), h('td', { class: 'n' }, r.hasMetrics ? fmtNum(r.eng) : '—'), h('td', { class: 'n' }, r.rate != null ? fmtPct(r.rate) : '—'),
        h('td', {}, r.source ? sourceBadge(r.source) : h('span', { class: 'badge warn' }, 'Add results')))))))
      : empty(S.missing && all.length ? 'Every post has results' : 'No published posts in this period', null, null, S.missing && all.length ? 'approve' : 'chart'));
  };
  const importCsv = () => {
    const t = h('textarea', { rows: 8, placeholder: 'post_id,account,impressions,reach,likes,comments,shares,saves,clicks\n12,Instagram,4200,3100,210,18,9,30,44', style: { fontFamily: 'ui-monospace, monospace', fontSize: '12px' } });
    modal('Import results (CSV)', h('div', {}, h('p', { class: 'muted' }, 'Posts are matched by post_id (shown under each post), by url, or by the start of the text. Add an account column when a post went to several accounts.'), t,
      h('div', { class: 'row', style: { marginTop: '8px' } }, pickFile({ accept: '.csv', onchange: async (e) => { if (e.target.files[0]) t.value = await e.target.files[0].text(); } }, 'btn sm'))), {
      wide: true, actions: [{ label: 'Cancel' }, { label: 'Import', kind: 'primary', run: async () => { const r = await guard(() => post('/metrics/import', { csv: t.value })); if (!r) return false; toast(`${r.updated} updated${r.errors.length ? `, ${r.errors.length} skipped (${r.errors[0].error})` : ''}`); redo(); } }] });
  };
  table();
  return h('div', { class: 'card' }, h('div', { class: 'row between', style: { marginBottom: '8px' } },
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: S.missing, onchange: (e) => { S.missing = e.target.checked; table(); } }), `Only posts without results (${all.filter((r) => !r.hasMetrics).length})`),
    h('div', { class: 'row' }, canWrite() && h('button', { class: 'btn sm', onclick: importCsv }, icon('upload'), 'Import results'), h('a', { class: 'btn sm', href: `/api/report.csv?from=${q.from}&to=${q.to}${q.accounts ? '&accounts=' + q.accounts : ''}` }, 'Export CSV'))),
    host, basis('Open a post to enter or update its results. Rate = engagements divided by impressions (or reach if impressions are blank).'));
}

async function best(q, S) {
  const b = await get('/analytics/besttimes', { account_id: S.account || undefined });
  const max = Math.max(0.0001, ...b.grid.map((c) => c.avgRate));
  const nextAt = (dow, hour) => { const t = zparts(Date.now()); for (let d = 0; d < 8; d++) { const x = zparts(zToEpoch(t.y, t.mo, t.d + d, 12, 0)); if (x.dow === dow) { const at = zToEpoch(x.y, x.mo, x.d, hour, 0); if (at > Date.now() + 600000) return at; } } return null; };
  const use = (dow, hour) => { sessionStorage.setItem('pf_prefill', JSON.stringify({ when: nextAt(dow, hour) })); location.hash = '#/compose'; };
  const mine = b.best.length >= 3, list = mine ? b.best : b.starter || [];
  const readout = h('div', { class: 'readout small muted', 'aria-live': 'polite' }, 'Hover or focus a square for its figures.');
  const cell = (d, hr) => {
    const c = b.grid.find((x) => x.dow === d && x.hour === hr);
    if (!c) return h('div', { class: 'c' });
    const text = `${DOW[d]} ${hourLabel(hr)}: ${fmtPct(c.avgRate)} average over ${c.posts} post${c.posts > 1 ? 's' : ''}${c.enough ? '' : ' (too few to trust)'}`;
    return h('button', { class: 'c', 'aria-label': text, onmouseenter: () => { readout.textContent = text; }, onfocus: () => { readout.textContent = text; }, onclick: () => { readout.textContent = text; }, style: { background: `color-mix(in srgb, var(--accent) ${Math.round(18 + (c.avgRate / max) * 82)}%, var(--surface-2))`, opacity: c.enough ? 1 : 0.45 } });
  };
  return h('div', { class: 'col gap-lg' },
    mine ? null : h('div', { class: 'note warn' }, 'Not enough of your own results yet. The times below are a generic starting point, not measured for your audience.'),
    h('div', { class: 'grid g3' }, list.slice(0, 3).map((x, i) => h('div', { class: 'card kpi' }, h('span', mine ? ['Best time', 'Second', 'Third'][i] : 'Starter idea'), h('b', `${DOW[x.dow]} ${hourLabel(x.hour)}`), h('div', { class: 'small muted' }, mine ? `${fmtPct(x.avgRate)} average over ${x.posts} posts` : 'generic pattern'), h('button', { class: 'btn sm', style: { marginTop: '10px' }, onclick: () => use(x.dow, x.hour) }, icon('plus'), 'Write a post for then')))),
    h('div', { class: 'card' }, h('h2', 'Engagement by day and hour'), readout,
      h('div', { class: 'scroll-x' }, h('div', { class: 'heat', style: { minWidth: '600px' } }, h('div'), [...Array(24)].map((_, i) => h('div', { class: 'hh' }, i % 3 === 0 ? hourLabel(i) : '')), [1, 2, 3, 4, 5, 6, 0].flatMap((d) => [h('div', { class: 'l' }, DOW[d]), ...[...Array(24)].map((_, hr) => cell(d, hr))]))),
      h('div', { class: 'legend', style: { marginTop: '10px' } }, h('span', 'Darker = higher engagement rate'), h('span', 'Faded = fewer than 2 posts'), h('span', `Time zone: ${state.ws.tz}`)), basis(b.basis)));
}

async function content(q) {
  const [hs, o] = await Promise.all([get('/analytics/hashtags', q), get('/analytics/overview', q)]);
  const maxF = Math.max(0.0001, ...o.byType.map((t) => t.avgRate || 0)), maxH = Math.max(0.0001, ...hs.tags.map((t) => t.avgRate));
  return h('div', { class: 'grid g2', style: { alignItems: 'start' } },
    h('div', { class: 'card' }, h('h2', 'Formats'), o.byType.length ? [...o.byType].sort((a, b) => b.avgRate - a.avgRate).map((t) => barRow(FORMAT[t.type] || t.type, (t.avgRate || 0) / maxF, fmtPct(t.avgRate), `${t.posts} post${t.posts === 1 ? '' : 's'}`)) : h('div', { class: 'muted' }, 'Appears once posts have results.'), basis('Average calculated engagement rate per post.')),
    h('div', { class: 'card' }, h('h2', 'Hashtags'), hs.tags.length ? hs.tags.slice(0, 15).map((t) => barRow(['#' + t.tag, hs.overall && t.avgRate > hs.overall * 1.1 ? h('span', { class: 'badge good' }, 'above average') : hs.overall && t.avgRate < hs.overall * 0.9 ? h('span', { class: 'badge' }, 'below average') : null], t.avgRate / maxH, fmtPct(t.avgRate), `${t.posts} post${t.posts === 1 ? '' : 's'}`)) : h('div', { class: 'muted' }, 'No hashtags with results in this period.'), basis(hs.basis)));
}

async function audience(q, S, redo) {
  const { growth: g, pages } = await get('/analytics/overview', q);
  const add = () => {
    const acc = sel(state.accounts.map((a) => [a.id, a.name]), state.accounts[0]?.id), d = h('input', { type: 'date', value: new Date().toISOString().slice(0, 10) }), f = h('input', { type: 'number', min: 0 });
    modal('Record follower count', h('div', {}, field('Account', acc), field('Date', d), field('Followers', f, 'Type the count shown on the network. Record it weekly and the growth charts fill in.')), { actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', run: async () => { const r = await guard(() => post('/followers', { account_id: acc.value, day: d.value, followers: f.value })); if (!r) return false; if (r.errors?.length) { toast(r.errors[0].error, true); return false; } redo(); } }] });
  };
  const total = g.reduce((s, a) => s + (a.points.at(-1)?.followers || 0), 0), change = g.reduce((s, a) => s + (a.change || 0), 0);
  return h('div', { class: 'col gap-lg' },
    h('div', { class: 'row between' }, g.length ? h('div', { class: 'row', style: { gap: '32px' } }, h('div', {}, h('div', { class: 'big' }, fmtNum(total)), h('div', { class: 'small muted' }, 'followers across accounts')), h('div', {}, h('div', { class: 'big' }, (change >= 0 ? '+' : '') + fmtNum(change)), h('div', { class: 'small muted' }, 'change in the recorded history'))) : h('span'), h('button', { class: 'btn primary', onclick: add }, icon('plus'), 'Record followers')),
    g.length ? h('div', { class: 'grid g2' }, g.map((a) => h('div', { class: 'card' }, h('div', { class: 'row between' }, h('div', { class: 'row' }, netTile(a.network, 30), h('b', a.name)), sourceBadge(a.source)),
      h('div', { class: 'row', style: { margin: '10px 0' } }, h('div', { class: 'big' }, fmtNum(a.points.at(-1).followers)), a.change == null ? null : h('span', { class: 'badge ' + (a.change > 0 ? 'good' : a.change < 0 ? 'bad' : '') }, `${a.change >= 0 ? '+' : ''}${fmtNum(a.change)} (${fmtPct(a.changePct)})`)),
      lineChart([{ name: a.name, color: netInfo(a.network).color === '#111827' || netInfo(a.network).color === '#0f172a' ? 'var(--ink-2)' : netInfo(a.network).color, points: a.points.map((p) => ({ x: p.day, y: p.followers })) }], { title: `${a.name} followers` })))) : empty('No follower counts yet', 'Record each account’s follower count weekly to chart growth.', null, 'trend'),
    basis('Follower counts are fetched from the network, or typed or imported by you. Change is the difference between the first and last recorded count.'),
    pages.length ? h('h2', 'Whole Page and account figures') : null,
    pages.length ? h('div', { class: 'grid g2' }, pages.map(pageCard)) : null,
    pages.length ? basis('Measured by each network. Covers up to the last 28 days, counting only days PostAcross has fetched. Instagram reach is Meta’s own estimate. LinkedIn figures leave out sponsored activity, and its engagements are likes, comments, reposts and clicks added together.') : null);
}

function pageCard(a) {
  const stat = (v, label) => h('div', {}, h('div', { class: 'big' }, v == null ? '–' : fmtNum(v)), h('div', { class: 'small muted' }, label));
  return h('div', { class: 'card' }, h('div', { class: 'row between' }, h('div', { class: 'row' }, netTile(a.network, 30), h('b', a.name)), h('span', { class: 'small muted' }, `${a.days.length} day${a.days.length === 1 ? '' : 's'}`)),
    h('div', { class: 'row', style: { gap: '28px', margin: '10px 0' } }, stat(a.views, a.network === 'linkedin' ? 'impressions' : 'views'), stat(a.avgReach, 'average daily reach'), stat(a.engagements, 'engagements')),
    lineChart([{ name: a.network === 'linkedin' ? 'Impressions' : 'Views', color: netInfo(a.network).color, points: a.days.filter((d) => d.views != null).map((d) => ({ x: d.day, y: d.views })) }], { title: `${a.name} daily ${a.network === 'linkedin' ? 'impressions' : 'views'}` }));
}

// Which accounts have their figures fetched for them.
async function sources(q, S, redo) {
  const list = await get('/stats');
  const owner = state.member?.role === 'owner';
  if (!list.length) return empty('Add an account first', null, h('a', { class: 'btn primary', href: '#/accounts?add=1' }, 'Add account'), 'chart');
  const set = async (c, body, message) => { if (await guard(() => put(`/accounts/${c.id}/stats`, body), message)) redo(); };
  const card = (c) => h('article', { class: 'card channel' },
    h('div', { class: 'row', style: { flexWrap: 'nowrap', gap: '12px' } }, netTile(c.network, 36),
      h('div', { class: 'grow' }, h('b', { class: 'truncate', style: { display: 'block' } }, c.name), h('div', { class: 'small muted' }, netInfo(c.network).label || c.network)),
      c.supported ? h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: c.on, disabled: !owner, 'aria-label': `Fetch figures for ${c.name}`, onchange: (e) => set(c, { on: e.target.checked }, e.target.checked ? 'Switched on' : 'Switched off') })
        : h('span', { class: 'badge' }, 'By hand')),
    h('p', { class: 'small muted', style: { margin: '8px 0 0' } }, c.note),
    c.on && c.detailLabel ? h('label', { class: 'check', style: { marginTop: '8px' } }, h('input', { type: 'checkbox', checked: c.detail, disabled: !owner, onchange: (e) => set(c, { detail: e.target.checked }, 'Saved') }), `Also fetch ${c.detailLabel}`) : null,
    c.on && c.detail && c.scopes.length && (c.error || !c.checked_at) ? h('div', { class: 'note warn', style: { marginTop: '10px' } }, 'Add this permission to your developer app, then reconnect in ', h('a', { href: '#/accounts' }, 'Accounts'), ': ', h('code', {}, c.scopes.join(', '))) : null,
    c.on && c.pageLabel ? h('label', { class: 'check', style: { marginTop: '8px' } }, h('input', { type: 'checkbox', checked: c.page, disabled: !owner, onchange: (e) => set(c, { page: e.target.checked }, 'Saved') }), `Also fetch ${c.pageLabel}`) : null,
    c.on && c.page && c.pageScopes.length && (c.error || !c.checked_at) ? h('div', { class: 'note warn', style: { marginTop: '10px' } }, 'This needs a wider permission, which also lets an app manage the Page. If your developer app has it, reconnect in ', h('a', { href: '#/accounts' }, 'Accounts'), ': ', h('code', {}, c.pageScopes.join(', '))) : null,
    c.on ? h('div', { class: 'row between', style: { marginTop: '10px', gap: '8px' } }, h('span', { class: 'small ' + (c.error ? 'bad-text' : 'muted'), style: { minWidth: 0, overflowWrap: 'anywhere' } }, c.error || (c.checked_at ? 'Checked ' + ago(c.checked_at) : 'Waiting for the first check')),
      owner ? h('button', { class: 'btn sm', onclick: async (e) => { e.target.disabled = true; const r = await guard(() => post(`/accounts/${c.id}/stats`)); if (r) toast(r.error || `${r.updated} post${r.updated === 1 ? '' : 's'} updated`, !!r.error); redo(); } }, 'Refresh now') : null) : null);
  return h('div', {}, owner ? null : h('div', { class: 'note', style: { marginBottom: '14px' } }, 'Only the workspace owner can change these.'),
    h('div', { class: 'acct-grid' }, list.map(card)),
    basis('Checked every 6 hours while PostAcross is running (X once a day), for posts published through PostAcross in the last 30 days. Posts you published elsewhere are not included.'));
}
