import { h, state, get, post, put, mount, empty, guard, toast, modal, menu, field, sel, netTile, netInfo, ago, fmtDateTime, avatar, dur, icon, copy } from '../ui.js';
import { bumpBadges } from '../app.js';
import { pickTemplate } from './_wa.js';

const SENT = { positive: ['good', 'Sounds positive'], negative: ['bad', 'Sounds unhappy'], neutral: ['', 'Sounds neutral'] };
const KIND = { comment: 'Comment', dm: 'Message', mention: 'Mention', review: 'Review' };
const TABS = [['open', 'Open'], ['done', 'Done'], ['spam', 'Spam'], ['all', 'All']];
const drafts = new Map(); // unsent reply text per message, kept while the app is open

export default async function render(root) {
  const F = { status: 'open', kind: '', account_id: '', sentiment: '', assignee: '', q: '' };
  let items = [], selId = null, current = null, seq = 0, listSeq = 0;
  const picked = new Set();
  const canReply = ['owner', 'editor'].includes(state.member?.role);
  const snips = await get('/r/snippets', { kind: 'reply' });
  const members = state.boot.members.filter((m) => m.role !== 'viewer');

  const listHost = h('div', { class: 'ib-items' }), thread = h('section', { class: 'ib-thread', 'aria-label': 'Conversation' }), side = h('aside', { class: 'ib-side', 'aria-label': 'Contact' });
  const bulkHost = h('div'), tabHost = h('div', { class: 'seg' }), statsHost = h('span', { class: 'small muted' }), filterDot = h('i', { class: 'f-dot hidden' });
  const box = h('div', { class: 'ib' });

  // ---------- list ----------
  function drawTabs() {
    mount(tabHost, TABS.map(([k, l]) => h('button', { 'aria-pressed': String(F.status === k), onclick: () => { F.status = k; picked.clear(); drawTabs(); loadList(true); } }, l)));
  }
  async function loadList(selectFirst = false) {
    const n = ++listSeq;
    const r = await get('/inbox', F);
    if (n !== listSeq) return;
    items = r;
    [...picked].forEach((id) => { if (!items.some((m) => m.id === id)) picked.delete(id); });
    drawList();
    // On a wide screen, open the first message so the conversation pane is never blank.
    if (selectFirst && window.matchMedia('(min-width: 861px)').matches && !items.some((m) => m.id === selId)) open(items[0]?.id ?? null, false);
  }
  function drawList() {
    mount(listHost, items.length ? items.map((m) => h('div', { class: 'ib-row' + (m.id === selId ? ' on' : '') + (m.status === 'open' && !m.reply_count ? ' fresh' : '') },
      h('label', { class: 'ib-pick' }, h('input', { type: 'checkbox', checked: picked.has(m.id), disabled: !canReply, 'aria-label': `Select message from ${m.author}`, onchange: (e) => { e.target.checked ? picked.add(m.id) : picked.delete(m.id); drawBulk(); listHost.classList.toggle('picking', picked.size > 0); } }),
        h('span', { class: 'ib-av' }, avatar(m.author, netInfo(m.network).color, 38), m.network ? netTile(m.network, 16) : null)),
      h('button', { class: 'ib-open', 'aria-current': String(m.id === selId), onclick: () => open(m.id) },
        h('span', { class: 'row between', style: { flexWrap: 'nowrap' } }, h('b', { class: 'truncate' }, m.author), h('span', { class: 'small muted nowrap' }, ago(m.received_at))),
        h('span', { class: 'snip' }, m.body),
        h('span', { class: 'row tags' }, h('span', { class: 'small muted' }, KIND[m.kind]), m.sentiment === 'negative' ? h('span', { class: 'badge bad' }, 'unhappy') : null, m.reply_count ? h('span', { class: 'badge good' }, 'replied') : null, m.automated ? h('span', { class: 'badge info' }, 'auto') : null, m.assignee_name ? h('span', { class: 'badge' }, m.assignee_name) : null))))
      : F.q || F.kind || F.account_id || F.sentiment || F.assignee ? empty('No matches', 'Try a different search or clear the filters.', h('button', { class: 'btn sm', onclick: clearFilters }, 'Clear filters'), 'search')
        : F.status === 'open' ? empty('Inbox zero', 'Every message has been dealt with.', null, 'approve') : empty('Nothing here', null, null, 'inbox'));
    listHost.classList.toggle('picking', picked.size > 0);
    drawBulk();
  }
  function drawBulk() {
    mount(bulkHost, picked.size ? h('div', { class: 'ib-bulk' }, h('b', { class: 'small' }, `${picked.size} selected`), h('span', { class: 'right' }),
      h('button', { class: 'btn sm primary', onclick: () => bulk({ status: F.status === 'done' ? 'open' : 'done' }, F.status === 'done' ? 'Reopened' : 'Marked done') }, F.status === 'done' ? 'Reopen' : 'Done'),
      h('button', { class: 'btn sm', onclick: (e) => menu(e.currentTarget, [{ label: 'Assign to nobody', run: () => bulk({ assignee: null }, 'Unassigned') }, ...members.map((x) => ({ label: `Assign to ${x.name}`, run: () => bulk({ assignee: x.id }, 'Assigned') }))]) }, 'Assign'),
      h('button', { class: 'btn sm', onclick: () => bulk({ status: 'spam' }, 'Marked as spam') }, 'Spam'),
      h('button', { class: 'btn ghost sm icon', 'aria-label': 'Clear selection', onclick: () => { picked.clear(); drawList(); } }, icon('close'))) : null);
  }
  async function bulk(change, msg) {
    const ids = [...picked];
    if (!(await guard(() => post('/inbox/bulk', { ids, ...change })))) return;
    toast(`${msg}: ${ids.length}`); picked.clear(); await refreshAfter();
  }
  const clearFilters = () => { Object.assign(F, { kind: '', account_id: '', sentiment: '', assignee: '', q: '' }); search.value = ''; filterDot.classList.add('hidden'); loadList(true); };
  function filters() {
    const pick = (k, label, opts) => field(label, sel(opts, F[k], (v) => { F[k] = v; }, { 'aria-label': label }));
    const before = { ...F };
    modal('Filter messages', h('div', { class: 'grid g2', style: { gap: '12px' } },
      pick('kind', 'Type', [['', 'All types'], ...Object.entries(KIND)]), pick('account_id', 'Account', [['', 'All accounts'], ...state.accounts.map((a) => [a.id, a.name])]),
      pick('sentiment', 'Tone (estimated)', [['', 'Any tone'], ['negative', 'Unhappy'], ['neutral', 'Neutral'], ['positive', 'Positive']]), pick('assignee', 'Assigned to', [['', 'Anyone'], ['none', 'Nobody'], ...members.map((m) => [m.id, m.name])])),
      { actions: [{ label: 'Clear filters', kind: 'ghost', run: () => clearFilters() }, { label: 'Apply', kind: 'primary', run: () => { filterDot.classList.toggle('hidden', !(F.kind || F.account_id || F.sentiment || F.assignee)); loadList(true); } }], onClose: () => { if (JSON.stringify(before) !== JSON.stringify(F)) { filterDot.classList.toggle('hidden', !(F.kind || F.account_id || F.sentiment || F.assignee)); loadList(true); } } });
  }

  // ---------- conversation ----------
  async function open(id, byUser = true) {
    selId = id; drawList();
    box.classList.toggle('reading', !!id && byUser);
    box.classList.remove('details');
    const n = ++seq;
    if (!id) { current = null; mount(thread, empty('Nothing selected', 'Comments, messages, mentions and reviews from every account appear here.', null, 'inbox')); mount(side); return; }
    const m = await guard(() => get('/inbox/' + id));
    if (!m || n !== seq) return;
    current = m;
    drawThread(m); drawSide(m);
    listHost.querySelector('.ib-row.on')?.scrollIntoView({ block: 'nearest' });
  }
  const nextAfter = (id) => { const i = items.findIndex((m) => m.id === id); return (items[i + 1] || items[i - 1])?.id ?? null; };
  async function refreshAfter(moveFrom) {
    const next = moveFrom ? nextAfter(moveFrom) : selId;
    await loadList();
    bumpBadges(); stats();
    const target = items.some((m) => m.id === selId) && !moveFrom ? selId : items.some((m) => m.id === next) ? next : items[0]?.id ?? null;
    await open(target, box.classList.contains('reading'));
  }
  async function setStatus(m, status) {
    const was = m.status;
    if (!(await guard(() => put('/inbox/' + m.id, { status })))) return;
    toast({ done: 'Marked done', open: 'Reopened', spam: 'Marked as spam' }[status]);
    // Leave the list it no longer belongs to and move on to the next message.
    await refreshAfter(F.status !== 'all' && F.status === was && was !== status ? m.id : null);
  }

  function composer(m) {
    if (!canReply) return h('div', { class: 'ib-compose' }, h('div', { class: 'note' }, 'Your role can read the inbox but not reply.'));
    const via = m.kind === 'dm' ? 'dm' : 'reply';
    const account = state.accounts.find((a) => a.id === m.account_id);
    const adapter = state.boot.adapters[account?.adapter];
    const canSend = !!(via === 'dm' ? adapter?.dm : adapter?.reply);
    const first = (m.author || '').split(' ')[0];
    const ta = h('textarea', { rows: 2, placeholder: via === 'dm' ? `Message ${first}…` : `Reply to ${first}…`, 'aria-label': 'Reply' });
    ta.value = drafts.get(m.id) || '';
    const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(220, Math.max(62, ta.scrollHeight + 2)) + 'px'; };
    const send = h('button', { class: 'btn primary sm', disabled: !ta.value.trim() }, icon(canSend ? 'send' : 'check'), canSend ? 'Send' : 'Copy and mark replied');
    ta.addEventListener('input', () => { drafts.set(m.id, ta.value); send.disabled = !ta.value.trim(); grow(); });
    let busy = false;
    const go = async () => {
      if (busy || !ta.value.trim()) return;
      busy = true; send.disabled = true;
      if (!canSend) await copy(ta.value);
      const r = await guard(() => post(`/inbox/${m.id}/reply`, { text: ta.value, via }));
      busy = false; send.disabled = false;
      if (!r) return;
      if (r.status === 'failed') { toast('Not sent: ' + r.error, true); return open(m.id); }
      drafts.delete(m.id);
      toast(r.status === 'sent' ? (account?.adapter === 'sandbox' ? 'Practice reply recorded. Nothing was really sent.' : 'Reply sent') : 'Saved. Paste it on the network to send it.');
      await refreshAfter(F.status === 'open' ? m.id : null);
    };
    send.addEventListener('click', go);
    // WhatsApp only allows free text for 24 hours after the person's message; a template works any time.
    const wa = account?.adapter === 'whatsapp', late = wa && m.kind === 'dm' && Date.now() - m.received_at > 86400000;
    const tpl = wa ? h('button', { class: 'btn sm' + (late ? ' primary' : ''), onclick: () => pickTemplate(account, { title: `Template for ${first}`, hint: first, onPick: async (t) => {
      const r = await guard(() => post(`/inbox/${m.id}/reply`, { via: 'dm', template: { name: t.name, language: t.language, params: t.params } }));
      if (!r) return;
      if (r.status === 'failed') { toast('Not sent: ' + r.error, true); return open(m.id); }
      toast('Template sent'); await refreshAfter(F.status === 'open' ? m.id : null);
    } }) }, icon('file', 14), 'Template') : null;
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); go(); } });
    const use = (s) => { ta.value = s.body.replace(/\{\{\s*first_name\s*\}\}/g, first).replace(/\{\{\s*handle\s*\}\}/g, m.author_handle); drafts.set(m.id, ta.value); send.disabled = false; grow(); ta.focus(); };
    const aiBox = h('div', { class: 'col', style: { gap: '6px', marginBottom: '8px' } });
    const suggest = state.boot.ai ? h('button', { class: 'btn sm ghost', title: `Sends this message to ${state.boot.aiName} to draft replies`, onclick: async (e) => {
      const b = e.currentTarget; b.disabled = true;
      const r = await guard(() => post('/helper', { action: 'reply', item: m.id }));
      b.disabled = false;
      if (r) mount(aiBox, h('div', { class: 'small muted' }, 'AI drafts. Check the facts before sending.'), r.options.map((o) => h('button', { class: 'btn sm', style: { textAlign: 'left', whiteSpace: 'normal', height: 'auto', justifyContent: 'flex-start' }, onclick: () => { ta.value = o; drafts.set(m.id, o); send.disabled = false; grow(); ta.focus(); mount(aiBox); } }, o)));
    } }, icon('bulb', 14), 'Suggest reply') : null;
    requestAnimationFrame(grow);
    return h('div', { class: 'ib-compose' },
      !canSend ? h('div', { class: 'small muted', style: { marginBottom: '6px' } }, `PostAcross can’t send ${via === 'dm' ? 'messages' : 'replies'} from this account. Write it here, then paste it on the network.`) : account?.adapter === 'sandbox' ? h('div', { class: 'small muted', style: { marginBottom: '6px' } }, 'Practice account: nothing is really sent.') : null,
      late ? h('div', { class: 'note warn', style: { marginBottom: '8px' } }, 'It has been over 24 hours since they wrote, so WhatsApp only accepts an approved template.') : null,
      snips.length ? h('div', { class: 'row quick' }, snips.slice(0, 4).map((s) => h('button', { class: 'chip', title: s.body, onclick: () => use(s) }, s.name)), snips.length > 4 ? h('button', { class: 'chip', onclick: (e) => menu(e.currentTarget, snips.slice(4).map((s) => ({ label: s.name, run: () => use(s) }))) }, 'More…') : null) : null,
      aiBox,
      h('div', { class: 'ib-box' }, ta, h('div', { class: 'row' }, h('span', { class: 'hint' }, h('kbd', 'Ctrl'), ' ', h('kbd', 'Enter')), h('span', { class: 'right' }), suggest, tpl, send)));
  }
  function drawThread(m) {
    const bubbles = [h('div', { class: 'msg-in' }, h('div', { class: 'bubble' }, m.body), h('div', { class: 'meta' }, `${KIND[m.kind]} · ${fmtDateTime(m.received_at)}${m.source === 'sample' ? ' · sample' : ''}`)),
      ...m.replies.map((r) => h('div', { class: 'msg-out' }, h('div', { class: 'bubble me' + (r.automated ? ' auto' : '') }, r.body),
        h('div', { class: 'meta' + (r.status === 'failed' ? ' bad' : '') }, `${r.automated ? 'Automation' : r.member_name || 'You'} · ${r.via === 'dm' ? 'message' : 'reply'} · ${{ sent: 'sent', manual: 'to send by hand', failed: 'not sent' }[r.status] || r.status}${r.error && r.status === 'failed' ? ` (${r.error})` : ''} · ${ago(r.sent_at)}`)))];
    const scroll = h('div', { class: 'ib-msgs' }, bubbles);
    mount(thread,
      h('header', { class: 'ib-head' },
        h('button', { class: 'btn ghost icon ib-back', 'aria-label': 'Back to the list', onclick: () => box.classList.remove('reading') }, h('span', { class: 'flip' }, icon('arrow'))),
        avatar(m.author, netInfo(m.network).color, 36),
        h('div', { class: 'grow' }, h('b', { class: 'truncate', style: { display: 'block' } }, m.author), h('div', { class: 'small muted truncate' }, [m.author_handle && '@' + m.author_handle, m.account_name || 'No account'].filter(Boolean).join(' · '))),
        h('button', { class: 'btn ghost sm icon ib-info', 'aria-label': 'Contact details', title: 'Contact details', onclick: () => box.classList.toggle('details') }, icon('library')),
        canReply ? h('button', { class: 'btn sm', title: 'Shortcut: E', onclick: () => setStatus(m, m.status === 'open' ? 'done' : 'open') }, icon(m.status === 'open' ? 'check' : 'inbox'), h('span', {}, m.status === 'open' ? 'Done' : 'Reopen')) : null,
        canReply ? h('button', { class: 'btn ghost sm icon', 'aria-label': 'More actions', 'aria-haspopup': 'menu', onclick: (e) => menu(e.currentTarget, [m.status !== 'spam' ? { label: 'Mark as spam', icon: 'alert', danger: true, run: () => setStatus(m, 'spam') } : { label: 'Not spam', icon: 'inbox', run: () => setStatus(m, 'open') }, { label: 'Copy message', icon: 'file', run: () => copy(m.body) }]) }, icon('more')) : null),
      scroll, composer(m));
    scroll.scrollTop = scroll.scrollHeight;
  }

  // ---------- contact ----------
  function drawSide(m) {
    const c = m.contact;
    const saveTags = async (tags) => { if (await guard(() => put('/inbox/' + m.id, { tags }))) { open(m.id, box.classList.contains('reading')); loadList(); } };
    const tag = h('input', { type: 'text', placeholder: 'Add a tag and press Enter', 'aria-label': 'Add a tag', onkeydown: (e) => { const v = e.target.value.trim(); if (e.key === 'Enter' && v && !m.tags.includes(v)) saveTags([...m.tags, v]); } });
    mount(side,
      h('div', { class: 'row between ib-side-close' }, h('b', 'Details'), h('button', { class: 'btn ghost sm icon', 'aria-label': 'Close details', onclick: () => box.classList.remove('details') }, icon('close'))),
      h('div', { class: 'ib-who' }, avatar(m.author, netInfo(m.network).color, 56), h('b', c?.name || m.author), h('div', { class: 'small muted' }, m.author_handle ? '@' + m.author_handle : ''),
        c?.email ? h('a', { class: 'small', href: 'mailto:' + c.email }, c.email) : null, c?.phone ? h('div', { class: 'small' }, c.phone) : null,
        c && canReply ? h('button', { class: 'chip', 'aria-pressed': String(!!c.lead), onclick: async () => { if (await guard(() => put('/r/contacts/' + c.id, { lead: c.lead ? 0 : 1 }), c.lead ? 'Lead removed' : 'Marked as a lead')) open(m.id, box.classList.contains('reading')); } }, icon('star', 14), c.lead ? 'Lead' : 'Mark as lead') : null),
      h('div', { class: 'ib-sec' }, h('span', { class: 'badge ' + SENT[m.sentiment]?.[0] }, SENT[m.sentiment]?.[1] || 'No tone'), h('div', { class: 'hint', style: { marginTop: '4px' } }, 'Estimated from word lists; sarcasm is missed.')),
      h('div', { class: 'ib-sec' }, h('div', { class: 'lbl' }, 'Assigned to'), sel([['', 'Nobody'], ...members.map((x) => [x.id, x.name])], m.assignee || '', async (v) => { if (await guard(() => put('/inbox/' + m.id, { assignee: v || null }), 'Assignment saved')) loadList(); }, { 'aria-label': 'Assigned to', disabled: !canReply })),
      h('div', { class: 'ib-sec' }, h('div', { class: 'lbl' }, 'Tags'), m.tags.length ? h('div', { class: 'row', style: { margin: '4px 0 8px' } }, m.tags.map((t) => h('span', { class: 'badge info' }, t, canReply ? h('button', { class: 'tag-x', 'aria-label': `Remove tag ${t}`, onclick: () => saveTags(m.tags.filter((x) => x !== t)) }, icon('close', 12)) : null))) : null, canReply ? tag : null),
      h('div', { class: 'ib-sec' }, h('div', { class: 'lbl' }, 'Earlier messages'), m.history.length ? h('div', { class: 'list' }, m.history.map((x) => h('button', { class: 'ib-hist', onclick: () => open(x.id) }, h('span', { class: 'small muted' }, `${KIND[x.kind]} · ${ago(x.received_at)}`), h('span', { class: 'truncate' }, x.body)))) : h('div', { class: 'small muted' }, 'First time you have heard from them.')));
  }

  // ---------- add / stats / keys ----------
  function addMessage() {
    const acc = sel([['', 'No account'], ...state.accounts.map((a) => [a.id, a.name])], state.accounts[0]?.id || '', null, { id: 'am-acc' });
    const kind = sel(Object.entries(KIND), 'comment'), au = h('input', { type: 'text', placeholder: 'Maya Chen' }), hd = h('input', { type: 'text', placeholder: 'maya_c' }), body = h('textarea', { rows: 3 });
    modal('Add a message', h('div', {}, h('p', { class: 'muted' }, 'Log a comment or message you received. Matching automations run as they would for a live one. Networks can also send items here through the webhook in Settings.'), field('Account', acc), field('Type', kind), h('div', { class: 'grid g2' }, field('Name', au), field('Handle', hd)), field('Message', body)),
      { actions: [{ label: 'Cancel' }, { label: 'Add', kind: 'primary', run: async () => { try { const r = await post('/inbox', { account_id: acc.value || null, kind: kind.value, author: au.value || hd.value, author_handle: hd.value, body: body.value }); if (r.automation) toast('Automation ran: ' + r.automation.automation); F.status = r.automation ? 'all' : 'open'; drawTabs(); await loadList(); await open(r.id); bumpBadges(); } catch (e) { toast(e.message, true); return false; } } }] });
  }
  async function stats() {
    const s = (await get('/analytics/overview', { from: Date.now() - 30 * 864e5 }).catch(() => null))?.inbox;
    if (s) statsHost.textContent = `Last 30 days: ${s.total} messages · typical first reply ${dur(s.medianFirstReplyMs)} · ${s.automated} automated`;
  }
  let shown = false;
  const keys = (e) => {
    if (!box.isConnected) return shown ? document.removeEventListener('keydown', keys) : undefined; // still loading
    shown = true;
    if (!(e.target instanceof Element) || e.target.matches('input,textarea,select,button,a') || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.scrim,.menu')) return;
    const i = items.findIndex((m) => m.id === selId);
    if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); const n = items[Math.min(items.length - 1, i + 1)]; if (n) open(n.id); }
    if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); const p = items[Math.max(0, i - 1)]; if (p) open(p.id); }
    if (e.key === 'e' && current && canReply) setStatus(current, current.status === 'open' ? 'done' : 'open');
    if (e.key === 'r') { e.preventDefault(); thread.querySelector('textarea')?.focus(); }
  };
  document.addEventListener('keydown', keys);
  // Pick up new messages without disturbing what is being typed.
  const timer = setInterval(() => { if (!box.isConnected) return shown && clearInterval(timer); shown = true; if (!picked.size && !document.querySelector('.scrim,.menu')) loadList(); }, 30000);

  const search = h('input', { type: 'search', placeholder: 'Search messages…', 'aria-label': 'Search messages', oninput: (e) => { clearTimeout(search._t); search._t = setTimeout(() => { F.q = e.target.value; loadList(true); }, 250); } });
  mount(box, h('div', { class: 'ib-list' },
    h('div', { class: 'ib-tools' }, tabHost, h('div', { class: 'row', style: { flexWrap: 'nowrap' } }, h('div', { class: 'grow' }, search), h('button', { class: 'btn icon ib-filter', 'aria-label': 'Filters', title: 'Filters', onclick: filters }, icon('settings'), filterDot))), bulkHost, listHost), thread, side);
  mount(root, h('div', { class: 'page-head', style: { marginBottom: '14px' } }, h('div', { class: 'grow' }, h('h1', 'Inbox'), h('p', statsHost)), canReply ? h('button', { class: 'btn primary', onclick: addMessage }, icon('plus'), 'Add message') : null),
    box, h('div', { class: 'hint ib-keys', style: { marginTop: '10px' } }, h('kbd', 'J'), ' ', h('kbd', 'K'), ' next and previous   ', h('kbd', 'R'), ' reply   ', h('kbd', 'E'), ' done'));
  drawTabs();
  stats();
  await open(null, false);
  await loadList(true);
}
