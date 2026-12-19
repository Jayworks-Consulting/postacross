import { h, state, get, put, mount, field, guard, toast, basis, netTile, icon, empty, fmtNum, fmtPct, fromInput, toInput } from '../ui.js';

const SECTIONS = [['headline', 'Headline numbers'], ['daily', 'Engagement by day'], ['networks', 'Results by network'], ['top', 'Best posts'], ['audience', 'Follower change'], ['conversations', 'Messages and link clicks'], ['posts', 'List of posts']];
const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const PRESETS = {
  7: (t) => [addDays(t, -6), t], 30: (t) => [addDays(t, -29), t], 90: (t) => [addDays(t, -89), t],
  month: (t) => [t.slice(0, 8) + '01', t],
  last: (t) => { const end = addDays(t.slice(0, 8) + '01', -1); return [end.slice(0, 8) + '01', end]; },
};
let chosen = { preset: '30', from: '', to: '', off: new Set(), skip: new Set(), ws: 0 };

export default async function render(root) {
  const owner = state.member?.role === 'owner';
  if (chosen.ws !== state.ws.id) chosen = { preset: '30', from: '', to: '', off: new Set(), skip: new Set(), ws: state.ws.id };
  const today = toInput(Date.now()).slice(0, 10);
  if (chosen.preset !== 'custom') [chosen.from, chosen.to] = PRESETS[chosen.preset](today);

  const frame = h('iframe', { class: 'report-frame', title: 'Report preview' });
  const problem = h('div', { class: 'note warn', hidden: true, style: { marginBottom: '10px' } });
  const buttons = [];
  let timer;

  // The address of the report as it is set up now, or null when the choices do not make sense.
  function query() {
    const picked = state.accounts.filter((a) => !chosen.off.has(a.id));
    let why = '';
    if (!chosen.from || !chosen.to || chosen.to < chosen.from) why = 'Pick a start date that is not after the end date.';
    else if (state.accounts.length && !picked.length) why = 'Pick at least one account.';
    else if (chosen.skip.size === SECTIONS.length) why = 'Turn on at least one section.';
    problem.textContent = why; problem.hidden = !why;
    buttons.forEach((b) => { b.disabled = !!why; });
    if (why) return null;
    const q = new URLSearchParams({ ws: state.ws.id, from: fromInput(chosen.from + 'T00:00'), to: fromInput(addDays(chosen.to, 1) + 'T00:00') });
    if (chosen.off.size) q.set('accounts', picked.map((a) => a.id).join(','));
    if (chosen.skip.size) q.set('sections', SECTIONS.map(([k]) => k).filter((k) => !chosen.skip.has(k)).join(','));
    return q.toString();
  }
  const refresh = () => { const q = query(); if (q) frame.src = '/report?' + q; };

  // Name and note are saved to the workspace, so the next report starts with them.
  const brand = h('input', { type: 'text', value: state.ws.brand_name || '', placeholder: state.ws.name, disabled: !owner });
  const note = h('textarea', { rows: 5, placeholder: 'What happened, what worked, what you will do next.', disabled: !owner }); note.value = state.ws.report_note || '';
  const saved = h('span', { class: 'small muted', 'aria-live': 'polite' });
  async function save() {
    clearTimeout(timer); timer = null;
    if (!owner || (note.value === (state.ws.report_note || '') && brand.value === (state.ws.brand_name || ''))) return;
    const body = { report_note: note.value, brand_name: brand.value };
    if (!(await guard(() => put('/workspaces/' + state.ws.id, body)))) return;
    Object.assign(state.ws, body); saved.textContent = 'Saved'; refresh();
  }
  const later = () => { saved.textContent = ''; clearTimeout(timer); timer = setTimeout(save, 900); };
  for (const el of [brand, note]) { el.addEventListener('input', later); el.addEventListener('change', save); }

  async function draft() {
    const q = query(); if (!q) return;
    const p = Object.fromEntries(new URLSearchParams(q));
    const o = await guard(() => get('/analytics/overview', { from: p.from, to: p.to, accounts: p.accounts })); if (!o) return;
    if (!o.posts) return toast('No posts were published in this period', true);
    const lines = [`We published ${o.posts} post${o.posts === 1 ? '' : 's'} in this period.`];
    if (o.postsWithMetrics) lines.push(`The ${o.postsWithMetrics} with results had ${fmtNum(o.engagement)} engagements${o.engagementRate != null ? ` (a calculated rate of ${fmtPct(o.engagementRate)})` : ''}.`);
    if (o.top?.[0]) lines.push(`The strongest post was “${o.top[0].body.slice(0, 80).trim()}${o.top[0].body.length > 80 ? '…' : ''}”.`);
    lines.push('Next, we will ');
    note.value = (note.value.trim() ? note.value.trim() + '\n\n' : '') + lines.join(' ');
    await save(); note.focus(); note.setSelectionRange(note.value.length, note.value.length);
  }

  const from = h('input', { type: 'date', value: chosen.from }), to = h('input', { type: 'date', value: chosen.to });
  const chips = [['7', '7 days'], ['30', '30 days'], ['90', '90 days'], ['month', 'This month'], ['last', 'Last month'], ['custom', 'Custom']].map(([k, l]) => h('button', { class: 'chip', 'aria-pressed': String(chosen.preset === k), onclick: (e) => {
    chosen.preset = k;
    if (k !== 'custom') { [chosen.from, chosen.to] = PRESETS[k](today); from.value = chosen.from; to.value = chosen.to; }
    chips.forEach((c) => c.setAttribute('aria-pressed', String(c === e.currentTarget)));
    dates.hidden = k !== 'custom';
    refresh();
  } }, l));
  const dates = h('div', { class: 'grid g2', hidden: chosen.preset !== 'custom', style: { gap: '10px', marginTop: '10px' } }, field('From', from), field('To', to));
  from.addEventListener('change', () => { chosen.from = from.value; refresh(); });
  to.addEventListener('change', () => { chosen.to = to.value; refresh(); });

  const flip = (set, key, on) => { if (on) set.delete(key); else set.add(key); refresh(); };
  const print = h('button', { class: 'btn primary', onclick: async () => { await save(); const w = frame.contentWindow; if (frame.contentDocument?.readyState === 'complete') { w.focus(); w.print(); } else toast('The preview is still loading', true); } }, 'Print or save PDF');
  const open = h('button', { class: 'btn', onclick: async () => { const q = query(); if (!q) return; window.open('/report?' + q, '_blank', 'noopener'); await save(); } }, 'Open in new tab');
  const csv = h('button', { class: 'btn', onclick: () => { const q = query(); if (q) location.href = '/api/report.csv?' + q; } }, icon('upload', 14), 'Posts as CSV');
  buttons.push(print, open, csv);

  const step = (title, ...kids) => h('section', { class: 'card' }, h('h3', title), kids);
  mount(root,
    h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', 'Reports'), h('p', 'A clean report for a client or your boss, ready to print or save as PDF.')), h('div', { class: 'row' }, csv, open, print)),
    h('div', { class: 'grid report-grid' },
      h('div', { class: 'col' },
        step('Period', h('div', { class: 'row', style: { gap: '6px' } }, chips), dates),
        state.accounts.length > 1 ? step('Accounts', state.accounts.map((a) => h('label', { class: 'check rep-pick' }, h('input', { type: 'checkbox', checked: !chosen.off.has(a.id), onchange: (e) => flip(chosen.off, a.id, e.target.checked) }), netTile(a.network, 22), h('span', { class: 'truncate' }, a.name)))) : null,
        step('Summary', field('Name on the report', brand, 'Use your client’s name. The colour is the workspace colour.'), field('Note at the top', note),
          owner ? h('div', { class: 'row between' }, h('button', { class: 'btn sm', onclick: draft }, 'Draft from the figures'), saved) : h('div', { class: 'small muted' }, 'Only the workspace owner can change these.')),
        step('Sections', SECTIONS.map(([k, l]) => h('label', { class: 'check rep-pick' }, h('input', { type: 'checkbox', checked: !chosen.skip.has(k), onchange: (e) => flip(chosen.skip, k, e.target.checked) }), l)))),
      h('div', { class: 'report-view' }, problem, state.accounts.length ? frame : h('div', { class: 'card' }, empty('Add an account first', 'A report is built from the posts and results of your accounts.', h('a', { class: 'btn primary', href: '#/accounts' }, 'Go to Accounts'), 'report')),
        basis('This preview is the report itself. It uses only figures recorded in PostAcross and says so on the page.'))));
  refresh();
}
