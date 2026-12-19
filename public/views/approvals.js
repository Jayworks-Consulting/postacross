import { h, state, get, post, del, mount, modal, field, sel, copy, empty, guard, toast, confirmBox, promptBox, fmtDateTime, ago, statusBadge, netTile, netInfo, avatar, icon } from '../ui.js';
import { openPost } from './_post.js';
import { bumpBadges } from '../app.js';

const TABS = [['pending_approval', 'Waiting'], ['rejected', 'Sent back'], ['approved', 'Approved, no date']];
const DID = { approve: ['good', 'approved'], reject: ['bad', 'asked for changes'], request: ['info', 'sent it for approval'] };
let view = { tab: 'pending_approval', id: 0, open: false };

const member = (id) => state.boot.members.find((m) => m.id === id);
const textOf = (p, t) => t.body_override || p.body || '';
const overdue = (p) => !!p.scheduled_at && p.scheduled_at < Date.now();

// Things a reviewer would want to catch before saying yes.
function problems(p) {
  const out = [];
  if (overdue(p)) out.push(['bad', 'The planned time has passed. Approving will post it right away.']);
  for (const t of p.targets) {
    const n = netInfo(t.network), text = textOf(p, t);
    if (!n) continue;
    const length = [...(n.urlWeight ? text.replace(/https?:\/\/\S+/g, 'x'.repeat(n.urlWeight)) : text)].length;
    if (length > n.limit) out.push(['bad', `${n.label}: ${length} characters, over the guide limit of ${n.limit}.`]);
    if (n.needsMedia && !p.media.length) out.push(['warn', `${n.label} posts need a picture or video.`]);
    const tags = (text.match(/#[\p{L}\p{N}_]+/gu) || []).length;
    if (tags > n.hashtags) out.push(['warn', `${n.label}: ${tags} hashtags, more than the suggested ${n.hashtags}.`]);
  }
  return out;
}

// Owner: private addresses a client can open, with no account, to approve posts or comment.
async function clientLinks() {
  const box = h('div', { class: 'col', style: { gap: '14px' } });
  const campaigns = await get('/r/campaigns');
  const name = h('input', { type: 'text', placeholder: 'Client or team name', maxlength: 60, 'aria-label': 'Name' });
  const mode = sel([['1', 'Can approve or ask for changes'], ['0', 'Comments only']], '1', null, { 'aria-label': 'What they can do' });
  const camp = sel([['', 'All posts waiting for approval'], ...campaigns.map((c) => [String(c.id), 'Only campaign: ' + c.name])], '', null, { 'aria-label': 'Which posts' });
  const days = sel([['7', '7 days'], ['30', '30 days'], ['90', '90 days']], '30', null, { 'aria-label': 'Expires after' });
  const draw = async () => {
    const links = await get('/review-links');
    const local = /^https?:\/\/(localhost|127\.|\[::1\])/.test(links[0]?.url || location.origin);
    mount(box,
      local ? h('div', { class: 'note' }, 'These addresses only work on this computer until you set a public address under Settings > Publishing, or use a tunnel.') : null,
      links.length ? h('div', { class: 'list' }, links.map((l) => h('div', { class: 'col', style: { gap: '6px', padding: '8px 0' } },
        h('div', { class: 'row between', style: { flexWrap: 'nowrap' } }, h('div', {}, h('b', l.name), h('div', { class: 'small muted' }, `${l.can_approve ? 'Can approve' : 'Comments only'} · ${l.expired ? 'expired' : 'expires ' + new Date(l.expires_at).toLocaleDateString()} · ${l.waiting} waiting · ${l.last_seen_at ? 'opened ' + ago(l.last_seen_at) : 'not opened yet'}`)),
          h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmBox(`Delete the link for “${l.name}”? It stops working at once.`, 'Delete')) { await guard(() => del('/review-links/' + l.id), 'Link deleted'); draw(); } } }, 'Delete')),
        h('div', { class: 'copy-row' }, h('input', { type: 'text', readonly: true, value: l.url, 'aria-label': 'Link for ' + l.name, onfocus: (e) => e.target.select() }), h('button', { class: 'btn', onclick: () => copy(l.url) }, 'Copy'))))) : h('p', { class: 'muted' }, 'No links yet.'),
      h('div', { class: 'grid g2', style: { gap: '10px' } }, field('Name', name), field('They can', mode), field('Posts', camp), field('Link works for', days)),
      h('div', {}, h('button', { class: 'btn primary', onclick: async () => { if (await guard(() => post('/review-links', { name: name.value, can_approve: mode.value === '1', campaign_id: camp.value || null, days: +days.value }), 'Link made')) { name.value = ''; draw(); } } }, icon('plus'), 'Make a link')),
      h('p', { class: 'hint' }, 'Anyone with a link can see the posts waiting for approval and act on them, so share it only with the right person. No account is needed. Their name and choice are saved on the post.'));
  };
  await draw();
  modal('Client review links', box, { actions: [{ label: 'Done', kind: 'primary' }] });
}

export default async function render(root) {
  const canDecide = ['owner', 'approver'].includes(state.member?.role);
  const canEdit = ['owner', 'editor'].includes(state.member?.role);
  const canComment = state.member?.role !== 'viewer';
  const picked = new Set();
  let lists = {}, current = null, netAt = 0, busy = false, seq = 0;
  const host = h('div');

  async function load() {
    const got = await Promise.all(TABS.map(([status]) => get('/posts', { status, order: 'asc' })));
    lists = Object.fromEntries(TABS.map(([status], i) => [status, got[i]]));
    const list = lists[view.tab];
    if (!list.some((p) => p.id === view.id)) { view.id = list[0]?.id || 0; view.open = false; }
    for (const id of picked) if (!lists.pending_approval.some((p) => p.id === id)) picked.delete(id);
    await select(view.id, view.open);
  }
  async function select(id, open) {
    const n = ++seq;
    view.id = id; view.open = open;
    const got = id ? await guard(() => get('/posts/' + id)) : null;
    if (n !== seq) return;
    if (current?.id !== got?.id) netAt = 0;
    current = got; draw();
  }

  // ---------- decisions ----------
  const after = async () => {
    const list = lists[view.tab], at = list.findIndex((p) => p.id === view.id);
    view.id = list[at + 1]?.id || list[at - 1]?.id || 0;
    if (!view.id) view.open = false;
    bumpBadges(); await load();
  };
  async function approve() {
    if (busy || !current || current.status !== 'pending_approval' || !canDecide) return;
    busy = true;
    try {
      if (overdue(current) && !(await confirmBox('The planned time has passed, so this will be posted right away. Approve it?', 'Approve and post'))) return;
      const r = await guard(() => post(`/posts/${current.id}/review`, { decision: 'approve' }), current.scheduled_at ? 'Approved and scheduled' : 'Approved');
      if (r) await after(); else await load();
    } finally { busy = false; }
  }
  async function sendBack() {
    if (busy || !current || current.status !== 'pending_approval' || !canDecide) return;
    busy = true;
    try {
      const text = await promptBox('Request changes', { label: 'What needs to change?', multiline: true, required: true, ok: 'Send back' });
      if (!text) return;
      const r = await guard(() => post(`/posts/${current.id}/review`, { decision: 'reject', text }), 'Sent back');
      if (r) await after(); else await load();
    } finally { busy = false; }
  }
  async function approveMany() {
    const chosen = lists.pending_approval.filter((p) => picked.has(p.id)), late = chosen.filter(overdue).length;
    if (!(await confirmBox(`Approve ${chosen.length} post${chosen.length === 1 ? '' : 's'}?${late ? ` ${late} of them ${late === 1 ? 'is' : 'are'} past the planned time and will be posted right away.` : ''}`, 'Approve'))) return;
    let n = 0;
    for (const p of chosen) if (await guard(() => post(`/posts/${p.id}/review`, { decision: 'approve' }))) n++;
    picked.clear(); toast(`${n} approved`); bumpBadges(); await load();
  }

  // ---------- drawing ----------
  function row(p) {
    const found = view.tab === 'pending_approval' ? problems(p) : [];
    const who = member(p.created_by);
    return h('div', { class: 'appr-row' + (p.id === view.id ? ' on' : '') },
      view.tab === 'pending_approval' && canDecide ? h('input', { type: 'checkbox', checked: picked.has(p.id), 'aria-label': 'Select this post', onchange: (e) => { if (e.target.checked) picked.add(p.id); else picked.delete(p.id); draw(); } }) : null,
      h('button', { class: 'appr-pick', 'aria-current': p.id === view.id ? 'true' : null, onclick: () => select(p.id, true) },
        h('div', { class: 'row', style: { gap: '4px', flexWrap: 'nowrap' } }, p.targets.slice(0, 5).map((t) => netTile(t.network, 20)), h('span', { class: 'grow' }), found.length ? h('span', { class: 'badge ' + (found.some((f) => f[0] === 'bad') ? 'bad' : 'warn') }, `${found.length} to check`) : null),
        h('div', { class: 'clamp' }, p.body || '(media only)'),
        h('div', { class: 'small ' + (view.tab === 'pending_approval' && overdue(p) ? 'bad-text' : 'muted') }, [p.scheduled_at ? fmtDateTime(p.scheduled_at) : 'No date', who ? 'by ' + who.name : null].filter(Boolean).join(' · '))));
  }

  function detail() {
    const p = current;
    if (!p) return h('div', { class: 'card' }, empty(view.tab === 'pending_approval' ? 'You are all caught up' : 'Nothing here', view.tab === 'pending_approval' ? 'Posts sent for approval appear here.' : null, null, 'approve'));
    const t = p.targets[netAt] || p.targets[0];
    const found = p.status === 'pending_approval' ? problems(p) : [];
    const sentBack = p.status === 'rejected' ? [...p.comments].reverse().find((c) => c.kind === 'reject') : null;
    const cbox = h('input', { type: 'text', placeholder: 'Add a comment…', 'aria-label': 'Comment' });
    const say = async () => { if (!cbox.value.trim()) return; if (await guard(() => post(`/posts/${p.id}/comment`, { text: cbox.value }), 'Comment added')) await select(p.id, true); };
    cbox.addEventListener('keydown', (e) => { if (e.key === 'Enter') say(); });
    const media = (id) => h('img', { src: `/media/${id}/x`, alt: 'Attached media', onerror: (e) => e.target.replaceWith(h('video', { src: `/media/${id}/x`, controls: true, preload: 'metadata' })) });
    return h('div', { class: 'col' },
      h('button', { class: 'btn ghost sm appr-back', onclick: () => { view.open = false; draw(); } }, h('span', { class: 'flip' }, icon('arrow')), 'All posts'),
      sentBack ? h('div', { class: 'note warn' }, h('b', 'Changes asked for: '), sentBack.body) : null,
      found.map(([kind, text]) => h('div', { class: 'note ' + kind }, text)),
      h('section', { class: 'card' },
        h('div', { class: 'row between' }, statusBadge(p.status), h('span', { class: 'small muted' }, p.scheduled_at ? 'Planned for ' + fmtDateTime(p.scheduled_at) : 'No date yet')),
        p.targets.length > 1 ? h('div', { class: 'row', style: { gap: '6px', margin: '12px 0 0' } }, p.targets.map((x, i) => h('button', { class: 'chip', 'aria-pressed': String(x === t), onclick: () => { netAt = i; draw(); } }, netTile(x.network, 18), x.account_name))) : null,
        h('div', { class: 'preview', style: { marginTop: '12px' } },
          h('div', { class: 'row', style: { gap: '10px', flexWrap: 'nowrap' } }, netTile(t.network, 34), h('div', {}, h('b', t.account_name), h('div', { class: 'small muted' }, netInfo(t.network)?.label || t.network, t.body_override ? ' · its own wording' : ''))),
          h('div', { class: 'appr-text' }, textOf(p, t) || h('span', { class: 'muted' }, '(no text)')),
          p.media.length ? h('div', { class: 'pv-media' + (p.media.length === 1 ? ' one' : '') }, p.media.map(media)) : null),
        p.link ? h('div', { class: 'small muted', style: { overflowWrap: 'anywhere' } }, 'Link: ', p.link) : null,
        p.first_comment ? h('div', { class: 'small muted' }, 'First comment: ', p.first_comment) : null,
        h('div', { class: 'small muted', style: { marginTop: '6px' } }, 'A guide to how it will look. Each network lays posts out in its own way.'),
        h('div', { class: 'appr-actions' },
          p.status === 'pending_approval' && canDecide ? [h('button', { class: 'btn primary', onclick: approve }, icon('check', 15), 'Approve'), h('button', { class: 'btn', onclick: sendBack }, 'Request changes')] : null,
          p.status === 'pending_approval' && !canDecide ? h('span', { class: 'small muted' }, 'An owner or approver decides.') : null,
          p.status !== 'pending_approval' && canEdit ? h('a', { class: 'btn primary', href: '#/compose/' + p.id }, p.status === 'approved' ? 'Choose a time' : 'Edit and resend') : null,
          h('span', { class: 'grow' }), h('button', { class: 'btn ghost', onclick: () => openPost(p.id, () => { bumpBadges(); load(); }) }, 'More options'))),
      h('section', { class: 'card' }, h('h3', 'Conversation'),
        p.comments.length ? p.comments.map((c) => h('div', { class: 'appr-msg' }, avatar(c.member_name || 'Someone', c.member_color, 28), h('div', { class: 'grow' },
          h('div', { class: 'row small', style: { gap: '6px' } }, h('b', c.member_name || 'Someone'), DID[c.kind] ? h('span', { class: 'badge ' + DID[c.kind][0] }, DID[c.kind][1]) : null, h('span', { class: 'muted' }, ago(c.created_at))),
          c.body && c.kind !== 'request' ? h('div', { style: { overflowWrap: 'anywhere' } }, c.body) : null))) : h('p', { class: 'small muted' }, 'No comments yet.'),
        canComment ? h('div', { class: 'copy-row', style: { marginTop: '10px' } }, cbox, h('button', { class: 'btn', onclick: say }, 'Comment')) : null));
  }

  function draw() {
    const list = lists[view.tab];
    const all = list.length && list.every((p) => picked.has(p.id));
    mount(host,
      h('div', { class: 'seg lib-bar', style: { display: 'inline-flex' } }, TABS.map(([k, l]) => h('button', { 'aria-pressed': String(view.tab === k), onclick: () => { view.tab = k; view.id = lists[k][0]?.id || 0; picked.clear(); select(view.id, false); } }, `${l} (${lists[k].length})`))),
      h('div', { class: 'appr' + (view.open ? ' open' : '') },
        h('div', { class: 'appr-list' },
          view.tab === 'pending_approval' && canDecide && list.length > 1 ? h('div', { class: 'row between', style: { minHeight: '34px' } }, h('label', { class: 'check small' }, h('input', { type: 'checkbox', checked: all, onchange: (e) => { list.forEach((p) => (e.target.checked ? picked.add(p.id) : picked.delete(p.id))); draw(); } }), 'Select all'), picked.size ? h('button', { class: 'btn sm primary', onclick: approveMany }, `Approve ${picked.size}`) : null) : null,
          list.length ? list.map(row) : h('div', { class: 'muted small', style: { padding: '12px' } }, view.tab === 'pending_approval' ? 'You are all caught up. Nothing is waiting.' : 'No posts here.')),
        h('div', { class: 'appr-detail' }, detail())));
  }

  // A and R decide, J and K move. Removed once this screen is gone.
  const keys = (e) => {
    if (!host.isConnected) return document.removeEventListener('keydown', keys);
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || document.querySelector('.modal') || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === 'a') approve();
    else if (k === 'r') { e.preventDefault(); sendBack(); }
    else if (k === 'j' || k === 'k') { const list = lists[view.tab], at = list.findIndex((p) => p.id === view.id), next = list[at + (k === 'j' ? 1 : -1)]; if (next) select(next.id, view.open); }
  };

  mount(root, h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', 'Approvals'), h('p', 'Check posts before they go out.')), state.member?.role === 'owner' ? h('button', { class: 'btn', onclick: clientLinks }, icon('send'), 'Client links') : null),
    state.ws.require_approval ? null : h('div', { class: 'note', style: { marginBottom: '14px' } }, 'Approval is optional here. Turn on “Editors need approval” in ', h('a', { href: '#/settings' }, 'Settings'), ' to review every editor’s post.'),
    host,
    canDecide ? h('p', { class: 'small muted appr-keys' }, 'Keyboard: A approves, R requests changes, J and K move between posts.') : null);
  await load();
  document.addEventListener('keydown', keys);
}
