import { h, state, get, post, put, del, mount, empty, guard, toast, modal, menu, field, confirmBox, fmtDate, fmtDateTime, fmtNum, fmtPct, fromInput, toInput, basis, copy, icon, netTile, statusBadge, zparts } from '../ui.js';
import { openPost } from './_post.js';

const COLOURS = ['#0ea5e9', '#8b5cf6', '#ec4899', '#ef4444', '#f59e0b', '#22c55e', '#14b8a6', '#64748b'];
const canEdit = () => ['owner', 'editor'].includes(state.member?.role);
const slug = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
const dayNo = (ms) => { const z = zparts(ms); return Math.round(Date.UTC(z.y, z.mo - 1, z.d) / 864e5); };

// Where a campaign is in time, from its dates.
function timing(c) {
  const now = dayNo(Date.now()), s = c.start_at ? dayNo(c.start_at) : null, e = c.end_at ? dayNo(c.end_at) : null;
  if (s == null && e == null) return { key: 'open', label: 'No dates', kind: '', share: null };
  if (s != null && now < s) return { key: 'soon', label: `Starts in ${s - now} day${s - now === 1 ? '' : 's'}`, kind: 'info', share: 0 };
  if (e != null && now > e) return { key: 'ended', label: 'Ended', kind: '', share: 1 };
  return { key: 'live', label: e != null ? (e === now ? 'Ends today' : `${e - now} day${e - now === 1 ? '' : 's'} left`) : 'Running', kind: 'good', share: s != null && e != null && e > s ? (now - s) / (e - s) : null };
}
const dates = (c) => (c.start_at || c.end_at ? `${fmtDate(c.start_at) || 'Now'} – ${fmtDate(c.end_at) || 'ongoing'}` : 'No dates set');

export default async function render(root, ctx) {
  const redo = () => render(root, ctx);
  const [camps, posts, summary] = await Promise.all([get('/r/campaigns'), get('/posts', { limit: 2000, order: 'desc' }), get('/campaigns/summary')]);
  const of = (id) => posts.filter((p) => p.campaign_id === id);
  if (ctx.params[0]) return detail(root, camps.find((c) => c.id === +ctx.params[0]), of(+ctx.params[0]), posts, summary, redo);
  const categories = await get('/r/categories');

  const card = (c) => {
    const list = of(c.id), t = timing(c), pub = list.filter((p) => ['published', 'partial'].includes(p.status)).length, waiting = list.filter((p) => ['scheduled', 'pending_approval', 'approved'].includes(p.status)).length;
    return h('a', { class: 'card camp', href: '#/campaigns/' + c.id, style: `--c:${c.color}` },
      h('div', { class: 'row between', style: { flexWrap: 'nowrap', gap: '10px' } }, h('h3', { class: 'truncate', style: { margin: 0 } }, c.name), h('span', { class: 'badge ' + t.kind }, t.label)),
      h('div', { class: 'small muted clamp', style: { minHeight: '20px' } }, c.goal || 'No goal written'),
      h('div', { class: 'time-bar', title: dates(c) }, h('i', { style: { width: (t.share ?? 0) * 100 + '%' } })),
      h('div', { class: 'small muted' }, dates(c)),
      h('dl', { class: 'facts three' }, [['Published', pub], ['Scheduled', waiting], ['Link clicks', summary[c.id] || 0]].map(([l, v]) => h('div', {}, h('dt', l), h('dd', {}, fmtNum(v))))));
  };
  const order = { live: 0, soon: 1, open: 2, ended: 3 };
  const running = camps.filter((c) => timing(c).key !== 'ended').sort((a, b) => order[timing(a).key] - order[timing(b).key]);
  const ended = camps.filter((c) => timing(c).key === 'ended');
  const section = (title, list) => (list.length ? [h('h2', { class: 'sec-h' }, title, h('span', { class: 'badge' }, list.length)), h('div', { class: 'acct-grid' }, list.map(card))] : null);

  // Content mix: what your recent and planned posts are about.
  const recent = posts.filter((p) => (p.published_at || p.scheduled_at || p.created_at) > Date.now() - 90 * 864e5);
  const total = recent.length || 1, none = recent.filter((p) => !categories.some((c) => c.id === p.category_id)).length;
  const editCat = (c) => {
    const n = h('input', { type: 'text', value: c?.name || '', placeholder: 'e.g. Education' }); let colour = c?.color || COLOURS[5];
    modal(c ? 'Edit category' : 'New category', h('div', {}, field('Name', n), h('div', { class: 'lbl', style: { marginBottom: '8px' } }, 'Colour'), swatches(colour, (v) => { colour = v; })),
      { actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', run: async () => { const b = { name: n.value, color: colour }; if (!(await guard(() => (c ? put('/r/categories/' + c.id, b) : post('/r/categories', b)), 'Saved'))) return false; redo(); } }] });
  };
  const mix = h('section', { class: 'card' }, h('div', { class: 'row between' }, h('h2', 'Content mix'), canEdit() ? h('button', { class: 'btn sm', onclick: () => editCat() }, icon('plus'), 'Category') : null),
    categories.length ? [h('div', { class: 'mix' }, categories.map((c) => h('i', { title: c.name, style: { width: (recent.filter((p) => p.category_id === c.id).length / total) * 100 + '%', background: c.color } }))),
      categories.map((c) => { const n = recent.filter((p) => p.category_id === c.id).length; return h('div', { class: 'row', style: { flexWrap: 'nowrap', padding: '5px 0' } }, h('i', { class: 'dot', style: { background: c.color } }), h('span', { class: 'grow truncate' }, c.name), h('span', { class: 'small muted nowrap' }, `${n} · ${Math.round((n / total) * 100)}%`),
        canEdit() ? h('button', { class: 'btn ghost sm icon', 'aria-label': `Actions for ${c.name}`, 'aria-haspopup': 'menu', onclick: (e) => menu(e.currentTarget, [{ label: 'Edit', icon: 'compose', run: () => editCat(c) }, { label: 'Delete', icon: 'close', danger: true, run: async () => { if (await confirmBox(`Delete the category “${c.name}”? Posts are kept.`, 'Delete') && await guard(() => del('/r/categories/' + c.id), 'Deleted')) redo(); } }]) }, icon('more')) : null); }),
      none ? h('div', { class: 'small muted', style: { marginTop: '4px' } }, `${none} post${none === 1 ? ' has' : 's have'} no category.`) : null, basis('Posts from the last 90 days and those scheduled ahead.')]
      : h('p', { class: 'muted small' }, 'Categories such as Product, Education and Community show whether you are posting a healthy mix.'));

  mount(root, h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', 'Campaigns'), h('p', 'Group posts around a goal, tag their links automatically and see what they produced.')),
    canEdit() ? h('button', { class: 'btn primary', onclick: () => editor(null, (c) => { location.hash = '#/campaigns/' + c.id; }) }, icon('plus'), 'New campaign') : null),
    h('div', { class: 'grid g-main' }, h('div', {}, camps.length ? [section('Current and upcoming', running), section('Finished', ended)]
      : h('div', { class: 'card' }, empty('Plan your first campaign', 'A launch, a sale or an event: give it dates and a goal, then collect its posts in one place.', canEdit() ? h('button', { class: 'btn primary', onclick: () => editor(null, (c) => { location.hash = '#/campaigns/' + c.id; }) }, icon('plus'), 'New campaign') : null, 'flag'))), mix));
}

const swatches = (current, onPick) => h('div', { class: 'swatches' }, COLOURS.map((c) => h('button', { class: 'swatch', style: { background: c }, 'aria-label': `Colour ${c}`, 'aria-pressed': String(current === c), onclick: (e) => { [...e.currentTarget.parentNode.children].forEach((b) => b.setAttribute('aria-pressed', 'false')); e.currentTarget.setAttribute('aria-pressed', 'true'); onPick(c); } })));

function editor(c, done) {
  let colour = c?.color || COLOURS[0];
  const n = h('input', { type: 'text', value: c?.name || '', placeholder: 'e.g. Autumn launch' }), g = h('input', { type: 'text', value: c?.goal || '', placeholder: 'e.g. Sell 300 cold brew kits' });
  const s = h('input', { type: 'date', value: c?.start_at ? toInput(c.start_at).slice(0, 10) : '' }), e = h('input', { type: 'date', value: c?.end_at ? toInput(c.end_at).slice(0, 10) : '' });
  const u = h('input', { type: 'text', value: c?.utm_campaign || '' }), sample = h('code', { class: 'small' });
  const show = () => { u.placeholder = slug(n.value) || 'campaign-name'; sample.textContent = `?utm_campaign=${slug(u.value) || slug(n.value) || 'campaign-name'}`; };
  n.addEventListener('input', show); u.addEventListener('input', show); show();
  modal(c ? 'Edit campaign' : 'New campaign', h('div', {}, field('Name', n), field('Goal', g), h('div', { class: 'grid g2', style: { gap: '12px' } }, field('Starts', s), field('Ends', e)),
    field('Tracking name', u, 'Added to links in this campaign’s posts so website analytics can attribute visits.'), h('div', { style: { margin: '-6px 0 14px' } }, sample),
    h('div', { class: 'lbl', style: { marginBottom: '8px' } }, 'Colour'), swatches(colour, (v) => { colour = v; })), { actions: [{ label: 'Cancel' }, { label: c ? 'Save' : 'Create', kind: 'primary', run: async () => {
    const start = s.value ? fromInput(s.value + 'T00:00') : null, end = e.value ? fromInput(e.value + 'T23:59') : null;
    if (start && end && end < start) { toast('The end date is before the start date', true); return false; }
    const body = { name: n.value, goal: g.value, start_at: start, end_at: end, utm_campaign: slug(u.value), color: colour };
    const r = await guard(() => (c ? put('/r/campaigns/' + c.id, body) : post('/r/campaigns', body)), c ? 'Saved' : 'Campaign created');
    if (!r) return false;
    done(r);
  } }] });
}

async function detail(root, c, mine, all, summary, redo) {
  if (!c) return mount(root, empty('That campaign no longer exists', null, h('a', { class: 'btn', href: '#/campaigns' }, 'Back to campaigns'), 'flag'));
  const rows = (await get('/analytics/posts', { from: 1, to: Date.now() + 1 })).filter((r) => r.campaign_id === c.id);
  const withResults = rows.filter((r) => r.hasMetrics);
  const eng = withResults.reduce((s, r) => s + r.eng, 0), views = withResults.reduce((s, r) => s + (r.impressions || r.reach || 0), 0);
  const t = timing(c);
  const newPost = () => { sessionStorage.setItem('pf_prefill', JSON.stringify({ campaign: c.id })); location.hash = '#/compose'; };
  const assign = async (id, campaignId, message) => { if (await guard(() => put(`/posts/${id}/campaign`, { campaign_id: campaignId }), message)) redo(); };
  function addExisting() {
    const free = all.filter((p) => !p.campaign_id).sort((a, b) => (b.scheduled_at || b.published_at || b.created_at) - (a.scheduled_at || a.published_at || a.created_at)).slice(0, 100);
    const picked = new Set();
    modal(`Add posts to ${c.name}`, free.length ? h('div', { class: 'list' }, free.map((p) => h('label', { class: 'check', style: { alignItems: 'flex-start', padding: '8px 0' } }, h('input', { type: 'checkbox', onchange: (e) => (e.target.checked ? picked.add(p.id) : picked.delete(p.id)) }),
      h('span', { class: 'grow' }, h('span', { class: 'clamp' }, p.body || '(media post)'), h('span', { class: 'small muted', style: { display: 'block' } }, p.published_at || p.scheduled_at ? fmtDateTime(p.published_at || p.scheduled_at) : 'Draft'))))) : empty('Every post is already in a campaign', null, null, 'check'),
      { wide: true, actions: [{ label: 'Cancel' }, { label: 'Add selected', kind: 'primary', run: async () => { if (!picked.size) { toast('Tick at least one post', true); return false; } for (const id of picked) await guard(() => put(`/posts/${id}/campaign`, { campaign_id: c.id })); toast(`${picked.size} added`); redo(); } }] });
  }
  const groups = [['Coming up', ['scheduled', 'pending_approval', 'approved']], ['Drafts', ['draft', 'rejected']], ['Published', ['published', 'partial']], ['Needs attention', ['failed', 'manual_due']]];
  const row = (p) => h('div', { class: 'row', style: { flexWrap: 'nowrap', gap: '10px' } }, h('button', { class: 'plain-row', onclick: () => openPost(p.id, redo) },
    h('div', { class: 'row', style: { gap: '3px', flexWrap: 'nowrap' } }, p.targets.slice(0, 3).map((x) => netTile(x.network, 24))),
    h('div', { class: 'grow' }, h('div', { class: 'truncate', style: { fontWeight: 500 } }, p.body || '(media post)'), h('div', { class: 'small muted' }, p.published_at || p.scheduled_at ? fmtDateTime(p.published_at || p.scheduled_at) : 'No date')), statusBadge(p.status)),
    canEdit() ? h('button', { class: 'btn ghost sm icon', title: 'Remove from campaign', 'aria-label': 'Remove from campaign', onclick: () => assign(p.id, null, 'Removed from campaign') }, icon('close')) : null);
  const tracking = c.utm_campaign || slug(c.name);
  const stat = (label, value, note) => h('div', { class: 'card kpi' }, h('span', label), h('b', value), note ? h('div', { class: 'small muted' }, note) : null);

  mount(root,
    h('div', { class: 'row', style: { marginBottom: '8px' } }, h('a', { class: 'btn ghost sm', href: '#/campaigns' }, h('span', { class: 'flip' }, icon('arrow')), 'All campaigns')),
    h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', { class: 'row', style: { gap: '10px' } }, h('i', { class: 'camp-dot', style: { background: c.color } }), c.name, h('span', { class: 'badge ' + t.kind }, t.label)), h('p', [c.goal, dates(c)].filter(Boolean).join(' · '))),
      canEdit() ? [h('button', { class: 'btn ghost icon', 'aria-label': 'Campaign actions', 'aria-haspopup': 'menu', onclick: (e) => menu(e.currentTarget, [{ label: 'Edit', icon: 'compose', run: () => editor(c, redo) },
        { label: 'Delete', icon: 'close', danger: true, run: async () => { if (await confirmBox('Delete this campaign? Its posts are kept.', 'Delete') && await guard(() => del('/r/campaigns/' + c.id), 'Deleted')) location.hash = '#/campaigns'; } }]) }, icon('more')),
        h('button', { class: 'btn', onclick: addExisting }, 'Add existing posts'), h('button', { class: 'btn primary', onclick: newPost }, icon('plus'), 'New post')] : null),
    t.share != null ? h('div', { class: 'time-bar big-bar', style: `--c:${c.color}` }, h('i', { style: { width: t.share * 100 + '%' } })) : null,
    h('div', { class: 'grid g4', style: { marginBottom: '16px' } },
      stat('Posts', fmtNum(mine.length), `${mine.filter((p) => ['published', 'partial'].includes(p.status)).length} published`),
      stat('Impressions or reach', withResults.length ? fmtNum(views) : '–', withResults.length ? `from ${withResults.length} result${withResults.length === 1 ? '' : 's'}` : 'enter post results to see this'),
      stat('Engagements', withResults.length ? fmtNum(eng) : '–', views ? `${fmtPct(eng / views)} rate, calculated` : null),
      stat('Link clicks', fmtNum(summary[c.id] || 0), 'counted on short links')),
    h('div', { class: 'grid g-main' },
      h('div', { class: 'col gap-lg' }, mine.length ? groups.map(([title, statuses]) => { const list = mine.filter((p) => statuses.includes(p.status)); return list.length ? h('section', { class: 'card' }, h('h2', title, h('span', { class: 'badge', style: { marginLeft: '8px' } }, list.length)), h('div', { class: 'list' }, list.map(row))) : null; })
        : h('div', { class: 'card' }, empty('No posts in this campaign yet', 'Write a new one, or add posts you already have.', canEdit() ? h('button', { class: 'btn primary', onclick: newPost }, icon('plus'), 'New post') : null, 'file'))),
      h('section', { class: 'card' }, h('h2', 'Link tracking'), h('p', { class: 'small muted' }, 'Links in these posts carry this campaign name:'), h('div', { class: 'copy-row' }, h('input', { type: 'text', readonly: true, value: tracking, 'aria-label': 'Tracking name' }), h('button', { class: 'btn', onclick: () => copy(tracking) }, 'Copy')),
        basis('In your website analytics, filter by utm_campaign. To count clicks here too, choose “Short link + UTM tags” under Link in Compose.'))));
}
