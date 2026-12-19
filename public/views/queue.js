import { h, state, get, put, mount, empty, guard, toast, modal, confirmBox, netTile, netInfo, DOW, hourLabel, fmtTime, fmtDate, fmtDateTime, statusBadge, basis, icon, zparts, zToEpoch } from '../ui.js';
import { openPost } from './_post.js';

const pad = (n) => String(n).padStart(2, '0');
const label = (m) => new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' }).format(Date.UTC(2026, 0, 1, Math.floor(m / 60), m % 60));
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const WAITING = 'scheduled,pending_approval,approved';
let chosen = null; // account shown last, kept while you move around the app

export default async function render(root) {
  const canEdit = ['owner', 'editor'].includes(state.member?.role);
  const data = await get('/queue');
  if (!data.length) return mount(root, h('div', { class: 'page-head' }, h('h1', 'Queue')), h('div', { class: 'card' }, empty('No accounts yet', 'Add an account, then choose when it posts.', h('a', { class: 'btn primary', href: '#/accounts?add=1' }, 'Add account'), 'queue')));
  if (!data.some((q) => q.account.id === chosen)) chosen = data[0].account.id;
  let tab = data.find((q) => q.account.id === chosen).slots.length ? 'upcoming' : 'times';
  let posts = [], days = 14, seq = 0, dragging = null;

  const rail = h('nav', { class: 'q-rail', 'aria-label': 'Accounts' }), main = h('div', { class: 'q-main' });
  const me = () => data.find((q) => q.account.id === chosen);
  const loadPosts = async () => {
    const n = ++seq;
    const r = await get('/posts', { account_id: chosen, status: WAITING, from: Date.now(), limit: 500 });
    if (n !== seq) return false;
    posts = r.filter((p) => p.scheduled_at); return true;
  };
  const reload = async () => { if (await loadPosts()) draw(); };

  function drawRail() {
    mount(rail, data.map((q) => h('button', { class: 'q-acc', 'aria-current': String(q.account.id === chosen), onclick: async () => { chosen = q.account.id; tab = q.slots.length ? 'upcoming' : 'times'; days = 14; drawRail(); posts = []; draw(); reload(); } },
      netTile(q.account.network, 34), h('span', { class: 'grow' }, h('b', { class: 'truncate' }, q.account.name), h('span', { class: 'small muted truncate' }, q.slots.length ? `${q.slots.length} times a week` : 'No posting times')),
      q.slots.length ? null : h('i', { class: 'warn-dot', title: 'Needs posting times' }))));
  }

  // ---------- upcoming: every posting time, filled or free ----------
  const compose = (when) => { sessionStorage.setItem('pf_prefill', JSON.stringify({ when, accounts: [chosen] })); location.hash = '#/compose'; };
  async function move(p, when) {
    if (p.scheduled_at === when) return;
    if (when < Date.now()) return toast('Pick a time in the future', true);
    if (p.targets.length > 1 && !(await confirmBox(`This post goes to ${p.targets.length} accounts. Move it for all of them?`, 'Move it', 'primary'))) return;
    const before = p.scheduled_at;
    if (await guard(() => put(`/posts/${p.id}/reschedule`, { scheduled_at: when }))) toast(`Moved to ${fmtDateTime(when)} (was ${fmtDateTime(before)})`);
    reload();
  }
  async function swap(a, b) {
    const x = a.scheduled_at, y = b.scheduled_at;
    if (await guard(() => put(`/posts/${a.id}/reschedule`, { scheduled_at: y }))) await guard(() => put(`/posts/${b.id}/reschedule`, { scheduled_at: x }), 'Swapped');
    reload();
  }
  function postRow(p, custom, list, i) {
    const movable = canEdit;
    const row = h('div', { class: 'q-slot filled', draggable: movable, ondragstart: (e) => { dragging = p; e.dataTransfer.setData('text/plain', String(p.id)); e.dataTransfer.effectAllowed = 'move'; }, ondragend: () => { dragging = null; } },
      h('div', { class: 'q-time' }, h('b', fmtTime(p.scheduled_at)), custom ? h('span', { class: 'small muted' }, 'custom') : null),
      h('button', { class: 'q-post', onclick: () => openPost(p.id, reload) }, p.media[0] ? h('img', { src: `/media/${p.media[0]}/x`, alt: '' }) : null, h('span', { class: 'q-text' }, p.body || '(media post)'),
        p.status !== 'scheduled' ? statusBadge(p.status) : null, p.targets.length > 1 ? h('span', { class: 'badge', title: p.targets.map((t) => t.account_name).join(', ') }, `+${p.targets.length - 1}`) : null),
      movable ? h('div', { class: 'q-move' }, h('button', { class: 'btn ghost sm icon', disabled: i === 0, 'aria-label': 'Move earlier (swap with the post before)', onclick: () => swap(p, list[i - 1]) }, h('span', { class: 'up' }, icon('arrow'))),
        h('button', { class: 'btn ghost sm icon', disabled: i === list.length - 1, 'aria-label': 'Move later (swap with the post after)', onclick: () => swap(p, list[i + 1]) }, h('span', { class: 'down' }, icon('arrow')))) : null);
    return row;
  }
  function freeRow(at) {
    const row = h('div', { class: 'q-slot free' }, h('div', { class: 'q-time' }, h('b', fmtTime(at))),
      canEdit ? h('button', { class: 'q-add', onclick: () => compose(at) }, icon('plus'), h('span', {}, 'Add a post for this time')) : h('span', { class: 'muted small' }, 'Free'));
    row.addEventListener('dragover', (e) => { if (dragging) { e.preventDefault(); row.classList.add('over'); } });
    row.addEventListener('dragleave', () => row.classList.remove('over'));
    row.addEventListener('drop', (e) => { e.preventDefault(); row.classList.remove('over'); const p = dragging; dragging = null; if (p) move(p, at); });
    return row;
  }
  function upcoming() {
    const q = me(), t = zparts(Date.now());
    const taken = new Set(), ordered = [...posts].sort((a, b) => a.scheduled_at - b.scheduled_at);
    const sections = [];
    for (let d = 0; d < days; d++) {
      const z = zparts(zToEpoch(t.y, t.mo, t.d + d, 12, 0));
      const rows = q.slots.filter((s) => s.dow === z.dow).map((s) => {
        const at = zToEpoch(z.y, z.mo, z.d, Math.floor(s.minute / 60), s.minute % 60);
        const p = ordered.find((x) => !taken.has(x.id) && Math.abs(x.scheduled_at - at) < 60000);
        if (p) taken.add(p.id);
        return { at, p };
      }).filter((r) => r.p || r.at > Date.now());
      ordered.filter((p) => !taken.has(p.id)).forEach((p) => {
        const x = zparts(p.scheduled_at);
        if (x.y === z.y && x.mo === z.mo && x.d === z.d && !q.slots.some((s) => s.dow === x.dow && s.minute === x.h * 60 + x.mi)) { taken.add(p.id); rows.push({ at: p.scheduled_at, p, custom: true }); }
      });
      if (rows.length) sections.push({ z, d, rows: rows.sort((a, b) => a.at - b.at) });
    }
    const later = ordered.filter((p) => !taken.has(p.id));
    if (!q.slots.length && !ordered.length) return h('div', { class: 'card' }, empty('No posting times yet', 'Choose when this account posts, then “Add to queue” fills those times for you.', h('button', { class: 'btn primary', onclick: () => { tab = 'times'; draw(); } }, 'Choose times'), 'clock'));
    return h('div', {}, sections.map(({ z, d, rows }) => h('section', { class: 'q-day' }, h('h3', d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : fmtDate(zToEpoch(z.y, z.mo, z.d, 12, 0), { weekday: 'long', month: undefined, day: undefined }), h('span', { class: 'muted' }, ' ' + fmtDate(zToEpoch(z.y, z.mo, z.d, 12, 0)))),
      rows.map((r) => (r.p ? postRow(r.p, r.custom, ordered, ordered.indexOf(r.p)) : freeRow(r.at))))),
      later.length ? h('section', { class: 'q-day' }, h('h3', 'Further ahead'), later.map((p) => h('button', { class: 'plain-row', onclick: () => openPost(p.id, reload) }, h('span', { class: 'small muted nowrap' }, fmtDateTime(p.scheduled_at)), h('span', { class: 'grow truncate' }, p.body || '(media post)')))) : null,
      h('button', { class: 'btn', style: { marginTop: '8px' }, onclick: () => { days += 14; draw(); } }, 'Show two more weeks'));
  }

  // ---------- posting times ----------
  async function saveSlots(next, msg) {
    const q = me(), before = q.slots;
    q.slots = next; drawRail(); draw();
    const r = await guard(() => put(`/accounts/${q.account.id}/slots`, { slots: next }), msg);
    q.slots = r || before;
    if (!r) { drawRail(); draw(); }
  }
  const merge = (list, add) => [...list, ...add.filter((a) => !list.some((s) => s.dow === a.dow && s.minute === a.minute))];
  function times(bt) {
    const q = me();
    const time = h('input', { type: 'time', value: '09:00', 'aria-label': 'Time', style: { width: '130px' } });
    const picked = new Set([1, 2, 3, 4, 5]);
    const dayBtns = h('div', { class: 'row', style: { gap: '6px' } }, WEEK.map((d) => h('button', { class: 'chip', 'aria-pressed': String(picked.has(d)), onclick: (e) => { picked.has(d) ? picked.delete(d) : picked.add(d); e.currentTarget.setAttribute('aria-pressed', String(picked.has(d))); } }, DOW[d])));
    const add = () => {
      if (!time.value || !picked.size) return toast('Choose a time and at least one day', true);
      const [hh, mm] = time.value.split(':').map(Number);
      saveSlots(merge(q.slots, [...picked].map((dow) => ({ dow, minute: hh * 60 + mm }))), `Added ${label(hh * 60 + mm)}`);
    };
    const preset = async (l, ds, ms) => { if (q.slots.length && !(await confirmBox(`Replace the current ${q.slots.length} times with “${l}”?`, 'Replace', 'primary'))) return; saveSlots(ds.flatMap((dow) => ms.map((minute) => ({ dow, minute }))), 'Posting times saved'); };
    const others = data.filter((x) => x.account.id !== q.account.id && x.slots.length);
    const suggestions = bt ? (bt.best.length >= 3 ? bt.best : bt.starter || []).slice(0, 5) : [];
    return h('div', { class: 'col gap-lg' },
      canEdit ? h('div', { class: 'card' }, h('h2', 'Add a posting time'), h('div', { class: 'row', style: { marginBottom: '10px', gap: '10px' } }, time, dayBtns), h('button', { class: 'btn primary', onclick: add }, icon('plus'), 'Add time'),
        h('div', { class: 'lbl', style: { margin: '18px 0 8px' } }, 'Or start from a pattern'),
        h('div', { class: 'row' }, [['Weekdays at 9:00', [1, 2, 3, 4, 5], [540]], ['Weekdays at 9:00 and 17:00', [1, 2, 3, 4, 5], [540, 1020]], ['Mon, Wed, Fri at 12:00', [1, 3, 5], [720]], ['Every day at 10:00', WEEK, [600]]].map(([l, d, m]) => h('button', { class: 'chip', onclick: () => preset(l, d, m) }, l)),
          others.length ? h('button', { class: 'chip', onclick: () => copyFrom(others) }, 'Copy from another account') : null),
        suggestions.length ? [h('div', { class: 'lbl', style: { margin: '18px 0 8px' } }, bt.best.length >= 3 ? 'Times your posts did best' : 'Starter ideas (generic, not measured for you)'),
          h('div', { class: 'row' }, suggestions.map((s) => { const has = q.slots.some((x) => x.dow === s.dow && x.minute === s.hour * 60); return h('button', { class: 'chip', disabled: has, onclick: () => saveSlots(merge(q.slots, [{ dow: s.dow, minute: s.hour * 60 }]), 'Time added') }, has ? icon('check', 14) : icon('plus', 14), `${DOW[s.dow]} ${hourLabel(s.hour)}`); })), basis(bt.basis)] : null) : null,
      h('div', { class: 'card' }, h('div', { class: 'row between' }, h('h2', 'Weekly schedule'), canEdit && q.slots.length ? h('button', { class: 'btn ghost sm', onclick: async () => { if (await confirmBox('Remove every posting time for this account? Posts already scheduled stay where they are.', 'Remove all')) saveSlots([], 'Times removed'); } }, 'Clear all') : null),
        h('div', { class: 'q-week' }, WEEK.map((d) => h('div', {}, h('div', { class: 'lbl' }, DOW[d]),
          q.slots.filter((s) => s.dow === d).sort((a, b) => a.minute - b.minute).map((s) => h('span', { class: 'q-chip' }, label(s.minute), canEdit ? h('button', { 'aria-label': `Remove ${label(s.minute)} on ${DOW[d]}`, onclick: () => saveSlots(q.slots.filter((x) => !(x.dow === s.dow && x.minute === s.minute)), 'Time removed') }, '×') : null)),
          q.slots.some((s) => s.dow === d) ? null : h('span', { class: 'small muted' }, '—')))),
        h('div', { class: 'hint', style: { marginTop: '10px' } }, `Times are in ${state.ws.tz}. Changes save as you make them.`)));
  }
  function copyFrom(others) {
    const q = me();
    const close = modal('Copy posting times', h('div', { class: 'col' }, h('p', { class: 'muted' }, `Replaces the times of ${q.account.name}.`), others.map((o) => h('button', { class: 'method', onclick: () => { close(); saveSlots(o.slots.map((s) => ({ dow: s.dow, minute: s.minute })), 'Times copied'); } }, netTile(o.account.network, 32), h('span', { class: 'grow' }, h('b', o.account.name), h('span', { class: 'hint', style: { display: 'block' } }, `${o.slots.length} times a week`))))));
  }

  let bt = null, btFor = null;
  function draw() {
    const q = me();
    const queued = posts.length;
    mount(main,
      h('div', { class: 'row between', style: { marginBottom: '4px' } }, h('div', { class: 'row', style: { gap: '12px', flexWrap: 'nowrap', minWidth: 0 } }, netTile(q.account.network, 40), h('div', { style: { minWidth: 0 } }, h('h2', { class: 'truncate' }, q.account.name), h('div', { class: 'small muted' }, `${netInfo(q.account.network).label} · ${queued} waiting`))),
        canEdit ? h('button', { class: 'btn primary', onclick: () => compose(null) }, icon('plus'), 'New post') : null),
      h('div', { class: 'tabs', role: 'tablist' }, [['upcoming', 'Upcoming'], ['times', 'Posting times']].map(([k, l]) => h('button', { role: 'tab', 'aria-selected': String(tab === k), onclick: () => { tab = k; draw(); } }, l))),
      tab === 'upcoming' ? upcoming() : times(btFor === chosen ? bt : null));
    if (tab === 'times' && btFor !== chosen) { const id = chosen; get('/analytics/besttimes', { account_id: id }).then((r) => { bt = r; btFor = id; if (id === chosen && tab === 'times') draw(); }).catch(() => {}); }
  }

  mount(root, h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', 'Queue'), h('p', 'Choose when each account posts. “Add to queue” fills the next free time.'))), h('div', { class: 'q-layout' }, rail, main));
  drawRail(); draw(); await reload();
}
