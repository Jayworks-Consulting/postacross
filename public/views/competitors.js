import { h, state, get, post, put, del, mount, empty, guard, toast, modal, menu, field, sel, lineChart, basis, fmtNum, fmtPct, netTile, netInfo, confirmBox, icon } from '../ui.js';
import working from './_compwork.js';

const COLOURS = ['#0ea5e9', '#f59e0b', '#8b5cf6', '#ef4444', '#14b8a6', '#ec4899', '#22c55e', '#64748b'];
const canEdit = () => ['owner', 'editor'].includes(state.member?.role);
const dayMs = (d) => Date.parse(d + 'T12:00:00');
const niceDay = (d) => new Date(dayMs(d)).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const age = (d) => Math.max(0, Math.round((Date.now() - dayMs(d)) / 864e5));
const growthText = (r) => (r.change == null ? '—' : (r.change > 0 ? '+' : '') + fmtPct(r.change, 1));
const METRICS = [
  { key: 'epf', label: 'Engagement', title: 'Engagement per follower', fmt: (v) => fmtPct(v, 2) },
  { key: 'followers', label: 'Followers', title: 'Followers', fmt: fmtNum },
  { key: 'change', label: 'Growth', title: 'Follower growth', fmt: (v) => (v > 0 ? '+' : '') + fmtPct(v, 1) },
  { key: 'week', label: 'Posting', title: 'Posts per week', fmt: (v) => String(v) },
];
let view = { tab: 'working', net: '', metric: 'epf', trend: 'growth' };

export default async function render(root) {
  const tabs = h('div', { class: 'seg', style: { marginBottom: '16px' } }, [['working', 'What is working'], ['numbers', 'Followers and totals']].map(([k, l]) => h('button', { 'aria-pressed': String(view.tab === k), onclick: () => { view.tab = k; render(root); } }, l)));
  if (view.tab === 'working') return working(root, tabs, () => render(root));
  const b = await get('/analytics/competitors');
  const redo = () => render(root);

  // ---------- add, edit, enter numbers ----------
  function editor(c) {
    const n = h('input', { type: 'text', value: c?.name || '', placeholder: 'e.g. Corner Roasters' });
    const net = sel(Object.entries(state.boot.networks).map(([k, v]) => [k, v.label]), c?.network || view.net || b.mine[0]?.network || 'instagram');
    const hd = h('input', { type: 'text', value: c?.handle || '', placeholder: 'e.g. cornerroasters (optional)' });
    modal(c ? 'Edit competitor' : 'Track a competitor', h('div', {}, field('Name', n), field('Network', net, 'Track the same business once per network you want to compare.'), field('Handle', hd),
      h('p', { class: 'hint' }, 'Public numbers only; nothing is scraped. Changing the network or handle removes anything read from the old account.')),
      { actions: [{ label: 'Cancel' }, { label: c ? 'Save' : 'Next: add their numbers', kind: 'primary', run: async () => {
        const body = { name: n.value, network: net.value, handle: hd.value };
        const r = await guard(() => (c ? put('/r/competitors/' + c.id, body) : post('/r/competitors', body)), c ? 'Saved' : undefined);
        if (!r) return false;
        await redo();
        if (!c) numbers({ ...r, stats: [] });
      } }] });
  }
  function numbers(c) {
    const last = c.stats[c.stats.length - 1];
    const num = (k, step) => h('input', { type: 'number', min: 0, step: step || '1', placeholder: last?.[k] != null ? `last: ${last[k]}` : '' });
    const d = h('input', { type: 'date', value: new Date().toLocaleDateString('en-CA') });
    const f = num('followers'), p = num('posts'), l = num('avg_likes', 'any'), cm = num('avg_comments', 'any'), sh = num('avg_shares', 'any');
    const csv = h('textarea', { rows: 4, class: 'mono', placeholder: 'day,followers,posts,avg_likes,avg_comments,avg_shares\n2026-01-31,15400,5,320,12,4', 'aria-label': 'CSV rows' });
    modal(`Numbers for ${c.name}`, h('div', {},
      h('div', { class: 'note', style: { marginBottom: '12px' } }, 'Open their profile. Note the followers, how many posts went up in the last 7 days, then average the likes, comments and shares on a few recent posts.'),
      field('Date you looked', d), h('div', { class: 'grid g2', style: { gap: '0 12px' } }, field('Followers (required)', f), field('Posts in the last 7 days', p), field('Average likes per post', l), field('Average comments per post', cm), field('Average shares per post', sh)),
      h('details', {}, h('summary', {}, 'Paste several dates at once (CSV)'), h('div', { style: { marginTop: '8px' } }, csv))),
      { wide: true, actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', run: async () => {
        if (!csv.value.trim() && f.value === '') { toast('Enter their follower count', true); f.focus(); return false; }
        const body = csv.value.trim() ? { csv: csv.value } : { day: d.value, followers: f.value, posts: p.value, avg_likes: l.value, avg_comments: cm.value, avg_shares: sh.value };
        const r = await guard(() => post(`/competitors/${c.id}/stats`, body)); if (!r) return false;
        if (r.errors.length) toast(`${r.updated} saved. Row ${r.errors[0].row}: ${r.errors[0].error}`, true); else toast('Saved');
        redo();
      } }] });
  }
  function history(c) {
    const close = modal(`${c.name}: saved numbers`, c.stats.length ? h('div', { class: 'scroll-x' }, h('table', { class: 'table' }, h('thead', {}, h('tr', {}, ['Date', 'Followers', 'Posts/week', 'Likes', 'Comments', 'Shares', 'Source', ''].map((t, i) => h('th', { class: i ? 'n' : '' }, t)))),
      h('tbody', {}, c.stats.slice().reverse().map((s) => h('tr', {}, h('td', { class: 'nowrap' }, niceDay(s.day)), ['followers', 'posts', 'avg_likes', 'avg_comments', 'avg_shares'].map((k) => h('td', { class: 'n' }, s[k] == null ? '—' : fmtNum(s[k]))), h('td', { class: 'n' }, s.source === 'api' ? 'network' : s.source),
        h('td', { class: 'n' }, canEdit() ? h('button', { class: 'btn ghost sm icon', 'aria-label': `Delete numbers for ${niceDay(s.day)}`, onclick: async () => { close(); if (await confirmBox(`Delete the numbers for ${niceDay(s.day)}?`, 'Delete') && await guard(() => del(`/competitors/${c.id}/stats/${s.day}`), 'Deleted')) redo(); } }, icon('close', 14)) : null))))))
      : empty('No numbers yet', null, null, 'chart'), { wide: true });
  }
  const remove = async (c) => { if (await confirmBox(`Stop tracking ${c.name}? The numbers you entered are deleted too.`, 'Remove') && await guard(() => del('/r/competitors/' + c.id), 'Removed')) redo(); };

  // ---------- rows: you and them, one shape ----------
  const you = b.mine.map((m, i) => ({ key: 'm' + m.id, name: m.name, network: m.network, followers: m.followers, week: m.posts30 ? Math.round((m.posts30 * 7 / 30) * 10) / 10 : 0, epf: m.engagementPerFollower, change: m.followerChangePct, stats: m.stats, you: true, color: ['var(--accent)', 'var(--ink)', 'var(--ink-3)'][i % 3] }));
  const them = b.competitors.map((c, i) => ({ key: 'c' + c.id, name: c.name, network: c.network, followers: c.latest?.followers ?? null, week: c.postsPerWeek, epf: c.engagementPerFollower, change: c.followerChangePct, stats: c.stats, color: COLOURS[i % COLOURS.length], c }));

  const head = h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', 'Competitors'), h('p', 'See who is growing, who posts most and who gets the most engagement for their size.')),
    canEdit() ? h('button', { class: 'btn primary', onclick: () => editor() }, icon('plus'), 'Track competitor') : null);
  if (!them.length) return mount(root, tabs, head, h('div', { class: 'card' }, empty('Compare yourself with the neighbours', 'Add the accounts you compete with, then note their public numbers every couple of weeks. A few minutes each time is enough.', canEdit() ? h('button', { class: 'btn primary', onclick: () => editor() }, icon('plus'), 'Track a competitor') : null, 'compare')));

  const nets = [...new Set(them.map((r) => r.network))];
  if (view.net && !nets.includes(view.net)) view.net = '';
  const rows = [...you, ...them].filter((r) => (view.net ? r.network === view.net : nets.includes(r.network)));
  const stale = them.filter((r) => (!view.net || r.network === view.net) && (!r.stats.length || age(r.stats[r.stats.length - 1].day) > 14));

  // Where you stand, network by network.
  const standing = (view.net ? [view.net] : nets).map((net) => {
    const all = rows.filter((r) => r.network === net), mine = all.find((r) => r.you);
    const rank = (k) => {
      if (mine?.[k] == null) return null;
      const known = all.filter((r) => r[k] != null);
      return known.length < 2 ? null : { at: 1 + known.filter((r) => r[k] > mine[k]).length, of: known.length };
    };
    const line = (k, label) => { const r = rank(k); return h('div', { class: 'row between', style: { flexWrap: 'nowrap', padding: '3px 0' } }, h('span', { class: 'small muted' }, label), r ? h('span', { class: 'badge ' + (r.at === 1 ? 'good' : '') }, `${r.at} of ${r.of}`) : h('span', { class: 'small muted' }, 'not enough data')); };
    return h('section', { class: 'card' }, h('div', { class: 'row', style: { gap: '8px', marginBottom: '6px' } }, netTile(net, 24), h('h3', { style: { margin: 0 } }, netInfo(net)?.label || net)),
      mine ? [line('epf', 'Engagement'), line('followers', 'Followers'), line('change', 'Growth'), line('week', 'Posting')] : h('p', { class: 'small muted' }, 'You have no account on this network to compare.'));
  });

  const ranked = h('section', { class: 'card' });
  function drawRanked() {
    const m = METRICS.find((x) => x.key === view.metric);
    const known = rows.filter((r) => r[m.key] != null).sort((a, z) => z[m.key] - a[m.key]);
    const missing = rows.filter((r) => r[m.key] == null);
    const max = Math.max(...known.map((r) => Math.abs(r[m.key])), 0) || 1;
    mount(ranked, h('div', { class: 'row between' }, h('h2', { style: { margin: 0 } }, m.title), h('div', { class: 'seg' }, METRICS.map((x) => h('button', { 'aria-pressed': String(x.key === view.metric), onclick: () => { view.metric = x.key; drawRanked(); ranked.querySelector('[aria-pressed="true"]')?.focus(); } }, x.label)))),
      h('div', { style: { marginTop: '12px' } }, known.map((r) => h('div', { class: 'rank-row' + (r.you ? ' you' : '') }, netTile(r.network, 22),
        h('div', { class: 'grow' }, h('div', { class: 'row between', style: { flexWrap: 'nowrap', gap: '8px' } }, h('span', { class: 'truncate' }, r.name, r.you ? h('span', { class: 'badge info', style: { marginLeft: '6px' } }, 'You') : null), h('b', { class: 'nowrap' }, m.fmt(r[m.key]))),
          h('div', { class: 'bar' }, h('i', { style: { width: (Math.abs(r[m.key]) / max) * 100 + '%', background: r[m.key] < 0 ? 'var(--bad)' : r.you ? 'var(--accent)' : 'var(--line-2)' } })))))),
      missing.length ? h('div', { class: 'small muted', style: { marginTop: '8px' } }, `No figure for ${missing.map((r) => r.name).join(', ')}.`) : null,
      basis(b.basis));
  }
  drawRanked();

  const trend = h('section', { class: 'card' });
  function drawTrend() {
    const growth = view.trend === 'growth';
    const series = rows.filter((r) => r.stats.length > 1).map((r) => ({ name: r.name, color: r.color, points: r.stats.filter((s) => s.followers != null).map((s, _, all) => ({ x: s.day, y: growth ? (all[0].followers ? s.followers / all[0].followers - 1 : 0) : s.followers })) }));
    mount(trend, h('div', { class: 'row between' }, h('h2', { style: { margin: 0 } }, 'Followers over time'), h('div', { class: 'seg' }, [['growth', '% change'], ['count', 'Count']].map(([k, l]) => h('button', { 'aria-pressed': String(view.trend === k), onclick: () => { view.trend = k; drawTrend(); trend.querySelector('[aria-pressed="true"]')?.focus(); } }, l)))),
      series.length ? [h('div', { style: { marginTop: '10px' } }, lineChart(series, { title: 'Followers over time', height: 200, fmt: growth ? (v) => fmtPct(v, 1) : fmtNum })),
        h('div', { class: 'legend', style: { marginTop: '8px' } }, series.map((s) => h('span', {}, h('i', { class: 'dot', style: { background: s.color } }), ' ' + s.name))),
        basis(growth ? 'Change since each account’s first saved date, so large and small accounts can be compared.' : 'Follower counts as entered.')]
        : h('p', { class: 'muted small', style: { marginTop: '10px' } }, 'A line appears once an account has numbers from two different dates.'));
  }
  drawTrend();

  const tracked = them.filter((r) => !view.net || r.network === view.net).map((r) => {
    const last = r.stats[r.stats.length - 1], days = last ? age(last.day) : null;
    return h('article', { class: 'card comp', style: `--c:${r.color}` },
      h('div', { class: 'row', style: { flexWrap: 'nowrap', gap: '10px' } }, netTile(r.network, 30), h('div', { class: 'grow' }, h('h3', { class: 'truncate', style: { margin: 0 } }, r.name), h('div', { class: 'small muted truncate' }, r.c.handle ? '@' + r.c.handle.replace(/^@/, '') : netInfo(r.network)?.label)),
        canEdit() ? h('button', { class: 'btn ghost sm icon', 'aria-label': `Actions for ${r.name}`, 'aria-haspopup': 'menu', onclick: (e) => menu(e.currentTarget, [{ label: 'Edit', icon: 'compose', run: () => editor(r.c) }, { label: 'Saved numbers', icon: 'chart', run: () => history(r.c) }, { label: 'Remove', icon: 'close', danger: true, run: () => remove(r.c) }]) }, icon('more')) : null),
      h('dl', { class: 'facts three' }, [['Followers', r.followers == null ? '—' : fmtNum(r.followers)], ['Growth', growthText(r)], ['Posts/week', r.week ?? '—']].map(([l, v]) => h('div', {}, h('dt', l), h('dd', {}, v)))),
      h('div', { class: 'row between', style: { marginTop: 'auto', flexWrap: 'nowrap' } }, h('span', { class: 'small ' + (days == null || days > 14 ? 'bad-text' : 'muted') }, days == null ? 'No numbers yet' : days === 0 ? 'Updated today' : `Updated ${days} day${days === 1 ? '' : 's'} ago`),
        canEdit() ? h('button', { class: 'btn sm' + (days == null || days > 14 ? ' primary' : ''), onclick: () => numbers(r.c) }, 'Add numbers') : null));
  });

  mount(root, tabs, head,
    nets.length > 1 ? h('div', { class: 'row', style: { marginBottom: '14px', gap: '8px' } }, [['', 'All networks'], ...nets.map((n) => [n, netInfo(n)?.label || n])].map(([k, l]) => h('button', { class: 'chip', 'aria-pressed': String(view.net === k), onclick: () => { view.net = k; redo(); } }, l))) : null,
    stale.length && canEdit() ? h('div', { class: 'note warn', style: { marginBottom: '14px' } }, `${stale.length === 1 ? stale[0].name + ' has' : stale.length + ' competitors have'} no numbers from the last two weeks, so the comparison may be out of date.`) : null,
    h('div', { class: 'acct-grid', style: { marginBottom: '16px' } }, standing),
    h('div', { class: 'grid g2', style: { marginBottom: '16px', alignItems: 'start' } }, ranked, trend),
    h('h2', { class: 'sec-h' }, 'Tracked', h('span', { class: 'badge' }, tracked.length)), h('div', { class: 'acct-grid' }, tracked));
}
