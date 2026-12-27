// App shell: boot, navigation, workspace and member switching, hash router.
import { h, $, mount, state, get, post, toast, modal, field, sel, empty, icon, avatar, skeleton, guard, fmtDateTime } from './ui.js';

const NAV = [
  ['Publish', [['dashboard', 'Home', 'home'], ['compose', 'Compose', 'compose'], ['calendar', 'Calendar', 'calendar'], ['queue', 'Queue', 'queue'], ['bulk', 'Bulk upload', 'upload'], ['approvals', 'Approvals', 'approve']]],
  ['Create', [['library', 'Library', 'library'], ['bio', 'Link in bio', 'link'], ['campaigns', 'Campaigns', 'flag']]],
  ['Engage', [['inbox', 'Inbox', 'inbox'], ['automations', 'Automations', 'bolt'], ['listening', 'Listening', 'radar'], ['advocacy', 'Advocacy', 'star']]],
  ['Measure', [['analytics', 'Analytics', 'chart'], ['competitors', 'Competitors', 'compare'], ['reports', 'Reports', 'report']]],
  ['Set up', [['accounts', 'Accounts', 'plug'], ['settings', 'Settings', 'settings']]],
];
const TITLES = Object.fromEntries(NAV.flatMap(([, items]) => items.map(([k, l]) => [k, l])));
const VIEWS = Object.fromEntries(Object.keys(TITLES).map((k) => [k, () => import(`./views/${k}.js`)]));
let badges = {};

export function applyAccent() {
  const c = state.ws?.color || '#0f766e';
  const r = document.documentElement.style;
  const dark = isDark(), back = dark ? '#12161d' : '#ffffff', toward = dark ? '#ffffff' : '#000000';
  // Any colour can be chosen, so it is nudged until it can be seen on the page and read as text.
  const fill = readable(c, back, dark ? 2.5 : 1.8, toward);
  r.setProperty('--accent', fill);
  r.setProperty('--accent-ink', contrast(fill, '#ffffff') >= contrast(fill, '#0f172a') ? '#ffffff' : '#0f172a');
  r.setProperty('--accent-text', readable(fill, dark ? '#222936' : '#e9ecf1', 4.5, toward));
}
const rgb = (h) => { const x = h.length === 4 ? [...h.slice(1)].map((d) => d + d).join('') : h.slice(1, 7); return [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16) || 0); };
const luminance = (h) => rgb(h).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
function readable(color, back, ratio, toward) {
  let out = color;
  for (let k = 1; k <= 20 && contrast(out, back) < ratio; k++) out = '#' + rgb(color).map((v, i) => Math.round(v + (rgb(toward)[i] - v) * (k / 20)).toString(16).padStart(2, '0')).join('');
  return out;
}
const isDark = () => document.documentElement.dataset.theme === 'dark' || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
const canWrite = () => ['owner', 'editor'].includes(state.member?.role);

export async function loadBoot() {
  const b = await get('/boot');
  state.boot = b;
  const savedMember = +localStorage.getItem('pf_member') || 0;
  state.member = b.signin ? b.me : b.members.find((m) => m.id === savedMember) || b.me || b.members[0];
  const savedWs = +localStorage.getItem('pf_ws') || 0;
  state.ws = b.workspaces.find((w) => w.id === savedWs) || b.workspaces[0] || null;
  if (state.ws) state.accounts = await get('/accounts');
  applyAccent();
}
export async function refreshAccounts() { state.accounts = await get('/accounts'); }

const current = () => (location.hash.replace(/^#\/?/, '').split(/[/?]/)[0]) || 'dashboard';
const closeSide = () => $('#side').classList.remove('open');

function renderSide() {
  const side = $('#side');
  const cur = current();
  const scroll = side.querySelector('.nav')?.scrollTop || 0;
  mount(side,
    h('div', { class: 'side-top' },
      h('div', { class: 'brand' }, h('img', { class: 'logo', src: '/icon.svg', alt: '' }), 'PostAcross'),
      state.boot.workspaces.length ? sel([...state.boot.workspaces.map((w) => [w.id, w.name]), ['__new', '+ New workspace…']], state.ws?.id, (v) => {
        if (v === '__new') return newWorkspace();
        localStorage.setItem('pf_ws', v); location.reload();
      }, { 'aria-label': 'Workspace' }) : null,
      canWrite() ? h('a', { class: 'btn primary', href: '#/compose', onclick: closeSide }, icon('plus'), 'New post') : null),
    h('nav', { class: 'nav' }, NAV.map(([group, items]) => [h('div', { class: 'nav-h' }, group), items.map(([k, label, ico]) =>
      h('a', { href: '#/' + k, 'aria-current': k === cur ? 'page' : null, onclick: closeSide }, icon(ico), label, badges[k] ? h('span', { class: 'count' }, badges[k]) : null))])),
    h('div', { class: 'side-foot' },
      avatar(state.member?.name, state.member?.color || 'var(--accent)', 32),
      state.boot.signin
        ? h('div', { class: 'grow', style: { minWidth: 0 } }, h('div', { class: 'truncate' }, state.member?.name), h('button', { class: 'btn ghost sm', onclick: async () => { try { await post('/logout'); } catch { /* signed out anyway */ } location.reload(); } }, 'Sign out'))
        : h('div', { class: 'grow' }, sel(state.boot.members.map((m) => [m.id, `${m.name} (${m.role})`]), state.member?.id, (v) => { localStorage.setItem('pf_member', v); location.reload(); }, { 'aria-label': 'Acting as' })),
      h('button', { class: 'btn ghost icon', 'aria-label': 'Switch light or dark', title: 'Light or dark', onclick: toggleTheme }, icon('moon'))));
  side.querySelector('.nav').scrollTop = scroll;
  renderTabbar(cur);
}
function renderTabbar(cur) {
  const item = (k, label, ico, cls = '') => h('a', { class: cls, href: '#/' + k, 'aria-current': k === cur ? 'page' : null }, icon(ico), label);
  mount($('#tabbar'), item('dashboard', 'Home', 'home'), item('calendar', 'Calendar', 'calendar'), canWrite() ? item('compose', 'Post', 'plus', 'fab') : item('approvals', 'Approvals', 'approve'), item('inbox', 'Inbox', 'inbox'),
    h('button', { onclick: () => $('#side').classList.add('open') }, icon('menu'), 'More'));
}

export function captureIdea() {
  const t = h('textarea', { placeholder: 'A thought, a link, a photo idea…' });
  modal('Capture an idea', field('Idea', t, 'It is saved under Library, ready to turn into a post.'), { actions: [{ label: 'Cancel' }, { label: 'Save idea', kind: 'primary', run: async () => { if (!t.value.trim()) return false; await guard(() => post('/r/ideas', { text: t.value }), 'Idea saved'); } }] });
}

// Quick search: jump to any screen, run a common action, or find a post. Ctrl+K or "/".
let paletteOpen = false;
function openPalette() {
  if (paletteOpen || !state.boot) return;
  paletteOpen = true;
  const base = [
    { label: 'New post', ico: 'plus', kind: 'Action', run: () => { location.hash = '#/compose'; } },
    { label: 'Capture an idea', ico: 'bulb', kind: 'Action', run: captureIdea },
    { label: 'Add a social account', ico: 'plug', kind: 'Action', run: () => { location.hash = '#/accounts?add=1'; } },
    { label: 'Switch light or dark', ico: 'moon', kind: 'Action', run: toggleTheme },
    ...NAV.flatMap(([, items]) => items.map(([k, label, ico]) => ({ label, ico, kind: 'Screen', run: () => { location.hash = '#/' + k; } }))),
  ].filter((x) => canWrite() || x.kind === 'Screen' || x.ico === 'moon');
  let list = base, found = [], at = 0, timer, close;
  const input = h('input', { type: 'text', placeholder: 'Search screens, actions and posts…', 'aria-label': 'Search', autocomplete: 'off', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'palette-list' });
  const ul = h('ul', { id: 'palette-list', role: 'listbox' });
  const pick = (x) => { close(); x.run(); };
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    list = [...base.filter((x) => x.label.toLowerCase().includes(q)), ...found];
    at = Math.min(at, Math.max(0, list.length - 1));
    mount(ul, list.length ? list.map((x, i) => h('li', { role: 'option', 'aria-selected': String(i === at), onmousemove: () => { if (at !== i) { at = i; [...ul.children].forEach((c, n) => c.setAttribute('aria-selected', String(n === at))); } }, onclick: () => pick(x) },
      icon(x.ico), h('span', { class: 'truncate' }, x.label), h('span', { class: 'kind' }, x.kind))) : h('li', { class: 'muted' }, 'Nothing matches.'));
    ul.children[at]?.scrollIntoView({ block: 'nearest' });
  };
  input.addEventListener('input', () => {
    at = 0; found = []; draw(); clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2 || !state.ws) return;
    timer = setTimeout(async () => {
      const posts = await get('/posts', { q, limit: 6, order: 'desc' }).catch(() => []);
      if (input.value.trim() !== q) return;
      found = posts.map((p) => ({ label: p.body || '(media post)', ico: 'file', kind: p.scheduled_at || p.published_at ? fmtDateTime(p.published_at || p.scheduled_at) : 'Draft', run: async () => (await import('./views/_post.js')).openPost(p.id, route) }));
      draw();
    }, 180);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); at = (at + 1) % Math.max(1, list.length); draw(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); at = (at - 1 + list.length) % Math.max(1, list.length); draw(); }
    if (e.key === 'Enter' && list[at]) { e.preventDefault(); pick(list[at]); }
  });
  close = modal('Search', [input, ul], { bare: true, className: 'palette', onClose: () => { paletteOpen = false; clearTimeout(timer); } });
  draw(); input.focus();
}
function toggleTheme() {
  const t = isDark() ? 'light' : 'dark'; document.documentElement.dataset.theme = t; try { localStorage.setItem('pf_theme', t); } catch { /* ignore */ }
  applyAccent();
}

async function refreshBadges() {
  if (!state.ws) return;
  try {
    const d = await get('/dashboard');
    const next = { approvals: d.counts.pending || '', inbox: d.counts.inbox_open || '', dashboard: (d.counts.manual + d.counts.failed) || '' };
    if (JSON.stringify(next) === JSON.stringify(badges)) return; // redrawing for nothing would close an open list
    badges = next;
    renderSide();
  } catch { /* badges are optional */ }
}
export const bumpBadges = refreshBadges;

function newWorkspace() {
  const name = h('input', { type: 'text', placeholder: 'e.g. Acme Bakery' });
  const tz = h('input', { type: 'text', value: Intl.DateTimeFormat().resolvedOptions().timeZone });
  modal('New workspace', h('div', {}, field('Name (a brand or client)', name), field('Time zone', tz, 'Posts are scheduled in this zone. Example: America/New_York')), {
    actions: [{ label: 'Cancel' }, { label: 'Create', kind: 'primary', run: async () => {
      try { const w = await post('/workspaces', { name: name.value, tz: tz.value }); localStorage.setItem('pf_ws', w.id); location.hash = '#/accounts'; location.reload(); } catch (e) { toast(e.message, true); return false; }
    } }] });
}

function welcome(root) {
  mount(root, h('div', { class: 'card', style: { maxWidth: '620px', margin: '8vh auto', textAlign: 'center', padding: '40px 28px' } },
    h('img', { src: '/icon.svg', alt: '', width: 48, height: 48, style: { display: 'block', margin: '0 auto 12px' } }),
    h('h1', 'Welcome to PostAcross'), h('p', { class: 'muted' }, 'Plan, publish, engage and measure every social account from one local workspace. Nothing leaves this computer unless you connect an account.'),
    h('div', { class: 'row', style: { justifyContent: 'center', marginTop: '16px' } },
      h('button', { class: 'btn primary', onclick: newWorkspace }, 'Create my workspace'),
      h('button', { class: 'btn', onclick: async () => { try { const r = await post('/seed/sample'); localStorage.setItem('pf_ws', r.workspace.id); location.hash = '#/dashboard'; location.reload(); } catch (e) { toast(e.message, true); } } }, 'Explore a sample workspace')),
    h('p', { class: 'hint', style: { marginTop: '14px' } }, 'The sample uses test accounts that post nowhere, and all its numbers are labelled as sample data.')));
}

let routeSeq = 0;
async function route() {
  const seq = ++routeSeq;
  const raw = location.hash.replace(/^#\/?/, '') || 'dashboard';
  const [path, qs] = raw.split('?');
  const [name, ...rest] = path.split('/');
  const query = Object.fromEntries(new URLSearchParams(qs || ''));
  const root = $('#view');
  closeSide();
  renderSide();
  $('#crumb').textContent = TITLES[name] || '';
  mount($('#top-actions'));
  document.title = (TITLES[name] ? TITLES[name] + ' · ' : '') + 'PostAcross';
  if (!state.ws) { if (name !== 'settings') return welcome(root); }
  const load = VIEWS[name] || VIEWS.dashboard;
  // Show a skeleton only if loading takes long enough to notice.
  const wait = setTimeout(() => { if (seq === routeSeq) mount(root, skeleton()); }, 160);
  window.scrollTo(0, 0);
  try {
    const mod = await load();
    const view = h('div');
    await mod.default(view, { query, params: rest, name });
    clearTimeout(wait);
    if (seq === routeSeq) mount(root, view);
  } catch (e) {
    clearTimeout(wait);
    console.error(e);
    if (seq !== routeSeq) return; // already on another screen
    mount(root, empty('This screen could not load', e.message, h('button', { class: 'btn', onclick: route }, 'Try again'), 'alert'));
  }
  root.focus({ preventScroll: true });
}

async function main() {
  try { await loadBoot(); } catch (e) { mount($('#view'), empty('Cannot reach the PostAcross server', e.message)); return; }
  if (state.ws?.is_sample) $('.main').prepend(h('div', { class: 'sample-banner' }, 'Sample workspace: every figure here is demo data and no account posts anywhere.'));
  mount($('#menu-btn'), icon('menu'));
  mount($('#search-btn'), icon('search'), h('span', {}, 'Search or jump to…'), h('kbd', {}, /Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'));
  $('#search-btn').addEventListener('click', openPalette);
  $('#menu-btn').addEventListener('click', () => $('#side').classList.toggle('open'));
  $('#side-scrim').addEventListener('click', closeSide);
  window.addEventListener('hashchange', route);
  // Anything a screen did not handle itself is still said out loud.
  window.addEventListener('unhandledrejection', (e) => toast(e.reason?.message || 'Something went wrong', true));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyAccent);
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); return; }
    if (e.key === 'Escape') closeSide();
    if (document.querySelector('.scrim')) return;
    if (e.target.matches('input,textarea,select,[contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === '/') { e.preventDefault(); openPalette(); }
    if (e.key === 'n' && canWrite()) { location.hash = '#/compose'; e.preventDefault(); }
  });
  await route();
  refreshBadges();
  setInterval(refreshBadges, 60000);
  // Lets phones install the app and receive notifications. Only works over https or on this computer.
  navigator.serviceWorker?.register('/sw.js').catch(() => {});
}
main();
