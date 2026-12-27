import { h, state, get, put, post, mount, modal, confirmBox, pageHead, empty, sel, zparts, zToEpoch, fmtTime, fmtDate, fmtDateTime, DOW, guard, toast, netTile, netInfo, statusBadge, hourLabel, icon, mediaThumb } from '../ui.js';
import { openPost } from './_post.js';

const PREF = 'pf_cal';
const MOVABLE = ['draft', 'scheduled', 'pending_approval', 'approved', 'rejected'];
const at = (p) => p.scheduled_at || p.published_at;
const dayKey = (z) => `${z.y}-${z.mo}-${z.d}`;

export default async function render(root, ctx) {
  let pref = {}; try { pref = JSON.parse(localStorage.getItem(PREF) || '{}'); } catch { /* ignore */ }
  const phone = window.matchMedia('(max-width: 720px)').matches;
  const S = { view: ctx.query.view || (phone ? 'list' : pref.view || 'month'), anchor: Date.now(), account: pref.account || '', status: '' };
  const canEdit = ['owner', 'editor'].includes(state.member?.role);
  if (S.account && !state.accounts.some((a) => a.id === +S.account)) S.account = ''; // saved from another workspace, or deleted
  const host = h('div', { class: 'cal-page' });
  mount(root, host);
  let dragging = null, seq = 0;

  const compose = (when) => { sessionStorage.setItem('pf_prefill', JSON.stringify({ when })); location.hash = '#/compose'; };

  // ---------- moving posts ----------
  async function moveTo(p, when) {
    if (when < Date.now()) return toast('Pick a time in the future', true);
    if (p.status === 'draft') {
      // A draft with a date still would not go out, so ask before turning it into a scheduled post.
      if (!(await confirmBox(`Schedule this draft for ${fmtDateTime(when)}?`, 'Schedule it', 'primary'))) return;
      const full = await get('/posts/' + p.id);
      await guard(() => post('/posts/save', { id: p.id, mode: 'schedule', body: full.body, media: full.media, first_comment: full.first_comment, link: full.link, link_mode: full.link_mode, campaign_id: full.campaign_id, category_id: full.category_id, recycle_days: full.recycle_days, title: full.title, notes: full.notes,
        targets: full.targets.map((t) => ({ account_id: t.account_id, body_override: t.body_override, settings: t.settings })), scheduled_at: when }), 'Scheduled');
    } else {
      const before = p.scheduled_at;
      const r = await guard(() => put(`/posts/${p.id}/reschedule`, { scheduled_at: when }));
      if (r) toast(`Moved to ${fmtDateTime(when)}${before ? ` (was ${fmtDateTime(before)})` : ''}`);
    }
    draw();
  }
  function dropTarget(el, when) {
    el.addEventListener('dragover', (e) => { if (!dragging) return; e.preventDefault(); el.classList.add('over'); });
    el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('over'); });
    el.addEventListener('drop', (e) => { e.preventDefault(); el.classList.remove('over'); const p = dragging; dragging = null; if (p) moveTo(p, when(zparts(at(p) || zToEpoch(2026, 1, 1, 9, 0)), !!at(p))); });
  }

  // ---------- a post, as a card ----------
  function card(p, rich = false) {
    const movable = canEdit && MOVABLE.includes(p.status);
    const nets = [...new Set(p.targets.map((t) => t.network))];
    return h('button', { class: `ev ${p.status}${rich ? ' rich' : ''}`, draggable: movable, style: `--c: ${netInfo(nets[0]).color}`, title: `${p.body || '(media post)'}\n${p.targets.map((t) => t.account_name).join(', ')}`,
      ondragstart: (e) => { dragging = p; e.dataTransfer.setData('text/plain', String(p.id)); e.dataTransfer.effectAllowed = 'move'; host.classList.add('dragging'); },
      ondragend: () => { dragging = null; host.classList.remove('dragging'); },
      onclick: (e) => { e.stopPropagation(); openPost(p.id, draw); } },
      h('span', { class: 'ev-top' }, nets.slice(0, 3).map((n) => netTile(n, 16)), at(p) ? h('b', fmtTime(at(p))) : h('b', 'No date'), p.status === 'published' ? icon('check', 12) : p.status === 'pending_approval' ? icon('clock', 12) : ['failed', 'partial'].includes(p.status) ? icon('alert', 12) : null),
      h('span', { class: 'ev-body' }, p.media[0] ? mediaThumb(p.media[0], { loading: 'lazy' }) : null, h('span', {}, p.body || '(media post)')));
  }

  // ---------- views ----------
  function month(posts, t) {
    const first = zparts(zToEpoch(t.y, t.mo, 1, 12, 0));
    const byDay = {}; posts.forEach((p) => (byDay[dayKey(zparts(at(p)))] ||= []).push(p));
    const today = zparts(Date.now());
    const weeks = Math.ceil((first.dow + zparts(zToEpoch(t.y, t.mo + 1, 0, 12, 0)).d) / 7);
    const cells = DOW.map((d) => h('div', { class: 'cal-h' }, d));
    for (let i = 0; i < weeks * 7; i++) {
      const z = zparts(zToEpoch(t.y, t.mo, 1 - first.dow + i, 12, 0));
      const list = (byDay[dayKey(z)] || []).sort((a, b) => at(a) - at(b));
      const isToday = dayKey(z) === dayKey(today), past = zToEpoch(z.y, z.mo, z.d, 23, 59) < Date.now();
      const nine = zToEpoch(z.y, z.mo, z.d, 9, 0);
      const label = `${DOW[z.dow]} ${z.d}, ${list.length} post${list.length === 1 ? '' : 's'}`;
      const cell = h('div', { class: `cal-d${z.mo !== t.mo ? ' dim' : ''}${isToday ? ' today' : ''}${past ? ' past' : ''}`, onclick: () => (phone || (list.length && past) ? dayList(z, list) : !past && canEdit ? compose(nine > Date.now() ? nine : null) : null) },
        h('div', { class: 'cal-top' }, h('button', { class: 'num', 'aria-label': label, onclick: (e) => { e.stopPropagation(); dayList(z, list); } }, z.d),
          !past && canEdit ? h('button', { class: 'add', 'aria-label': `New post on ${DOW[z.dow]} ${z.d}`, onclick: (e) => { e.stopPropagation(); compose(nine > Date.now() ? nine : null); } }, icon('plus', 14)) : null),
        list.slice(0, 2).map((p) => card(p)), list.length > 2 ? h('button', { class: 'more', onclick: (e) => { e.stopPropagation(); dayList(z, list); } }, `+${list.length - 2} more`) : null);
      if (!past) dropTarget(cell, (old, had) => zToEpoch(z.y, z.mo, z.d, had ? old.h : 9, had ? old.mi : 0));
      cells.push(cell);
    }
    return h('div', { class: 'cal' }, cells);
  }
  function dayList(z, list) {
    const nine = zToEpoch(z.y, z.mo, z.d, 9, 0);
    const close = modal(fmtDate(zToEpoch(z.y, z.mo, z.d, 12, 0), { weekday: 'long', month: 'long' }), h('div', { class: 'col', onclick: (e) => { if (e.target.closest('.ev')) close(); } },
      list.length ? list.map((p) => card(p, true)) : empty('Nothing on this day', null, null, 'calendar')),
      { actions: canEdit && zToEpoch(z.y, z.mo, z.d, 23, 0) > Date.now() ? [{ label: 'New post on this day', kind: 'primary', run: () => compose(nine > Date.now() ? nine : null) }] : [] });
  }

  function week(posts, t) {
    const days = [...Array(7)].map((_, i) => zparts(zToEpoch(t.y, t.mo, t.d - t.dow + i, 12, 0)));
    const now = zparts(Date.now());
    const cells = [h('div', { class: 'wh corner' }), ...days.map((d) => h('div', { class: 'wh' + (dayKey(d) === dayKey(now) ? ' today' : '') }, h('span', DOW[d.dow]), h('b', d.d)))];
    for (let hr = 0; hr < 24; hr++) {
      cells.push(h('div', { class: 'hr', 'data-h': hr }, hourLabel(hr)));
      days.forEach((d) => {
        const here = posts.filter((p) => { const z = zparts(at(p)); return dayKey(z) === dayKey(d) && z.h === hr; });
        const start = zToEpoch(d.y, d.mo, d.d, hr, 0), past = start + 3600000 < Date.now();
        const c = h('div', { class: 'cell' + (past ? ' past' : ''), onclick: () => { if (start > Date.now() && canEdit) compose(start); } }, here.map((p) => card(p)),
          dayKey(d) === dayKey(now) && hr === now.h ? h('i', { class: 'now', style: { top: (now.mi / 60) * 100 + '%' } }) : null);
        if (!past) dropTarget(c, () => zToEpoch(d.y, d.mo, d.d, hr, 0));
        cells.push(c);
      });
    }
    const el = h('div', { class: 'week' }, cells);
    // Open the day around working hours rather than at midnight.
    requestAnimationFrame(() => { const row = el.querySelector('[data-h="7"]'); if (row) el.scrollTop = row.offsetTop - 50; });
    return el;
  }

  function agenda(posts) {
    const start = zparts(S.anchor), today = zparts(Date.now());
    const byDay = {}; posts.sort((a, b) => at(a) - at(b)).forEach((p) => (byDay[dayKey(zparts(at(p)))] ||= []).push(p));
    const days = [...Array(14)].map((_, i) => zparts(zToEpoch(start.y, start.mo, start.d + i, 12, 0)));
    return h('div', { class: 'agenda' }, days.map((z) => {
      const list = byDay[dayKey(z)] || [], nine = zToEpoch(z.y, z.mo, z.d, 9, 0);
      return h('section', { class: dayKey(z) === dayKey(today) ? 'today' : '' },
        h('div', { class: 'date-block' }, h('b', z.d), h('span', DOW[z.dow])),
        h('div', { class: 'grow col' }, list.map((p) => card(p, true)),
          !list.length ? h('div', { class: 'small muted row' }, 'Nothing planned', canEdit && zToEpoch(z.y, z.mo, z.d, 23, 0) > Date.now() ? h('button', { class: 'btn ghost sm', onclick: () => compose(nine > Date.now() ? nine : null) }, icon('plus'), 'Add') : null) : null));
    }));
  }

  function grid(posts) {
    const visual = state.accounts.filter((a) => ['instagram', 'tiktok', 'pinterest'].includes(a.network));
    const accId = S.account && visual.find((a) => a.id === +S.account) ? +S.account : visual[0]?.id;
    if (!accId) return empty('No visual account yet', 'Add an Instagram, TikTok or Pinterest account to plan your grid.', h('a', { class: 'btn primary', href: '#/accounts?add=1' }, 'Add account'), 'library');
    const mine = posts.filter((p) => p.targets.some((t) => t.account_id === accId)).sort((a, b) => (at(b) || b.created_at) - (at(a) || a.created_at));
    return h('div', {}, h('p', { class: 'muted' }, `Newest first, the way the profile grid shows them. Showing ${visual.find((a) => a.id === accId).name}; change it with the account filter.`),
      h('div', { class: 'igrid' }, mine.slice(0, 30).map((p) => h('button', { class: 'tile', 'aria-label': p.body || 'Media post', onclick: () => openPost(p.id, draw) }, p.media[0] ? mediaThumb(p.media[0]) : h('span', {}, (p.body || '').slice(0, 70)), h('span', { class: 'st' }, statusBadge(p.status))))));
  }

  // Drafts without a date wait here until they are dragged onto a day.
  function tray(drafts) {
    return h('aside', { class: 'tray', 'aria-label': 'Unscheduled drafts' }, h('div', { class: 'row between' }, h('h3', { style: { margin: 0 } }, 'Drafts'), h('span', { class: 'badge' }, drafts.length)),
      h('p', { class: 'hint' }, drafts.length ? 'Drag one onto a day to schedule it.' : 'Drafts without a date appear here.'),
      h('div', { class: 'col' }, drafts.slice(0, 20).map((p) => card(p, true))),
      canEdit ? h('a', { class: 'btn sm', href: '#/compose', style: { marginTop: '10px' } }, icon('plus'), 'New draft') : null);
  }

  // ---------- page ----------
  const step = (dir) => { const t = zparts(S.anchor); S.anchor = S.view === 'month' ? zToEpoch(t.y, t.mo + dir, 15, 12, 0) : zToEpoch(t.y, t.mo, t.d + dir * (S.view === 'week' ? 7 : 14), 12, 0); draw(); };
  async function draw() {
    const n = ++seq;
    try { localStorage.setItem(PREF, JSON.stringify({ view: S.view, account: S.account })); } catch { /* ignore */ }
    const t = zparts(S.anchor);
    let from = 0, to = 4e12, title = 'Profile grid';
    if (S.view === 'month') { from = zToEpoch(t.y, t.mo, 1, 0, 0) - 7 * 864e5; to = zToEpoch(t.y, t.mo + 1, 1, 0, 0) + 7 * 864e5; title = new Intl.DateTimeFormat(undefined, { timeZone: state.ws.tz, month: 'long', year: 'numeric' }).format(S.anchor); }
    if (S.view === 'week') { from = zToEpoch(t.y, t.mo, t.d - t.dow, 0, 0); to = zToEpoch(t.y, t.mo, t.d - t.dow + 7, 0, 0); title = `${fmtDate(from)} – ${fmtDate(to - 3600000)}`; }
    if (S.view === 'list') { from = zToEpoch(t.y, t.mo, t.d, 0, 0); to = zToEpoch(t.y, t.mo, t.d + 14, 0, 0); title = `${fmtDate(from)} – ${fmtDate(to - 3600000)}`; }
    const [all, drafts] = await Promise.all([get('/posts', { from, to, account_id: S.account || undefined, limit: 1000 }), get('/posts', { status: 'draft', account_id: S.account || undefined, limit: 200 })]);
    if (n !== seq) return;
    const posts = S.status ? all.filter((p) => S.status.split(',').includes(p.status)) : all;
    const dated = posts.filter(at);
    const loose = drafts.filter((p) => !p.scheduled_at);
    const body = S.view === 'month' ? month(dated, t) : S.view === 'week' ? week(dated, t) : S.view === 'list' ? agenda(dated) : grid(posts);
    mount(host,
      pageHead('Calendar', `Times shown in ${state.ws.tz}.`,
        h('a', { class: 'btn ghost', href: '/api/calendar.ics', title: 'Import into Google, Outlook or Apple Calendar' }, icon('upload'), 'Export'), canEdit ? h('a', { class: 'btn primary', href: '#/compose' }, icon('plus'), 'New post') : null),
      h('div', { class: 'cal-bar' },
        S.view !== 'grid' ? h('div', { class: 'row', style: { gap: '4px' } }, h('button', { class: 'btn icon', 'aria-label': 'Previous', onclick: () => step(-1) }, h('span', { class: 'flip' }, icon('arrow'))), h('button', { class: 'btn', onclick: () => { S.anchor = Date.now(); draw(); } }, 'Today'), h('button', { class: 'btn icon', 'aria-label': 'Next', onclick: () => step(1) }, icon('arrow'))) : null,
        h('h2', { 'aria-live': 'polite' }, title), h('span', { class: 'right' }),
        h('div', { style: { width: '180px' } }, sel([['', 'All accounts'], ...state.accounts.map((a) => [a.id, a.name])], S.account, (v) => { S.account = v; draw(); }, { 'aria-label': 'Filter by account' })),
        h('div', { style: { width: '160px' } }, sel([['', 'Any status'], ['scheduled,approved', 'Scheduled'], ['pending_approval,rejected', 'Needs review'], ['draft', 'Drafts'], ['published', 'Published'], ['failed,partial,manual_due', 'Needs attention']], S.status, (v) => { S.status = v; draw(); }, { 'aria-label': 'Filter by status' })),
        h('div', { class: 'seg', role: 'group', 'aria-label': 'View' }, [['month', 'Month'], ['week', 'Week'], ['list', 'List'], ['grid', 'Grid']].map(([k, l]) => h('button', { 'aria-pressed': String(S.view === k), onclick: () => { S.view = k; draw(); } }, l)))),
      S.view === 'month' || S.view === 'week' ? h('div', { class: 'cal-wrap' }, h('div', { class: 'cal-main' }, body), canEdit ? tray(loose) : null) : body,
      S.view === 'grid' ? null : h('div', { class: 'hint', style: { marginTop: '12px' } }, 'Drag a post to move it. ', h('kbd', '←'), ' ', h('kbd', '→'), ' to page, ', h('kbd', 'T'), ' for today.'));
  }

  let shown = false;
  const keys = (e) => {
    // Not on the page yet while the first load runs; gone for good only after it has been there.
    if (!host.isConnected) return shown ? document.removeEventListener('keydown', keys) : undefined;
    shown = true;
    if (e.target.matches('input,textarea,select') || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.scrim')) return;
    if (e.key === 'ArrowLeft') step(-1); if (e.key === 'ArrowRight') step(1);
    if (e.key === 't') { S.anchor = Date.now(); draw(); }
  };
  document.addEventListener('keydown', keys);
  await draw();
}
