import { h, state, get, post, put, del, mount, empty, guard, toast, modal, menu, field, sel, netTile, netInfo, avatar, ago, confirmBox, basis, fmtDateTime, fmtNum, icon } from '../ui.js';
import { pickTemplate } from './_wa.js';

const STEPS = {
  reply_comment: ['Reply publicly', 'compose', 'Answers under their comment'], send_dm: ['Send a message', 'send', 'A private message to them'], ask: ['Ask a question', 'inbox', 'Waits for the answer and saves it'],
  tag: ['Add a tag', 'flag', 'Label them so you can find them later'], lead: ['Mark as a lead', 'star', 'Adds them to your leads'], assign: ['Hand to a teammate', 'approve', 'Puts the conversation on their list'],
};
const TRIGGERS = { comment: ['Someone comments', 'compose'], dm: ['Someone sends a message', 'inbox'], mention: ['Someone mentions you', 'star'] };
const TEMPLATES = [
  { id: 'link', title: 'Send a link when they comment', text: 'They comment LINK or PRICE, you reply and message them the details.', ico: 'link', flow: { name: 'Comment for the link', trigger: 'comment', keywords: ['link', 'price'], steps: [{ type: 'reply_comment', text: 'Thanks {{first_name}}! Sending it to you now.' }, { type: 'send_dm', text: 'Hi {{first_name}}, here it is: https://example.com' }] } },
  { id: 'email', title: 'Collect email addresses', text: 'Offer something useful, ask for their email and save them as a lead.', ico: 'star', flow: { name: 'Collect emails', trigger: 'comment', keywords: ['guide'], steps: [{ type: 'send_dm', text: 'Hi {{first_name}}! I can send you the guide.' }, { type: 'ask', field: 'email', text: 'What email should I send it to?' }, { type: 'send_dm', text: 'Thank you! It is on its way to {{email}}.' }, { type: 'lead' }] } },
  { id: 'hello', title: 'Answer messages out of hours', text: 'Let people know you have their message and when to expect a reply.', ico: 'clock', flow: { name: 'We got your message', trigger: 'dm', keywords: [], steps: [{ type: 'send_dm', text: 'Hi {{first_name}}, thanks for your message. We will reply within one working day.' }] } },
  { id: 'thanks', title: 'Thank people who mention you', text: 'Say thank you and tag them as a fan.', ico: 'bolt', flow: { name: 'Thank a mention', trigger: 'mention', keywords: [], steps: [{ type: 'reply_comment', text: 'Thank you for the mention, {{first_name}}!' }, { type: 'tag', tag: 'fan' }] } },
];
const BLANK = { name: '', trigger: 'comment', account_id: null, keywords: [], match_mode: 'any', once_per_contact: 1, active: 1, steps: [{ type: 'send_dm', text: 'Hi {{first_name}}, ' }] };
const clone = (x) => JSON.parse(JSON.stringify(x));
const drafts = new Map(); // unsaved edits, so leaving the screen does not lose them
const canEdit = () => ['owner', 'editor'].includes(state.member?.role);

export default async function render(root, ctx) {
  if (ctx.params[0]) return builder(root, ctx);
  let tab = ['flows', 'channels', 'leads', 'broadcast'].includes(ctx.query.tab) ? ctx.query.tab : 'flows';
  const host = h('div'), tabHost = h('div'), stats = h('div');
  async function draw() {
    mount(tabHost, h('div', { class: 'tabs', role: 'tablist' }, [['flows', 'Flows'], ['channels', 'Where it works'], ['leads', 'Leads and contacts'], ['broadcast', 'Broadcast']].map(([k, l]) => h('button', { role: 'tab', 'aria-selected': String(tab === k), onclick: () => { tab = k; history.replaceState(null, '', '#/automations?tab=' + k); draw(); } }, l))));
    mount(host, await { flows, channels, leads, broadcast }[tab](draw, stats));
  }
  mount(root, h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', 'Automations'), h('p', 'Reply to keywords instantly, follow up by message and collect leads.')),
    canEdit() ? h('a', { class: 'btn primary', href: '#/automations/new' }, icon('plus'), 'New automation') : null), stats, tabHost, host);
  await draw();
}

// ---------- the list ----------
const chip = (ico, text, cls = '') => h('span', { class: 'flow-chip ' + cls }, icon(ico, 14), text);
const flowLine = (a) => h('div', { class: 'flow-line' }, chip(TRIGGERS[a.trigger]?.[1] || 'bolt', a.keywords.length ? a.keywords.slice(0, 3).join(', ') + (a.keywords.length > 3 ? '…' : '') : 'any message', 'start'),
  a.steps.slice(0, 4).map((s) => [h('span', { class: 'flow-arrow', 'aria-hidden': 'true' }, icon('arrow', 12)), chip(STEPS[s.type]?.[1] || 'bolt', STEPS[s.type]?.[0] || s.type)]), a.steps.length > 4 ? h('span', { class: 'small muted' }, `+${a.steps.length - 4} more`) : null);

async function flows(redo, stats) {
  const [list, contacts, chans] = await Promise.all([get('/r/automations'), get('/r/contacts', { lead: 1 }), get('/channels')]);
  const stat = (v, l) => h('div', { class: 'card kpi' }, h('b', fmtNum(v)), h('span', l));
  mount(stats, list.length ? h('div', { class: 'grid g3 stats-row' }, stat(list.filter((a) => a.active).length, 'Flows switched on'), stat(list.reduce((s, a) => s + a.runs, 0), 'Times they have run'), stat(contacts.length, 'Leads collected')) : null);
  const templates = h('div', {}, h('h2', { class: 'sec-h' }, list.length ? 'Start from a template' : 'Choose a starting point'),
    h('div', { class: 'tpl-grid' }, TEMPLATES.map((t) => h('a', { class: 'tpl', href: '#/automations/new?template=' + t.id }, h('span', { class: 'ico' }, icon(t.ico)), h('b', t.title), h('span', { class: 'small muted' }, t.text)))));
  return h('div', {},
    chans.some((c) => c.on) ? null : h('div', { class: 'note', style: { marginBottom: '14px' } }, 'Flows run on messages you add yourself or send in. To have comments and messages collected and answered for you, ', h('a', { href: '#/automations?tab=channels' }, 'switch on your accounts'), '.'),
    list.length ? h('div', { class: 'col', style: { marginBottom: '22px' } }, list.map((a) => {
      const acc = state.accounts.find((x) => x.id === a.account_id);
      return h('article', { class: 'card auto' + (a.active ? '' : ' off') },
        h('div', { class: 'row', style: { flexWrap: 'nowrap', gap: '12px' } }, acc ? netTile(acc.network, 36) : h('span', { class: 'any-tile' }, icon('bolt')),
          h('div', { class: 'grow' }, h('a', { class: 'auto-name truncate', href: '#/automations/' + a.id }, a.name), h('div', { class: 'small muted truncate' }, `${TRIGGERS[a.trigger]?.[0]} · ${acc ? acc.name : 'any account'} · ran ${fmtNum(a.runs)} time${a.runs === 1 ? '' : 's'}`)),
          canEdit() ? h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: !!a.active, 'aria-label': `${a.name} on or off`, onchange: async (e) => { if (await guard(() => put('/r/automations/' + a.id, { active: e.target.checked }), e.target.checked ? 'Switched on' : 'Switched off')) { drafts.delete(a.id); redo(); } } }) : null,
          h('button', { class: 'btn ghost sm icon', 'aria-label': `Actions for ${a.name}`, 'aria-haspopup': 'menu', onclick: (e) => menu(e.currentTarget, [
            { label: 'Open', icon: 'compose', run: () => { location.hash = '#/automations/' + a.id; } }, { label: 'History', icon: 'clock', run: () => history_(a) },
            canEdit() ? { label: 'Duplicate', icon: 'file', run: async () => { if (await guard(() => post('/r/automations', { ...a, name: a.name + ' (copy)', active: false }), 'Duplicated, switched off')) redo(); } } : null,
            canEdit() ? { label: 'Delete', icon: 'close', danger: true, run: async () => { if (await confirmBox('Delete this automation and its history?', 'Delete') && await guard(() => del('/r/automations/' + a.id), 'Deleted')) { drafts.delete(a.id); redo(); } } } : null]) }, icon('more'))),
        flowLine(a));
    })) : null,
    canEdit() ? templates : list.length ? null : empty('No automations yet', null, null, 'bolt'));
}
async function history_(a) {
  const r = await get(`/automations/${a.id}/runs`);
  modal(`History: ${a.name}`, r.length ? h('div', { class: 'scroll-x' }, h('table', { class: 'table' }, h('thead', h('tr', h('th', 'When'), h('th', 'Contact'), h('th', 'Status'))), h('tbody', r.map((x) => h('tr', h('td', fmtDateTime(x.at)), h('td', x.contact_name || '—'), h('td', h('span', { class: 'badge ' + (x.status === 'waiting' ? 'warn' : 'good') }, x.status === 'waiting' ? 'waiting for answer' : 'done'))))))) : empty('It has not run yet', null, null, 'clock'), { wide: true });
}

// ---------- where it works ----------
const CAN = { comment: 'Comments', mention: 'Mentions', dm: 'Messages' };
async function channels(redo, stats) {
  mount(stats);
  const list = await get('/channels');
  const owner = state.member?.role === 'owner';
  const card = (c) => {
    const signIn = ['facebook_page', 'instagram', 'x', 'linkedin_page'].includes(c.adapter);
    return h('article', { class: 'card channel' },
      h('div', { class: 'row', style: { flexWrap: 'nowrap', gap: '12px' } }, netTile(c.network, 36),
        h('div', { class: 'grow' }, h('b', { class: 'truncate', style: { display: 'block' } }, c.name), h('div', { class: 'small muted' }, netInfo(c.network).label || c.network)),
        c.mode === 'direct' ? h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: c.on, disabled: !owner, 'aria-label': `Collect and reply automatically on ${c.name}`, onchange: async (e) => {
          const on = e.target.checked;
          if (on && !(await confirmBox(`Switch on auto-replies for ${c.name}? PostAcross will check for new comments and messages and your switched-on flows will answer them without asking you first. Older ones are left alone.`, 'Switch on', 'primary'))) { e.target.checked = false; return; }
          if (await guard(() => put(`/accounts/${c.id}/collect`, { on }), on ? 'Switched on' : 'Switched off')) redo();
        } }) : h('span', { class: 'badge' + (c.mode === 'webhook' ? ' info' : '') }, c.mode === 'webhook' ? 'Through webhook' : 'Not available')),
      c.mode === 'direct' ? h('div', { class: 'row', style: { gap: '6px', marginTop: '10px' } }, c.can.map((k) => h('span', { class: 'badge good' }, CAN[k]))) : null,
      h('p', { class: 'small muted', style: { margin: '8px 0 0' } }, c.note),
      c.on && signIn && c.scopes.length && (c.error || !c.checked_at) ? h('div', { class: 'note warn', style: { marginTop: '10px' } }, h('b', 'One more step: '), `allow these permissions in your developer app, then press Reconnect in `, h('a', { href: '#/accounts' }, 'Accounts'), ': ', h('code', {}, c.scopes.join(', '))) : null,
      c.on ? h('div', { class: 'row between', style: { marginTop: '10px', gap: '8px' } }, h('span', { class: 'small ' + (c.error ? 'bad-text' : 'muted'), style: { minWidth: 0, overflowWrap: 'anywhere' } }, c.error || (c.checked_at ? 'Checked ' + ago(c.checked_at) : 'Waiting for the first check')),
        owner ? h('button', { class: 'btn sm', onclick: async (e) => { e.target.disabled = true; const r = await guard(() => post(`/accounts/${c.id}/collect`)); if (r) toast(r.error || `${r.added} new`, !!r.error); redo(); } }, 'Check now') : null) : null);
  };
  if (!list.length) return empty('Add an account first', null, h('a', { class: 'btn primary', href: '#/accounts?add=1' }, 'Add account'), 'bolt');
  return h('div', {}, owner ? null : h('div', { class: 'note', style: { marginBottom: '14px' } }, 'Only the workspace owner can switch these on or off.'),
    h('div', { class: 'acct-grid' }, list.map(card)),
    basis('PostAcross can only reply while it is running on this computer. It sends at most 60 automatic messages per account per hour. Each network’s own rules on automated messages apply to you.'));
}

// ---------- the builder ----------
async function builder(root, ctx) {
  const id = ctx.params[0] === 'new' ? null : +ctx.params[0];
  const saved = id ? (await get('/r/automations')).find((a) => a.id === id) : null;
  const chans = await get('/channels');
  if (id && !saved) return mount(root, empty('That automation no longer exists', null, h('a', { class: 'btn', href: '#/automations' }, 'Back to automations'), 'bolt'));
  const template = TEMPLATES.find((t) => t.id === ctx.query.template);
  const key = id || 'new:' + (template?.id || '');
  const original = clone(saved || { ...BLANK, ...(template ? clone(template.flow) : {}) });
  const D = drafts.get(key) || clone(original);
  const readOnly = !canEdit();
  let seq = 0, timer, sampleText = D.keywords[0] ? D.keywords[0].toUpperCase() + ' please' : 'Hello there';

  const flow = h('div', { class: 'flow' }), phone = h('div', { class: 'phone-screen', 'aria-live': 'polite' }), warn = h('div'), bar = h('div');
  const changed = () => JSON.stringify(D) !== JSON.stringify(original);
  const touch = () => { drafts.set(key, D); drawBar(); drawWarnings(); clearTimeout(timer); timer = setTimeout(preview, 250); };

  async function preview() {
    if (readOnly) return mount(phone, h('div', { class: 'note' }, 'Trying a message needs an owner or editor.'));
    const n = ++seq;
    const r = await post('/automations/test', { automation: D, sample: { body: sampleText, kind: D.trigger } }).catch(() => null);
    if (n !== seq || !r) return;
    mount(phone, h('div', { class: 'bubble' }, sampleText),
      !r.matched ? h('div', { class: 'note warn' }, 'This message would not start the flow.')
        : [r.log.map((l) => (['reply_comment', 'send_dm', 'ask'].includes(l.type) ? h('div', { class: 'msg-out' }, h('div', { class: 'bubble me' }, l.text || h('span', { class: 'muted' }, '(empty message)')), h('div', { class: 'meta' }, l.type === 'reply_comment' ? 'public reply' : 'private message')) : h('div', { class: 'sys' }, `${STEPS[l.type]?.[0]}${l.text ? ': ' + l.text : ''}`))),
          r.waiting ? h('div', { class: 'sys' }, `Waits for their ${r.waiting.field || 'answer'}, then carries on.`) : null]);
  }
  function drawWarnings() {
    const list = D.account_id ? state.accounts.filter((a) => a.id === D.account_id) : state.accounts.filter((a) => a.active);
    const sendsDm = D.steps.some((s) => ['send_dm', 'ask'].includes(s.type)), replies = D.steps.some((s) => s.type === 'reply_comment');
    const able = (a, kind) => { const c = chans.find((x) => x.id === a.id); return c?.on ? kind === 'reply' || c.can.includes('dm') : state.boot.adapters[a.adapter]?.[kind]; };
    const cant = list.filter((a) => (sendsDm && !able(a, 'dm')) || (replies && !able(a, 'reply')));
    mount(warn, cant.length ? h('div', { class: 'note warn' }, `PostAcross can’t send ${sendsDm ? 'messages' : 'replies'} from ${cant.map((a) => a.name).join(', ')}. Those are saved in the Inbox for you to send by hand.`) : null);
  }
  function drawBar() {
    if (readOnly) return mount(bar);
    mount(bar, changed() || !id ? h('div', { class: 'savebar' }, h('span', { class: 'grow' }, id ? 'You have unsaved changes.' : 'Not saved yet.'),
      h('button', { class: 'btn ghost', onclick: () => { drafts.delete(key); if (id) builder(root, ctx); else location.hash = '#/automations'; } }, id ? 'Discard' : 'Cancel'),
      h('button', { class: 'btn primary', onclick: save }, id ? 'Save changes' : 'Create automation')) : null);
  }
  async function save() {
    if (!D.name.trim()) { toast('Give the automation a name first', true); return root.querySelector('.auto-title')?.focus(); }
    if (!D.steps.length) return toast('Add at least one step', true);
    const empty_ = D.steps.findIndex((s) => (['reply_comment', 'send_dm', 'ask'].includes(s.type) && !String(s.text || '').trim()) || (s.type === 'tag' && !String(s.tag || '').trim()) || (s.type === 'assign' && !s.member_id));
    if (empty_ >= 0) return toast(`Step ${empty_ + 1} is not finished`, true);
    const r = await guard(() => (id ? put('/r/automations/' + id, D) : post('/r/automations', D)), id ? 'Saved' : 'Automation created and switched on');
    if (!r) return;
    drafts.delete(key);
    if (id) builder(root, ctx); else location.hash = '#/automations';
  }

  const addButton = (at) => (readOnly ? h('div', { class: 'joint' }) : h('div', { class: 'joint' }, h('button', { class: 'add-step', 'aria-label': 'Add a step here', title: 'Add a step', onclick: (e) => menu(e.currentTarget, Object.entries(STEPS).filter(([k]) => k !== 'reply_comment' || D.trigger !== 'dm').map(([k, [l, ico]]) => ({ label: l, icon: ico, run: () => { D.steps.splice(at, 0, { type: k, ...(k === 'ask' ? { field: 'email', text: 'What is your email?' } : ['send_dm', 'reply_comment'].includes(k) ? { text: '' } : {}) }); drawFlow(); touch(); } }))) }, icon('plus', 14))));
  const message = (s) => {
    const ta = h('textarea', { rows: 2, 'aria-label': 'Message', disabled: readOnly, placeholder: 'Write the message…', oninput: (e) => { s.text = e.target.value; touch(); } });
    ta.value = s.text || '';
    const put_ = (v) => { ta.setRangeText(v, ta.selectionStart, ta.selectionEnd, 'end'); s.text = ta.value; ta.focus(); touch(); };
    return [ta, readOnly ? null : h('div', { class: 'row', style: { gap: '5px', marginTop: '6px' } }, h('span', { class: 'small muted' }, 'Insert:'), [['First name', '{{first_name}}'], ['Handle', '{{handle}}'], ['Email', '{{email}}']].map(([l, v]) => h('button', { class: 'perm', onclick: () => put_(v) }, l)))];
  };
  function stepCard(s, i) {
    const [title, ico, hint] = STEPS[s.type];
    const move = (d) => { [D.steps[i], D.steps[i + d]] = [D.steps[i + d], D.steps[i]]; drawFlow(); touch(); };
    return h('div', { class: 'node' }, h('div', { class: 'node-h' }, h('span', { class: 'node-ico' }, icon(ico)), h('div', { class: 'grow' }, h('b', `${i + 1}. ${title}`), h('div', { class: 'small muted' }, hint)),
      readOnly ? null : h('button', { class: 'btn ghost sm icon', 'aria-label': `Actions for step ${i + 1}`, 'aria-haspopup': 'menu', onclick: (e) => menu(e.currentTarget, [i > 0 ? { label: 'Move up', icon: 'upload', run: () => move(-1) } : null, i < D.steps.length - 1 ? { label: 'Move down', icon: 'arrow', run: () => move(1) } : null, { label: 'Remove', icon: 'close', danger: true, run: () => { D.steps.splice(i, 1); drawFlow(); touch(); } }]) }, icon('more'))),
      ['reply_comment', 'send_dm', 'ask'].includes(s.type) ? message(s) : null,
      s.type === 'ask' ? h('div', { style: { marginTop: '8px' } }, sel([['email', 'Save the answer as their email'], ['phone', 'Save it as their phone number'], ['answer', 'Save it as a note']], s.field || 'email', (v) => { s.field = v; touch(); }, { 'aria-label': 'Save answer as', disabled: readOnly })) : null,
      s.type === 'tag' ? h('input', { type: 'text', value: s.tag || '', placeholder: 'e.g. wants-offer', 'aria-label': 'Tag', disabled: readOnly, oninput: (e) => { s.tag = e.target.value; touch(); } }) : null,
      s.type === 'assign' ? sel([['', 'Choose a teammate…'], ...state.boot.members.filter((m) => m.role !== 'viewer').map((m) => [m.id, m.name])], s.member_id || '', (v) => { s.member_id = v; touch(); }, { 'aria-label': 'Teammate', disabled: readOnly }) : null);
  }
  function triggerCard() {
    const words = h('div', { class: 'words' });
    const drawWords = () => mount(words, D.keywords.map((k) => h('span', { class: 'word' }, k, readOnly ? null : h('button', { 'aria-label': `Remove ${k}`, onclick: () => { D.keywords = D.keywords.filter((x) => x !== k); drawWords(); touch(); } }, icon('close', 12)))), readOnly ? null : input);
    const addWords = (v) => { const next = v.split(',').map((x) => x.trim()).filter((x) => x && !D.keywords.includes(x)); if (next.length) { D.keywords = [...D.keywords, ...next]; if (D.keywords.length === next.length) { sampleText = next[0].toUpperCase() + ' please'; sample.value = sampleText; } drawWords(); touch(); input.focus(); } };
    const input = h('input', { type: 'text', class: 'word-in', placeholder: D.keywords.length ? 'Add another' : 'Type a word and press Enter', 'aria-label': 'Add a keyword',
      onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ',') && e.target.value.trim()) { e.preventDefault(); const v = e.target.value; e.target.value = ''; addWords(v); } if (e.key === 'Backspace' && !e.target.value && D.keywords.length) { D.keywords = D.keywords.slice(0, -1); drawWords(); touch(); input.focus(); } },
      onblur: (e) => { const v = e.target.value; if (v.trim()) { e.target.value = ''; addWords(v); } } });
    drawWords();
    return h('div', { class: 'node start' }, h('div', { class: 'node-h' }, h('span', { class: 'node-ico' }, icon('bolt')), h('div', { class: 'grow' }, h('b', 'When'), h('div', { class: 'small muted' }, 'What starts this flow'))),
      h('div', { class: 'grid g2', style: { gap: '10px', marginBottom: '10px' } },
        sel(Object.entries(TRIGGERS).map(([k, v]) => [k, v[0]]), D.trigger, (v) => { D.trigger = v; drawFlow(); touch(); }, { 'aria-label': 'Trigger', disabled: readOnly }),
        sel([['', 'On any account'], ...state.accounts.map((a) => [a.id, `On ${a.name}`])], D.account_id || '', (v) => { D.account_id = v ? +v : null; touch(); }, { 'aria-label': 'Account', disabled: readOnly })),
      h('div', { class: 'lbl', style: { marginBottom: '6px' } }, 'Containing these words'), words,
      h('div', { class: 'row', style: { marginTop: '8px', gap: '10px' } }, h('div', { style: { width: '210px' } }, sel([['any', 'Any one of them'], ['all', 'All of them'], ['exact', 'The exact message']], D.match_mode, (v) => { D.match_mode = v; touch(); }, { 'aria-label': 'Matching', disabled: readOnly })), h('span', { class: 'hint grow' }, D.keywords.length ? 'Whole words only: “price” does not match “priceless”.' : 'No words means every message starts it.')),
      h('label', { class: 'check', style: { marginTop: '10px' } }, h('input', { type: 'checkbox', checked: !!D.once_per_contact, disabled: readOnly, onchange: (e) => { D.once_per_contact = e.target.checked ? 1 : 0; touch(); } }), 'Only once for each person'));
  }
  function drawFlow() {
    mount(flow, triggerCard(), D.steps.map((s, i) => [addButton(i), stepCard(s, i)]), addButton(D.steps.length), h('div', { class: 'end' }, 'End of flow'));
  }
  const sample = h('input', { type: 'text', value: sampleText, 'aria-label': 'Try a message', oninput: (e) => { sampleText = e.target.value; clearTimeout(timer); timer = setTimeout(preview, 250); } });

  mount(root,
    h('div', { class: 'row', style: { marginBottom: '16px', gap: '10px', flexWrap: 'nowrap' } }, h('a', { class: 'btn ghost icon', href: '#/automations', 'aria-label': 'Back to automations' }, h('span', { class: 'flip' }, icon('arrow'))),
      h('input', { type: 'text', class: 'auto-title', value: D.name, placeholder: 'Name this automation', 'aria-label': 'Name', disabled: readOnly, oninput: (e) => { D.name = e.target.value; drafts.set(key, D); drawBar(); } }),
      id && saved.runs ? h('button', { class: 'btn sm', onclick: () => history_(saved) }, icon('clock'), 'History') : null),
    h('div', { class: 'build' }, h('div', {}, warn, flow, bar),
      h('aside', { class: 'build-side' }, h('div', { class: 'lbl', style: { marginBottom: '6px' } }, 'Try a message'), sample, h('div', { class: 'phone-frame' }, phone), h('p', { class: 'hint', style: { textAlign: 'center' } }, 'A test only. Nothing is sent or saved.'))));
  drawFlow(); drawBar(); drawWarnings(); preview();
}

// ---------- leads ----------
async function leads(redo, stats) {
  mount(stats);
  const all = await get('/r/contacts');
  let onlyLeads = all.some((c) => c.lead), q = '';
  const host = h('div');
  const table = () => {
    const rows = all.filter((c) => (!onlyLeads || c.lead) && (!q || `${c.name} ${c.handle} ${c.email}`.toLowerCase().includes(q)));
    mount(host, rows.length ? h('div', { class: 'scroll-x' }, h('table', { class: 'table' }, h('thead', h('tr', h('th', 'Person'), h('th', 'Email'), h('th', 'Tags'), h('th', 'Added'))),
      h('tbody', rows.slice(0, 200).map((c) => h('tr', { class: 'click', tabindex: '0', onclick: () => contact(c.id, redo), onkeydown: (e) => { if (e.key === 'Enter') contact(c.id, redo); } },
        h('td', {}, h('div', { class: 'row', style: { flexWrap: 'nowrap', gap: '10px' } }, avatar(c.name, netInfo(c.network).color, 32), h('div', {}, h('b', c.name), h('div', { class: 'small muted' }, `${c.handle ? '@' + c.handle + ' · ' : ''}${netInfo(c.network).label || ''}`)))),
        h('td', c.email || '—'), h('td', {}, c.lead ? h('span', { class: 'badge good', style: { marginRight: '4px' } }, 'lead') : null, c.tags.map((t) => h('span', { class: 'badge info', style: { marginRight: '4px' } }, t))), h('td', { class: 'nowrap muted' }, ago(c.created_at))))))) : empty(q ? 'No one matches' : 'No leads yet', q ? null : 'Leads appear when a flow collects an email, or when you mark someone as a lead.', null, 'star'));
  };
  table();
  return h('div', { class: 'card' }, h('div', { class: 'row', style: { marginBottom: '12px', gap: '10px' } },
    h('div', { class: 'seg' }, [['leads', 'Leads'], ['all', 'Everyone']].map(([k, l]) => h('button', { 'aria-pressed': String((k === 'leads') === onlyLeads), onclick: (e) => { onlyLeads = k === 'leads'; [...e.target.parentNode.children].forEach((b) => b.setAttribute('aria-pressed', String(b === e.target))); table(); } }, l))),
    h('div', { class: 'grow', style: { minWidth: '160px' } }, h('input', { type: 'search', placeholder: 'Search people…', 'aria-label': 'Search people', oninput: (e) => { q = e.target.value.toLowerCase(); table(); } })),
    h('a', { class: 'btn sm', href: '/api/leads.csv' }, icon('upload'), 'Export leads'), h('a', { class: 'btn sm ghost', href: '/api/contacts.csv' }, 'Export everyone')), host);
}
async function contact(id, redo) {
  const c = await get('/contacts/' + id);
  modal(c.name, h('div', {}, h('div', { class: 'small muted' }, `@${c.handle} · ${netInfo(c.network).label || c.network}`), c.email ? h('p', {}, 'Email: ', c.email) : null, c.phone ? h('p', {}, 'Phone: ', c.phone) : null,
    h('div', { class: 'row' }, c.tags.map((t) => h('span', { class: 'badge info' }, t))), h('h3', { style: { margin: '14px 0 6px' } }, 'Messages from them'), c.items.length ? h('div', { class: 'list' }, c.items.map((i) => h('div', {}, h('div', { class: 'small muted' }, ago(i.received_at)), h('div', i.body)))) : h('div', { class: 'muted small' }, 'None.')),
    { actions: canEdit() ? [{ label: c.lead ? 'Remove lead flag' : 'Mark as lead', run: async () => { if (await guard(() => put('/r/contacts/' + id, { lead: c.lead ? 0 : 1 }))) redo(); } }, { label: 'Close', kind: 'primary' }] : [] });
}

// ---------- broadcast ----------
async function broadcast(redo, stats) {
  mount(stats);
  const [past, contacts] = await Promise.all([get('/broadcasts'), get('/r/contacts')]);
  if (!state.accounts.length) return empty('Add an account first', null, h('a', { class: 'btn primary', href: '#/accounts?add=1' }, 'Add account'), 'send');
  let accId = state.accounts[0].id, tag = '', text = '', tpl = null;
  const tags = [...new Set(contacts.flatMap((c) => c.tags))];
  const audience = h('div'), phone = h('div', { class: 'phone-screen' }), send = h('button', { class: 'btn primary' }, icon('send'), 'Review and send');
  const group = () => { const a = state.accounts.find((x) => x.id === accId); return { a, people: contacts.filter((c) => c.network === a.network && (!tag || c.tags.includes(tag))) }; };
  const draw = () => {
    const { a, people } = group(), direct = !!state.boot.adapters[a.adapter]?.dm, wa = a.adapter === 'whatsapp';
    msgBox.hidden = wa; tplBox.hidden = !wa;
    tplName.textContent = tpl ? `${tpl.name} (${tpl.language})` : 'No template chosen';
    if (!wa) tpl = tpl && null;
    mount(audience, h('div', { class: 'note ' + (people.length ? direct ? '' : 'warn' : 'warn') }, h('b', `${people.length} ${people.length === 1 ? 'person' : 'people'}`), ` will get this. ${!people.length ? 'Nobody on this network matches yet.' : direct ? '' : 'PostAcross can’t send from this account, so they are counted to send by hand.'}`));
    mount(phone, wa ? (tpl ? h('div', { class: 'msg-out' }, h('div', { class: 'bubble me', style: { whiteSpace: 'pre-wrap' } }, tpl.text.replace(/\{\{(\d+)\}\}/g, (_, i) => tpl.params[i - 1] || ''))) : h('div', { class: 'sys' }, 'Choose a template to see it here.')) : text ? h('div', { class: 'msg-out' }, h('div', { class: 'bubble me' }, text.replace(/\{\{\s*first_name\s*\}\}/g, people[0]?.name.split(' ')[0] || 'Sam').replace(/\{\{\s*name\s*\}\}/g, people[0]?.name || 'Sam').replace(/\{\{\s*handle\s*\}\}/g, people[0]?.handle || 'sam'))) : h('div', { class: 'sys' }, 'Your message appears here.'));
    send.disabled = !canEdit() || !people.length || (wa ? !tpl : !text.trim());
  };
  send.addEventListener('click', async () => {
    const { a, people } = group();
    if (send.disabled) return;
    if (!(await confirmBox(`Send this to ${people.length} ${people.length === 1 ? 'person' : 'people'} from ${a.name}? It cannot be unsent.`, 'Send', 'primary'))) return;
    send.disabled = true;
    const r = await guard(() => post('/broadcast', { account_id: accId, tag, ...(tpl ? { template: { name: tpl.name, language: tpl.language, params: tpl.params } } : { body: text }) }));
    if (r) { toast(`Sent ${r.sent}, failed ${r.failed}, to send by hand ${r.manual}`); redo(); } else draw();
  });
  const tplName = h('b'), msgBox = h('div'), tplBox = h('div');
  mount(tplBox, field('Message', h('div', { class: 'row' }, tplName, h('span', { class: 'right' }), h('button', { class: 'btn sm', onclick: () => pickTemplate(group().a, { title: 'Choose a template', ok: 'Use this', hint: '{{first_name}}, {{name}} or text', onPick: (t) => { tpl = t; draw(); } }) }, 'Choose template')), 'WhatsApp only lets you message people outside the last 24 hours with an approved template. Blanks can hold {{first_name}}, {{name}} or {{handle}}.'));
  const msg = h('textarea', { rows: 5, placeholder: 'Hi {{first_name}}, …', 'aria-label': 'Message', oninput: (e) => { text = e.target.value; draw(); } });
  draw();
  return h('div', {}, h('div', { class: 'build' },
    h('div', { class: 'col gap-lg' }, h('div', { class: 'card' }, h('div', { class: 'grid g2', style: { gap: '12px' } }, field('From', sel(state.accounts.map((a) => [a.id, a.name]), accId, (v) => { accId = +v; draw(); })), field('To', sel([['', 'Everyone on that network'], ...tags.map((t) => [t, 'Tagged: ' + t])], tag, (v) => { tag = v; draw(); }))),
      mount(msgBox, field('Message', msg, 'Use {{first_name}}, {{name}} or {{handle}}.')) || msgBox, tplBox, audience, h('div', { style: { marginTop: '12px' } }, send),
      basis('Only message people who have contacted you or agreed to hear from you. Networks limit when you may message someone, often within 24 hours of their last message.')),
      past.length ? h('div', { class: 'card' }, h('h2', 'Sent before'), h('div', { class: 'list' }, past.map((b) => h('div', {}, h('div', { class: 'small muted' }, ago(b.created_at)), h('div', { class: 'truncate' }, b.body), h('div', { class: 'small' }, `Sent ${b.sent} · failed ${b.failed} · by hand ${b.manual}`))))) : null),
    h('aside', { class: 'build-side' }, h('div', { class: 'lbl', style: { marginBottom: '6px' } }, 'Preview'), h('div', { class: 'phone-frame' }, phone))));
}
