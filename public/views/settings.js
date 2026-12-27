import { h, state, get, post, put, del, mount, empty, guard, toast, modal, field, sel, copy, confirmBox, promptBox, menu, avatar, download, icon, netTile } from '../ui.js';
import { applyAccent, bumpBadges } from '../app.js';
import { deviceCard } from './_device.js';

const SECTIONS = [['workspace', 'Workspace', 'home'], ['publishing', 'Publishing', 'send'], ['team', 'Team', 'approve'], ['alerts', 'Alerts', 'alert'], ['connect', 'Integrations', 'plug'], ['api', 'API and assistants', 'bolt'], ['appearance', 'Appearance', 'moon'], ['data', 'Data and backup', 'file']];
const WS_KEYS = ['name', 'brand_name', 'color', 'tz', 'require_approval', 'link_mode', 'utm_medium', 'public_base_url'];
const SWATCHES = ['#0f766e', '#2563eb', '#4f46e5', '#7c3aed', '#be185d', '#dc2626', '#b45309', '#15803d', '#0f172a'];
const ROLES = { owner: ['Owner', 'Everything, including settings and accounts'], editor: ['Editor', 'Create and manage content and messages'], approver: ['Approver', 'Review and comment on posts only'], viewer: ['Viewer', 'Look, but change nothing'] };
const drafts = new Map(); // unsaved workspace edits, kept if you wander to another screen and come back
const isOwner = () => state.member?.role === 'owner';

export default async function render(root, ctx) {
  let tab = SECTIONS.some(([k]) => k === ctx.query.tab) ? ctx.query.tab : 'workspace';
  const nav = h('nav', { class: 'set-nav', 'aria-label': 'Settings sections' }), host = h('div', { class: 'set-body' }), bar = h('div');
  const w = state.ws;
  const original = () => Object.fromEntries(WS_KEYS.map((k) => [k, k === 'require_approval' ? !!state.ws[k] : state.ws[k] ?? '']));
  // Only what was actually edited here is carried over; anything changed elsewhere since wins.
  const draft = w ? original() : {};
  if (w) {
    const kept = drafts.get(w.id);
    for (const k of WS_KEYS) if (kept && kept.draft[k] !== kept.base[k]) draft[k] = kept.draft[k];
    drafts.set(w.id, { draft, base: original() });
  }
  const dirty = () => !!w && WS_KEYS.some((k) => draft[k] !== original()[k]);
  let seq = 0;

  function drawBar() {
    mount(bar, dirty() && isOwner() ? h('div', { class: 'savebar' }, h('span', { class: 'grow' }, 'You have unsaved changes.'),
      h('button', { class: 'btn ghost', onclick: () => { Object.assign(draft, original()); draw(); } }, 'Discard'),
      h('button', { class: 'btn primary', onclick: save }, 'Save changes')) : null);
  }
  async function save() {
    const r = await guard(() => put('/workspaces/' + w.id, draft), 'Settings saved');
    if (!r) return;
    Object.assign(state.ws, r);
    state.boot.workspaces = state.boot.workspaces.map((x) => (x.id === r.id ? state.ws : x));
    Object.assign(draft, original());
    applyAccent(); bumpBadges(); draw();
  }
  const set = (k, v) => { draft[k] = v; drawBar(); };

  async function draw() {
    const n = ++seq;
    mount(nav, SECTIONS.map(([k, label, ico]) => h('button', { 'aria-current': String(k === tab), onclick: () => { tab = k; history.replaceState(null, '', '#/settings?tab=' + k); draw(); } }, icon(ico), label)));
    const api = { draft, set, redraw: draw };
    const body = !w && ['workspace', 'publishing'].includes(tab) ? empty('No workspace yet') : await { workspace, publishing, team, alerts, connect, api: apiKeys, appearance, data }[tab](api);
    if (n !== seq) return;
    mount(host, body);
    drawBar();
  }
  mount(root, h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', 'Settings'), h('p', isOwner() ? (w ? w.name : '') : 'You can look, but only an owner can change these.'))),
    h('div', { class: 'settings' }, nav, h('div', { style: { minWidth: 0 } }, host, bar)));
  await draw();
}

// ---------- building blocks ----------
const group = (title, text, ...content) => h('section', { class: 'card set-group' }, h('div', { class: 'set-head' }, h('h2', title), text ? h('p', { class: 'muted' }, text) : null), ...content);
const toggle = (label, hint, checked, onchange, disabled) => h('label', { class: 'switch-row' }, h('span', { class: 'grow' }, h('b', label), hint ? h('span', { class: 'hint', style: { display: 'block' } }, hint) : null),
  h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked, disabled, onchange: (e) => onchange(e.target.checked) }));
const copyRow = (label, value) => h('div', { class: 'field' }, h('label', label), h('div', { class: 'copy-row' }, h('input', { type: 'text', readonly: true, value, onfocus: (e) => e.target.select(), 'aria-label': label }), h('button', { class: 'btn', onclick: () => copy(value) }, 'Copy')));

// ---------- sections ----------
function workspace({ draft, set, redraw }) {
  const off = !isOwner();
  const text = (k, attrs = {}) => h('input', { type: 'text', value: draft[k], disabled: off, oninput: (e) => set(k, e.target.value), ...attrs });
  const sample = h('div', { class: 'brand-sample' });
  const paint = () => {
    const n = parseInt(draft.color.slice(1), 16), light = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 > 0.62;
    mount(sample, h('span', { class: 'logo', style: { background: draft.color, color: light ? '#0f172a' : '#fff' } }, (draft.brand_name || draft.name || 'P').trim()[0]?.toUpperCase()),
      h('div', { class: 'grow' }, h('b', draft.brand_name || draft.name), h('div', { class: 'small muted' }, 'How your brand heads client reports')),
      h('span', { class: 'btn sm', style: { background: draft.color, color: light ? '#0f172a' : '#fff', borderColor: 'transparent' } }, 'Button'));
  };
  paint();
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  if (draft.tz && !zones.includes(draft.tz)) zones.unshift(draft.tz);
  const clock = h('span');
  const tick = () => { try { clock.textContent = 'It is ' + new Intl.DateTimeFormat(undefined, { timeZone: draft.tz, weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(Date.now()) + ' there now.'; } catch { clock.textContent = ''; } };
  tick();
  return h('div', { class: 'col gap-lg' },
    group('Brand', 'The name and colour used across the app and on client reports.',
      h('div', { class: 'grid g2', style: { gap: '12px' } }, field('Workspace name', text('name', { oninput: (e) => { set('name', e.target.value); paint(); } })), field('Brand name on reports', text('brand_name', { placeholder: draft.name, oninput: (e) => { set('brand_name', e.target.value); paint(); } }))),
      h('div', { class: 'lbl', style: { marginBottom: '8px' } }, 'Brand colour'),
      h('div', { class: 'swatches' }, SWATCHES.map((c) => h('button', { class: 'swatch', style: { background: c }, disabled: off, 'aria-label': `Colour ${c}`, 'aria-pressed': String(draft.color.toLowerCase() === c), onclick: () => { set('color', c); redraw(); } })),
        h('label', { class: 'swatch custom', title: 'Any colour' }, icon('plus', 14), h('input', { type: 'color', value: draft.color, disabled: off, 'aria-label': 'Custom colour', oninput: (e) => { set('color', e.target.value); paint(); }, onchange: () => redraw() }))),
      sample),
    group('Time zone', 'Schedules, the calendar and best-time charts follow it, including daylight saving.',
      zones.length > 1 ? sel(zones.map((z) => [z, z.replace(/_/g, ' ')]), draft.tz, (v) => { set('tz', v); tick(); }, { 'aria-label': 'Time zone', disabled: off }) : text('tz', { 'aria-label': 'Time zone' }),
      h('div', { class: 'hint', style: { marginTop: '6px' } }, clock)));
}

async function publishing({ draft, set }) {
  const off = !isOwner();
  const info = await get('/settings');
  const warn = h('div');
  const check = () => mount(warn, draft.public_base_url && !info.password_set ? h('div', { class: 'note warn', style: { marginTop: '10px' } }, h('b', 'No password is set. '), 'With a public address, anyone who finds it can use PostAcross. Set the POSTACROSS_PASSWORD environment variable and restart.') : null);
  check();
  const example = h('code');
  const show = () => { example.textContent = draft.link_mode === 'none' ? 'https://example.com/shop' : draft.link_mode === 'short' ? `${draft.public_base_url || 'http://localhost:' + state.boot.port}/s/Ab3xYz` : `https://example.com/shop?utm_source=facebook&utm_medium=${draft.utm_medium || 'social'}&utm_campaign=…`; };
  show();
  return h('div', { class: 'col gap-lg' },
    group('Approval', null, toggle('Editors need approval', 'Posts by editors wait for an owner or approver before they can go out.', draft.require_approval, (v) => set('require_approval', v), off)),
    group('Links in posts', 'What happens to web addresses when a post goes out.',
      [['utm', 'Add tracking tags', 'Your website analytics can tell which network and campaign sent each visitor. Recommended.'], ['short', 'Short link and tracking tags', 'PostAcross counts the clicks itself. Needs a public address so others can open the links.'], ['none', 'Leave links alone', 'Addresses are posted exactly as typed.']].map(([v, l, d]) => h('label', { class: 'radio-card' }, h('input', { type: 'radio', name: 'link_mode', checked: draft.link_mode === v, disabled: off, onchange: () => { set('link_mode', v); show(); } }), h('span', {}, h('b', l), h('span', { class: 'hint', style: { display: 'block' } }, d)))),
      h('div', { class: 'hint', style: { margin: '10px 0 14px' } }, 'A link would look like: ', example),
      field('UTM medium', h('input', { type: 'text', value: draft.utm_medium, disabled: off, style: { maxWidth: '240px' }, oninput: (e) => { set('utm_medium', e.target.value); show(); } }))),
    group('Public address', 'The https address others use to reach PostAcross. Needed for Instagram images, short links and link-in-bio pages. Leave blank while you only use it on this computer.',
      h('input', { type: 'url', value: draft.public_base_url, disabled: off, placeholder: 'https://social.yourdomain.com', 'aria-label': 'Public address', oninput: (e) => { set('public_base_url', e.target.value.trim()); check(); show(); } }), warn));
}

function team() {
  const off = !isOwner(), members = state.boot.members, signin = state.boot.signin;
  const secret = (placeholder, auto = 'new-password') => h('input', { type: 'password', autocomplete: auto, placeholder });
  const setPassword = (m) => {
    const p = secret('At least 10 characters'), again = secret('The same again');
    modal(`Password for ${m.name}`, h('div', {}, field('New password', p, `They sign in with ${m.email || 'their email (add one first)'}.`), field('Repeat it', again),
      signin ? null : h('div', { class: 'note warn' }, 'This switches sign-in on for everyone. Each person then needs their own password, and the shared password is no longer asked for. You can limit which workspaces each person sees.')),
    { actions: [{ label: 'Cancel' }, { label: 'Save password', kind: 'primary', run: async () => {
      if (p.value !== again.value) { toast('The two passwords are different.', true); return false; }
      try { await put(`/members/${m.id}/password`, { password: p.value }); location.reload(); } catch (x) { toast(x.message, true); return false; }
    } }] });
  };
  const changeMine = () => {
    const old = secret('', 'current-password'), p = secret('At least 10 characters');
    modal('Change my password', h('div', {}, field('Current password', old), field('New password', p)), { actions: [{ label: 'Cancel' }, { label: 'Change', kind: 'primary', run: async () => {
      try { await put('/me/password', { current: old.value, password: p.value }); toast('Password changed'); } catch (x) { toast(x.message, true); return false; }
    } }] });
  };
  const edit = (m) => {
    const n = h('input', { type: 'text', value: m?.name || '' }), e = h('input', { type: 'email', value: m?.email || '' }), c = h('input', { type: 'color', value: m?.color || '#4f46e5', style: { width: '64px', height: '38px', padding: '3px' } });
    let role = m?.role || 'editor';
    // Which clients or brands they can open. Owners always see everything.
    const chosen = new Set(m?.workspaces || state.boot.workspaces.map((w) => w.id));
    let everything = !m?.workspaces;
    const picks = h('div', { class: 'col', style: { gap: '4px' } }, state.boot.workspaces.map((w) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: chosen.has(w.id), onchange: (ev) => { ev.target.checked ? chosen.add(w.id) : chosen.delete(w.id); } }), w.name)));
    picks.hidden = everything;
    const access = state.boot.workspaces.length > 1 ? h('div', { style: { marginBottom: '12px' } }, h('div', { class: 'lbl', style: { marginBottom: '6px' } }, 'Which workspaces?'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: everything, onchange: (ev) => { everything = ev.target.checked; picks.hidden = everything; } }), 'All workspaces'), picks,
      signin ? null : h('div', { class: 'hint' }, 'This limit applies once sign-in is on, which starts when an owner has a password.')) : null;
    modal(m ? 'Edit person' : 'Add a person', h('div', {}, h('div', { class: 'grid g2', style: { gap: '12px' } }, field('Name', n), field('Email (optional)', e)),
      h('div', { class: 'lbl', style: { marginBottom: '6px' } }, 'What can they do?'),
      Object.entries(ROLES).map(([k, [l, d]]) => h('label', { class: 'radio-card' }, h('input', { type: 'radio', name: 'role', checked: role === k, onchange: () => { role = k; } }), h('span', {}, h('b', l), h('span', { class: 'hint', style: { display: 'block' } }, d)))),
      access, field('Colour', c)), { actions: [{ label: 'Cancel' }, { label: m ? 'Save' : 'Add person', kind: 'primary', run: async () => { const b = { name: n.value, email: e.value, role, color: c.value, ...(access ? { workspaces: everything ? null : [...chosen] } : {}) }; try { m ? await put('/members/' + m.id, b) : await post('/members', b); location.reload(); } catch (x) { toast(x.message, true); return false; } } }] });
  };
  const pl = state.boot.plan, bar = (u) => u.limit ? `${u.used} of ${u.limit} used` : `${u.used} in use, no limit`;
  const planCard = pl ? h('div', { class: 'note', style: { marginBottom: '14px' } }, h('b', `Your plan: ${pl.label}`), h('div', { class: 'small' }, `Channels: ${bar(pl.channels)}. People: ${bar(pl.members)}.`), h('div', { class: 'small muted' }, 'Posts are unlimited. Nothing is removed if you go over, you just cannot add more until you upgrade.')) : null;
  return group('People', signin ? 'Each person signs in with their email and password.' : 'Choose who you are with the menu at the bottom of the sidebar.',
    planCard,
    h('div', { class: 'list' }, members.map((m) => h('div', { class: 'row', style: { flexWrap: 'nowrap', gap: '12px' } }, avatar(m.name, m.color, 38),
      h('div', { class: 'grow' }, h('b', m.name, m.id === state.member?.id ? h('span', { class: 'badge', style: { marginLeft: '8px' } }, 'you') : null), h('div', { class: 'small muted truncate' }, m.email || ROLES[m.role]?.[1])),
      h('span', { class: 'badge info' }, ROLES[m.role]?.[0] || m.role),
      off ? null : h('button', { class: 'btn ghost sm icon', 'aria-label': `Actions for ${m.name}`, 'aria-haspopup': 'menu', onclick: (ev) => menu(ev.currentTarget, [{ label: 'Edit', icon: 'compose', run: () => edit(m) }, { label: m.has_password ? 'Set a new password' : 'Set a password', icon: 'check', run: () => setPassword(m) }, { label: 'Remove', icon: 'close', danger: true, run: async () => { if (await confirmBox(`Remove ${m.name}?`, 'Remove') && await guard(() => del('/members/' + m.id))) location.reload(); } }]) }, icon('more'))))),
    off ? null : h('button', { class: 'btn', style: { marginTop: '14px' }, onclick: () => edit() }, icon('plus'), 'Add person'),
    signin
      ? h('div', { class: 'row', style: { marginTop: '14px', gap: '8px' } }, h('button', { class: 'btn', onclick: changeMine }, 'Change my password'),
        off ? null : h('button', { class: 'btn ghost', onclick: async () => { if (await confirmBox('Switch sign-in off? Everyone’s password is removed, and anyone who can open PostAcross can act as any person.', 'Switch off')) { if (await guard(() => del('/signin'))) location.reload(); } } }, 'Switch sign-in off'))
      : h('div', { class: 'note', style: { marginTop: '14px' } }, 'These are labels, not logins yet: anyone who can open PostAcross can switch person. To require sign-in, give an owner an email, then choose “Set a password” from their menu.'));
}

async function alerts({ redraw }) {
  if (!isOwner()) return group('Alerts', 'Only the workspace owner can see and change these.');
  const a = await get('/alerts');
  const input = (value, attrs = {}) => h('input', { type: 'text', value: value ?? '', autocomplete: 'off', ...attrs });
  const put_ = async (body, message = 'Saved') => { if (await guard(() => put('/alerts', body), message)) redraw(); };
  const actions = (channel, on, read) => h('div', { class: 'row', style: { marginTop: '12px', gap: '8px' } },
    h('button', { class: 'btn primary', onclick: () => put_({ [channel]: { ...read(), on: true } }, on ? 'Saved' : 'Switched on') }, on ? 'Save' : 'Save and switch on'),
    on ? h('button', { class: 'btn', onclick: async (e) => { e.target.disabled = true; await guard(() => post('/alerts/test', { channel }), 'Test sent'); e.target.disabled = false; } }, 'Send a test') : null,
    on ? h('button', { class: 'btn ghost', onclick: () => put_({ [channel]: { ...read(), on: false } }, 'Switched off') }, 'Switch off') : null);
  const badge = (on) => h('div', { class: 'row', style: { marginBottom: '12px' } }, h('span', { class: 'badge ' + (on ? 'good' : '') }, on ? 'On' : 'Off'));

  const e = a.email;
  const host = input(e.host, { placeholder: 'smtp.gmail.com' }), port = sel([[465, '465'], [587, '587']], e.port || 465, () => {}), user = input(e.user, { placeholder: 'you@gmail.com' });
  const pass = input('', { type: 'password', autocomplete: 'new-password', placeholder: e.pass_set ? 'Saved. Type to replace it.' : 'App password' }), to = input(e.to, { type: 'email', placeholder: 'Where alerts go' });
  const t = a.telegram;
  const bot = input('', { type: 'password', placeholder: t.token_set ? 'Saved. Type to replace it.' : '123456:ABC…' }), chat = input(t.chat_id, { placeholder: 'A number' });
  const events = { ...a.events };

  const device = await deviceCard(a, redraw, group);

  return h('div', { class: 'col gap-lg' },
    a.error ? h('div', { class: 'note bad', style: { overflowWrap: 'anywhere' } }, h('b', 'The last alert had a problem. '), a.error) : null,
    group('Tell me when', 'Alerts are sent only while PostAcross is running, at most one every five minutes.',
      [['failed', 'A post fails or needs posting by hand'], ['approval', 'A post is waiting for approval'], ['message', 'A new comment or message arrives'], ['connection', 'An account needs reconnecting']].map(([k, l]) => toggle(l, null, events[k], (v) => { events[k] = v; put_({ events }); }))),
    device,
    group('ntfy app', 'Another way to get phone alerts. Install the free “ntfy” app, then subscribe to your private topic. Alerts here show counts only, and anyone who knows the topic can read them.',
      badge(a.push.on), a.push.on ? copyRow('Subscribe to this topic in the ntfy app', a.push.topic) : null,
      h('div', { class: 'row', style: { gap: '8px' } }, a.push.on ? [h('button', { class: 'btn', onclick: () => guard(() => post('/alerts/test', { channel: 'push' }), 'Test sent') }, 'Send a test'), h('button', { class: 'btn ghost', onclick: () => put_({ push: { on: false } }, 'Switched off') }, 'Switch off')]
        : h('button', { class: 'btn primary', onclick: () => put_({ push: { on: true } }, 'Switched on') }, 'Switch on'))),
    group('Telegram', 'In Telegram, message @BotFather, send /newbot and copy the token. Then send your new bot any message and press “Find it”.',
      badge(t.on), h('div', { class: 'grid g2', style: { gap: '12px' } }, field('Bot token', bot), field('Your chat ID', h('div', { class: 'copy-row' }, chat, h('button', { class: 'btn', onclick: async () => { const r = await guard(() => post('/alerts/find-chat', { bot_token: bot.value })); if (r) { chat.value = r.chat_id; toast(`Found ${r.name || 'your chat'}. Now save.`); } } }, 'Find it')))),
      actions('telegram', t.on, () => ({ bot_token: bot.value, chat_id: chat.value }))),
    group('Email', 'Sent from your own mailbox. For Gmail use smtp.gmail.com, port 465, and an app password (Google Account > Security > 2-Step Verification > App passwords), not your normal password.',
      badge(e.on), h('div', { class: 'grid g2', style: { gap: '12px' } }, field('Mail server', host), field('Port', port), field('Your email', user), field('App password', pass, 'Stored encrypted on this computer.'), field('Send alerts to', to)),
      actions('email', e.on, () => ({ host: host.value, port: port.value, user: user.value, pass: pass.value, to: to.value || user.value }))));
}

const LEVELS = { read: ['Read only', 'Can look at accounts, posts and media. Nothing else.'], draft: ['Drafts only', 'Can also save drafts and upload media. Cannot schedule or delete a scheduled post. Best for an AI assistant.'], write: ['Full', 'Can also schedule, move and delete posts. If this workspace needs approval, scheduled posts still wait for it.'] };
async function apiKeys({ redraw }) {
  if (!isOwner()) return group('API and assistants', 'Only the workspace owner can see and change these.');
  const keys = await get('/api-keys');
  const root = (state.ws?.public_base_url || location.origin).replace(/\/+$/, '');
  const name = h('input', { type: 'text', placeholder: 'e.g. Claude, Zapier', 'aria-label': 'Key name', maxlength: 60 });
  const level = sel(Object.entries(LEVELS).map(([k, [l]]) => [k, l]), 'draft', null, { 'aria-label': 'Access' });
  const row = (label, value) => h('div', { class: 'copy-block' }, h('div', { class: 'small muted' }, label), h('div', { class: 'copy-row' }, h('input', { type: 'text', readonly: true, value, 'aria-label': label, onfocus: (e) => e.target.select() }), h('button', { class: 'btn', onclick: () => copy(value) }, 'Copy')));
  const make = async () => {
    const r = await guard(() => post('/api-keys', { name: name.value, scope: level.value })); if (!r) return;
    modal('Your new key', h('div', {}, h('p', {}, 'Copy it now. For safety only a fingerprint is kept, so it cannot be shown again.'), row('API key', r.key),
      h('p', { class: 'hint' }, 'Treat it like a password. Anyone with it can use this workspace at the level you chose.')), { actions: [{ label: 'Done', kind: 'primary' }], onClose: redraw });
  };
  return h('div', { class: 'col gap-lg' },
    group('API keys', 'Let your own scripts, Zapier or an AI assistant work with this workspace. Each key has its own access level and can be deleted at any time.',
      keys.length ? h('div', { class: 'list' }, keys.map((k) => h('div', { class: 'row', style: { flexWrap: 'nowrap' } },
        h('div', { class: 'grow' }, h('b', k.name), h('div', { class: 'small muted' }, `${k.prefix}… · ${LEVELS[k.scope][0]} · ${k.last_used_at ? 'used ' + new Date(k.last_used_at).toLocaleDateString() : 'never used'}`)),
        h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmBox(`Delete the key “${k.name}”? Anything using it stops working.`, 'Delete')) { await guard(() => del('/api-keys/' + k.id), 'Key deleted'); redraw(); } } }, 'Delete')))) : h('p', { class: 'muted' }, 'No keys yet.'),
      h('div', { class: 'grid g2', style: { gap: '12px', marginTop: '14px' } }, field('Name', name), field('Access', level, null)),
      h('p', { class: 'hint' }, 'Read only: look. Drafts only: also write drafts (best for assistants). Full: also schedule and delete.'),
      h('div', { style: { marginTop: '10px' } }, h('button', { class: 'btn primary', onclick: make }, icon('plus'), 'Make a key'))),
    group('Connect an AI assistant', 'PostAcross speaks MCP, the standard way assistants use tools. The assistant can read your accounts and posts and save drafts; with a Full key it can also schedule. It cannot post instantly.',
      row('MCP address', root + '/mcp'),
      h('details', { class: 'guide' }, h('summary', {}, 'Claude Code'), h('pre', { class: 'code' }, `claude mcp add --transport http postacross ${root}/mcp --header "Authorization: Bearer YOUR_KEY"`)),
      h('details', { class: 'guide' }, h('summary', {}, 'Other assistants'), h('p', { class: 'muted' }, 'Any assistant that supports remote MCP servers over HTTP with a bearer token. Use the address above and add the header Authorization: Bearer YOUR_KEY. An assistant on another computer needs your public address (Settings > Publishing).')),
      h('p', { class: 'hint' }, 'Tip: use a Drafts only key, and review what it writes in Compose or the Calendar before anything goes out.')),
    group('Use the API directly', 'Plain JSON over HTTPS. Send the key as a Bearer token.',
      row('Base address', root + '/public/v1'),
      h('pre', { class: 'code' }, `GET    /accounts\nGET    /posts?status=scheduled\nGET    /posts/42\nPOST   /posts            { "body": "…", "accounts": [3], "mode": "draft" }\nPUT    /posts/42/reschedule  { "scheduled_at": "2026-12-25T09:00" }\nDELETE /posts/42\nGET    /media\nPOST   /media            (raw file, header x-filename: photo.jpg)`),
      h('p', { class: 'hint' }, 'Times without Z or an offset are in your workspace time zone. Each key can make up to 120 requests a minute and create 60 scheduled posts an hour.')));
}

// Which AI service writes drafts. Each keeps its own key and model, so switching back loses nothing.
function aiGroup(s, off, redraw) {
  const of = (id) => s.ai_providers.find((p) => p.id === id);
  const who = h('span', {});
  const provider = sel(s.ai_providers.map((p) => [p.id, p.label]), s.ai_provider, () => paint(), { disabled: off });
  const key = h('input', { type: 'password', autocomplete: 'off', disabled: off, 'aria-label': 'API key' });
  const model = h('input', { type: 'text', disabled: off });
  const base = h('input', { type: 'url', value: s.ai_base, placeholder: 'https://api.example.com/v1', disabled: off });
  const baseField = field('Service address', base, 'From your provider’s documentation. It must accept OpenAI-style requests and be on the internet, not on this computer. Changing it removes the saved key.');
  const badge = h('span', {});
  const remove = h('button', { class: 'btn', onclick: async () => { if (await guard(() => put('/settings', { ai_provider: provider.value, ai_key: '' }), 'Key removed')) done(); } }, 'Remove key');
  const done = async () => { const b = await get('/boot'); state.boot.ai = b.ai; state.boot.aiName = b.aiName; redraw(); };
  function paint() {
    const p = of(provider.value);
    key.value = '';
    key.placeholder = p.key_set ? 'Saved. Type to replace it.' : p.hint || 'Paste the key';
    model.value = p.model;
    model.placeholder = 'The model name, copied from your provider';
    baseField.style.display = p.id === 'custom' ? '' : 'none';
    remove.style.display = p.key_set ? '' : 'none';
    badge.className = 'badge ' + (p.key_set && p.id === s.ai_provider ? 'good' : '');
    badge.textContent = p.id === s.ai_provider ? (p.key_set ? 'In use' : 'Off') : p.key_set ? 'Key saved, not in use' : 'Off';
    who.textContent = p.id === 'custom' ? 'that service' : p.label;
  }
  const save = async () => {
    const body = { ai_provider: provider.value, ai_model: model.value, ...(provider.value === 'custom' ? { ai_base: base.value } : {}), ...(key.value ? { ai_key: key.value } : {}) };
    return guard(() => put('/settings', body), 'Saved');
  };
  paint();
  return group('AI writing', 'Optional. With an API key from the AI service you choose, it can write and improve posts, suggest ideas and draft replies. When you press one of those buttons, your draft, topic or the message being answered is sent to that service. Without a key, built-in templates are used and nothing is sent.',
    h('div', { class: 'row', style: { marginBottom: '12px', gap: '8px' } }, badge, h('span', { class: 'small muted' }, 'Text goes to ', who)),
    field('AI service', provider),
    baseField,
    h('div', { class: 'grid g2', style: { gap: '12px' } }, field('API key', key, 'Stored encrypted.'), field('Model', model)),
    off ? null : h('div', { class: 'row', style: { gap: '8px' } },
      h('button', { class: 'btn primary', onclick: async () => { if (await save()) done(); } }, 'Save AI settings'),
      h('button', { class: 'btn', onclick: async (e) => { const btn = e.currentTarget; btn.disabled = true; if (await save()) { const r = await guard(() => post('/settings/ai-test')); if (r) toast(r.message); done(); } else btn.disabled = false; } }, 'Save and test'),
      remove));
}

async function connect({ redraw }) {
  const off = !isOwner(), s = await get('/settings');
  const root = (state.ws?.public_base_url || location.origin).replace(/\/+$/, '');
  const url = (what) => `${root}/ingest/${s.ingest_token}/${state.ws?.id}/${what}`;
  const ai = aiGroup(s, off, redraw);
  return h('div', { class: 'col gap-lg' },
    group('Connected accounts', 'Social networks are connected on the Accounts screen.', h('div', { class: 'row' }, state.accounts.slice(0, 8).map((a) => netTile(a.network, 32)), h('a', { class: 'btn sm', href: '#/accounts' }, 'Manage accounts'))),
    group('Webhooks', 'Zapier, Make, n8n or your own script can send messages and post results here, so the Inbox and Analytics fill themselves.',
      s.ingest_token ? [copyRow('Send messages to', url('inbox')), copyRow('Send post results to', url('metrics')),
        h('details', { class: 'guide' }, h('summary', 'Example of what to send'), h('pre', { class: 'code' }, `POST inbox\n{ "account": "Instagram", "kind": "comment", "author": "Maya Chen",\n  "author_handle": "maya_c", "body": "Where can I buy?", "external_id": "17895…" }\n\nPOST metrics\n{ "post_id": 42, "account": "Instagram", "impressions": 4200,\n  "likes": 210, "comments": 18, "shares": 9, "saves": 30, "clicks": 44 }`)),
        h('div', { class: 'row' }, h('span', { class: 'hint grow' }, 'Keep these private: anyone with them can add messages to this workspace.'), h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmBox('Make new addresses? The old ones stop working.', 'Make new addresses')) { await guard(() => post('/settings/rotate-token'), 'New addresses created'); redraw(); } } }, 'Replace addresses'))]
        : h('div', { class: 'note' }, 'Only owners can see these addresses.')),
    ai,
    group('Background refresh', null, toggle('Check feeds and monitors every hour', 'Only while PostAcross is running.', s.auto_refresh, (v) => guard(() => put('/settings', { auto_refresh: v }), v ? 'Hourly refresh on' : 'Hourly refresh off'), off)));
}

function appearance({ redraw }) {
  let now = ''; try { now = localStorage.getItem('pf_theme') || ''; } catch { /* ignore */ }
  const choose = (t) => {
    if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
    try { t ? localStorage.setItem('pf_theme', t) : localStorage.removeItem('pf_theme'); } catch { /* ignore */ }
    redraw();
  };
  return group('Theme', 'Applies to this browser only.', h('div', { class: 'themes' }, [['', 'Match my device'], ['light', 'Light'], ['dark', 'Dark']].map(([k, l]) =>
    h('button', { class: 'theme', 'aria-pressed': String(now === k), onclick: () => choose(k) }, h('span', { class: 'mini ' + (k || 'auto'), 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), l))));
}

function data() {
  const off = !isOwner();
  return h('div', { class: 'col gap-lg' },
    group('Backup', 'One file with this workspace’s posts, inbox, contacts and settings. Account tokens are never included. To back up media as well, copy the data folder while PostAcross is stopped.',
      h('button', { class: 'btn', disabled: off, onclick: async () => { const d = await guard(() => get('/export')); if (d) download(`postacross-${state.ws.name.replace(/\W+/g, '-')}.json`, JSON.stringify(d, null, 2), 'application/json'); } }, icon('file'), 'Download backup')),
    group('Sample workspace', 'A demo brand with practice accounts and generated results, all labelled as sample data.',
      h('button', { class: 'btn', disabled: off, onclick: async () => { const r = await guard(() => post('/seed/sample')); if (r) { localStorage.setItem('pf_ws', r.workspace.id); location.hash = '#/dashboard'; location.reload(); } } }, 'Load sample workspace')),
    group('About PostAcross', 'Copyright © 2026 Jayworks Consulting. Free software under the GNU Affero General Public License, version 3, with no warranty.',
      state.boot.source ? h('a', { class: 'btn sm', href: state.boot.source, target: '_blank', rel: 'noopener' }, 'Get the source code') : null),
    h('section', { class: 'card set-group danger-zone' }, h('div', { class: 'set-head' }, h('h2', 'Delete this workspace'), h('p', { class: 'muted' }, 'Removes its posts, inbox, contacts and history for good. Download a backup first.')),
      h('button', { class: 'btn danger', disabled: off || !state.ws, onclick: async () => {
        const typed = await promptBox('Delete workspace', { label: `Type “${state.ws.name}” to confirm`, hint: 'This cannot be undone.', ok: 'Delete for good' });
        if (typed === null) return;
        if (typed.trim() !== state.ws.name) return toast('The name did not match. Nothing was deleted.', true);
        if (await guard(() => del('/workspaces/' + state.ws.id, { confirm: 'delete' }))) { localStorage.removeItem('pf_ws'); location.hash = '#/dashboard'; location.reload(); }
      } }, 'Delete workspace')));
}
