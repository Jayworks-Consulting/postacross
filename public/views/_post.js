// Shared post detail window: used from calendar, home, queue and approvals.
import { h, state, get, post, del, modal, toast, guard, confirmBox, fmtDateTime, ago, statusBadge, netChip, field, copy, basis, sourceBadge, promptBox, mediaThumb } from '../ui.js';
import { bumpBadges } from '../app.js';

const canDecide = () => ['owner', 'approver'].includes(state.member?.role);
const canEdit = () => ['owner', 'editor'].includes(state.member?.role);

// What "Post now" and "Retry" really did.
export function toldSent(p) {
  if (!p?.status) return;
  const ok = ['published', 'manual_due', 'publishing'].includes(p.status);
  toast({ published: 'Sent', manual_due: 'Ready for you to post by hand', publishing: 'Sending now', scheduled: 'It did not go out. It will be tried again shortly.' }[p.status] || 'It did not go out. Open the post to see why.', !ok);
}

export async function openPost(id, onChange = () => {}) {
  const p = await get('/posts/' + id);
  const body = h('div');
  const done = () => { close(); onChange(); bumpBadges(); };
  const accountsRow = p.targets.map((t) => h('div', { class: 'row between', style: { padding: '6px 0', borderBottom: '1px solid var(--line)' } },
    h('div', {}, netChip(t.network, t.account_name), t.body_override ? h('span', { class: 'badge info', style: { marginLeft: '6px' } }, 'custom text') : null),
    h('div', { class: 'row' }, statusBadge(t.status),
      t.external_url && /^https?:/.test(t.external_url) ? h('a', { href: t.external_url, target: '_blank', rel: 'noopener' }, 'View') : null,
      t.status === 'manual_due' && canEdit() ? h('button', { class: 'btn sm primary', onclick: async () => { const url = await promptBox('Mark as posted', { label: 'Link to the live post (optional)', placeholder: 'https://…', ok: 'Mark as posted' }); if (url === null) return; await guard(() => post(`/targets/${t.id}/manual-posted`, { url }), 'Marked as posted'); done(); } }, 'Mark as posted') : null)));
  const errors = p.targets.filter((t) => t.error).map((t) => h('div', { class: 'note ' + (t.status === 'manual_due' ? 'warn' : 'bad'), style: { marginTop: '6px' } }, `${t.account_name}: ${t.error}`));
  const manual = p.targets.filter((t) => t.status === 'manual_due');

  const thread = h('div', { class: 'list' }, p.comments.length ? p.comments.map((c) => h('div', {}, h('div', { class: 'row small' }, h('b', c.member_name || 'Someone'),
    c.kind !== 'comment' ? h('span', { class: 'badge ' + (c.kind === 'approve' ? 'good' : c.kind === 'reject' ? 'bad' : 'info') }, { approve: 'approved', reject: 'asked for changes', request: 'requested review' }[c.kind]) : null, h('span', { class: 'muted' }, ago(c.created_at))),
    c.body ? h('div', c.body) : null)) : h('div', { class: 'muted small', style: { padding: '8px 0' } }, 'No comments yet.'));
  const cbox = h('input', { type: 'text', placeholder: 'Add a comment for your team…', 'aria-label': 'Comment' });
  const addComment = async () => { if (!cbox.value.trim()) return; await guard(() => post(`/posts/${id}/comment`, { text: cbox.value }), 'Comment added'); done(); };
  cbox.addEventListener('keydown', (e) => { if (e.key === 'Enter') addComment(); });

  const results = canEdit() && (p.status === 'published' || p.status === 'partial') ? resultsBlock(p, done) : null;
  const actions = [];
  if (p.status === 'pending_approval' && canDecide()) {
    actions.push({ label: 'Approve', kind: 'primary', run: async () => { await guard(() => post(`/posts/${id}/review`, { decision: 'approve' }), 'Approved'); onChange(); bumpBadges(); } });
    actions.push({ label: 'Request changes', kind: 'danger', run: async () => { const t = await promptBox('Request changes', { label: 'What needs to change?', multiline: true, required: true, ok: 'Send back' }); if (!t) return false; await guard(() => post(`/posts/${id}/review`, { decision: 'reject', text: t }), 'Sent back'); onChange(); bumpBadges(); } });
  }
  if (canEdit() && !['published', 'manual_due', 'partial'].includes(p.status)) actions.push({ label: 'Edit', run: () => { location.hash = '#/compose/' + id; } });
  if (canEdit()) actions.push({ label: 'Duplicate', run: async () => { const r = await guard(() => post(`/posts/${id}/duplicate`), 'Duplicated as a draft'); if (r) location.hash = '#/compose/' + r.id; } });
  if (canEdit() && ['scheduled', 'approved'].includes(p.status)) actions.push({ label: 'Post now', run: async () => { toldSent(await guard(() => post(`/posts/${id}/publish-now`))); onChange(); } });
  if (canEdit() && ['scheduled', 'pending_approval', 'approved'].includes(p.status)) actions.push({ label: 'Move to drafts', run: async () => { await guard(() => post(`/posts/${id}/unschedule`), 'Moved to drafts'); onChange(); } });
  if (canEdit() && ['failed', 'partial'].includes(p.status)) actions.push({ label: 'Retry', kind: 'primary', run: async () => { toldSent(await guard(() => post(`/posts/${id}/retry`))); onChange(); } });
  if (canEdit()) actions.push({ label: 'Delete', kind: 'danger', run: async () => { if (!(await confirmBox('Delete this post? This cannot be undone.', 'Delete'))) return false; await guard(() => del('/posts/' + id), 'Deleted'); onChange(); } });

  body.append(...[
    h('div', { class: 'row', style: { marginBottom: '10px' } }, statusBadge(p.status), p.scheduled_at && p.status !== 'published' ? h('span', { class: 'muted' }, fmtDateTime(p.scheduled_at)) : null,
      p.published_at ? h('span', { class: 'muted' }, 'Published ' + fmtDateTime(p.published_at)) : null, p.recycle_count ? h('span', { class: 'badge' }, `repeat #${p.recycle_count}`) : null, p.recycle_days ? h('span', { class: 'badge info' }, `repeats every ${p.recycle_days} days`) : null),
    h('div', { class: 'card', style: { background: 'var(--surface-2)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', marginBottom: '10px' } }, p.body || h('span', { class: 'muted' }, '(media only)')),
    p.first_comment ? h('div', { class: 'small muted', style: { marginBottom: '8px' } }, 'First comment: ' + p.first_comment) : null,
    p.media.length ? h('div', { class: 'row', style: { marginBottom: '10px' } }, p.media.map((mid) => mediaThumb(mid, { class: 'thumb' }))) : null,
    h('div', {}, accountsRow), ...errors,
    manual.length ? h('div', { class: 'note warn', style: { marginTop: '10px' } }, h('b', 'Post this by hand: '), 'copy the text, publish it on the network, then press "Mark as posted".', h('div', { style: { marginTop: '6px' } }, h('button', { class: 'btn sm', onclick: () => copy(manual[0].final_text || p.body) }, 'Copy text'))) : null,
    results, h('h3', { style: { margin: '16px 0 4px' } }, 'Comments and approvals'), thread,
    state.member?.role === 'viewer' ? null : h('div', { class: 'row', style: { marginTop: '8px' } }, h('div', { class: 'grow' }, cbox), h('button', { class: 'btn', onclick: addComment }, 'Comment'))].filter((x) => x != null));
  const close = modal(p.title || 'Post', body, { wide: true, actions });
  return close;
}

function resultsBlock(p, done) {
  const box = h('div', { style: { marginTop: '14px' } }, h('h3', 'Results'));
  p.targets.filter((t) => t.status === 'published').forEach((t) => {
    const m = p.metrics?.[t.id];
    const f = {};
    const inp = (k, label) => field(label, (f[k] = h('input', { type: 'number', min: 0, value: m?.[k] ?? '' })));
    box.append(h('div', { class: 'card', style: { marginBottom: '8px' } }, h('div', { class: 'row between' }, netChip(t.network, t.account_name), m ? h('span', { class: 'row small muted' }, sourceBadge(m.source), 'last updated ' + ago(m.captured_at)) : h('span', { class: 'muted small' }, 'No results yet')),
      h('div', { class: 'grid g4', style: { gap: '8px', margin: '8px 0' } }, inp('impressions', 'Impressions'), inp('reach', 'Reach'), inp('likes', 'Likes'), inp('comments', 'Comments'), inp('shares', 'Shares'), inp('saves', 'Saves'), inp('clicks', 'Clicks')),
      h('button', { class: 'btn sm primary', onclick: async () => { const body = { target_id: t.id }; for (const k in f) body[k] = f[k].value; const r = await guard(() => post('/metrics', body), 'Results saved'); if (r?.errors?.length) toast(r.errors[0].error, true); else done(); } }, 'Save results')));
  });
  box.append(basis('Type the numbers shown by the network. They are saved as "manual" figures; rates elsewhere are calculated from them.'));
  return box;
}
