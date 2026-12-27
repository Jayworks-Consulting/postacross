import { h, state, get, post, mount, pageHead, empty, fmtTime, fmtPct, statusBadge, guard, copy, promptBox, icon, zparts, zToEpoch, DOW } from '../ui.js';
import { openPost, toldSent } from './_post.js';
import { bumpBadges, captureIdea } from '../app.js';

export default async function render(root) {
  const d = await get('/dashboard');
  const t = zparts(Date.now());
  const dayStart = zToEpoch(t.y, t.mo, t.d, 0, 0);
  const week = await get('/posts', { from: dayStart, to: zToEpoch(t.y, t.mo, t.d + 7, 0, 0), limit: 500 });
  const redo = () => render(root);
  const greet = t.h < 12 ? 'Good morning' : t.h < 18 ? 'Good afternoon' : 'Good evening';
  const canWrite = ['owner', 'editor'].includes(state.member?.role);

  const needs = [];
  d.manual.forEach((m) => needs.push(action('send', 'warn', `Post by hand on ${state.boot.networks[m.network]?.label || m.network}`, (m.final_text || '').slice(0, 120),
    h('button', { class: 'btn sm', onclick: () => copy(m.final_text) }, 'Copy text'),
    canWrite && h('button', { class: 'btn sm primary', onclick: async () => { const url = await promptBox('Mark as posted', { label: 'Link to the live post (optional)', placeholder: 'https://…', ok: 'Mark as posted' }); if (url === null) return; await guard(() => post(`/targets/${m.target_id}/manual-posted`, { url }), 'Marked as posted'); redo(); bumpBadges(); } }, 'Mark as posted'))));
  d.failed.forEach((p) => needs.push(action('alert', 'bad', 'A post did not go out', p.targets.find((x) => x.error)?.error || (p.body || '').slice(0, 100),
    h('button', { class: 'btn sm', onclick: () => openPost(p.id, redo) }, 'Open'),
    canWrite && h('button', { class: 'btn sm primary', onclick: async () => { toldSent(await guard(() => post(`/posts/${p.id}/retry`))); redo(); } }, 'Retry'))));
  if (d.counts.pending) needs.push(action('approve', 'warn', `${d.counts.pending} post${d.counts.pending > 1 ? 's' : ''} waiting for approval`, 'Review before they can go out.', h('a', { class: 'btn sm primary', href: '#/approvals' }, 'Review')));
  if (d.counts.rejected) needs.push(action('compose', 'warn', `${d.counts.rejected} post${d.counts.rejected > 1 ? 's' : ''} sent back`, 'Edit and resubmit.', h('a', { class: 'btn sm', href: '#/approvals' }, 'See feedback')));
  if (d.counts.inbox_open) needs.push(action('inbox', d.counts.negative ? 'warn' : '', `${d.counts.inbox_open} open message${d.counts.inbox_open > 1 ? 's' : ''}`, d.counts.negative ? `${d.counts.negative} look unhappy (estimated from wording).` : 'Comments, messages and mentions to answer.', h('a', { class: 'btn sm', href: '#/inbox' }, 'Open inbox')));
  d.noSlots.slice(0, 3).forEach((a) => needs.push(action('clock', '', `${a.name} has no queue times`, 'Add weekly times so "Add to queue" can pick the next free one.', h('a', { class: 'btn sm', href: '#/queue' }, 'Set times'))));

  const steps = [
    [d.accountCount > 0, 'Connect a social account', '#/accounts?add=1'],
    [d.accountCount > 0 && d.noSlots.length < d.accountCount, 'Choose your weekly posting times', '#/queue'],
    [d.counts.scheduled + d.counts.draft + d.last7.posts > 0, 'Write your first post', '#/compose'],
  ];
  const done = steps.filter((s) => s[0]).length;

  const days = [...Array(7)].map((_, i) => {
    const z = zparts(zToEpoch(t.y, t.mo, t.d + i, 12, 0));
    const n = week.filter((p) => { const x = zparts(p.published_at || p.scheduled_at || 0); return (p.published_at || p.scheduled_at) && x.d === z.d && x.mo === z.mo; }).length;
    return h('button', { class: i === 0 ? 'today' : '', 'aria-label': `${DOW[z.dow]} ${z.d}: ${n} post${n === 1 ? '' : 's'}`, onclick: () => { location.hash = '#/calendar?view=week'; } },
      h('span', i === 0 ? 'Today' : DOW[z.dow]), h('b', z.d), h('span', { class: 'pips' }, [...Array(Math.min(n, 3))].map(() => h('i'))));
  });

  mount(root,
    pageHead(`${greet}, ${state.member?.name?.split(' ')[0] || 'there'}`,
      new Intl.DateTimeFormat(undefined, { timeZone: state.ws.tz, weekday: 'long', month: 'long', day: 'numeric' }).format(Date.now()) + ' · ' + state.ws.name,
      canWrite ? h('button', { class: 'btn', onclick: captureIdea }, icon('bulb'), 'Capture idea') : null,
      null),
    h('div', { class: 'grid g4', style: { marginBottom: '16px' } },
      kpi('calendar', d.counts.scheduled, 'Scheduled posts'), kpi('file', d.counts.draft, 'Drafts'), kpi('send', d.last7.posts, 'Published, last 7 days'),
      kpi('trend', d.last7.withMetrics ? fmtPct(d.last7.rate) : '–', 'Engagement rate, 7 days', d.last7.withMetrics ? `calculated from ${d.last7.withMetrics} post${d.last7.withMetrics > 1 ? 's' : ''}` : 'enter post results to see this')),
    h('div', { class: 'grid g-main' },
      h('div', { class: 'col gap-lg' },
        h('div', { class: 'card' }, h('h2', 'Needs you'), needs.length ? h('div', { class: 'list' }, needs) : h('div', { class: 'row muted' }, icon('approve'), 'You are all caught up.')),
        h('div', { class: 'card' }, h('div', { class: 'row between' }, h('h2', 'Coming up'), h('a', { href: '#/calendar' }, 'Open calendar')),
          d.upcoming.length ? h('div', { class: 'list' }, d.upcoming.map((p) => {
            const z = p.scheduled_at ? zparts(p.scheduled_at) : null;
            return h('button', { class: 'plain-row', onclick: () => openPost(p.id, redo) },
              h('div', { class: 'date-block' }, h('b', z ? z.d : '–'), h('span', z ? DOW[z.dow] : '')),
              h('div', { class: 'grow' }, h('div', { class: 'truncate', style: { fontWeight: 500 } }, p.body || '(media post)'),
                h('div', { class: 'row small muted', style: { gap: '6px' } }, p.scheduled_at ? fmtTime(p.scheduled_at) : 'No time yet', p.targets.map((x) => h('i', { class: 'dot', title: x.account_name, style: { background: x.account_color || '#64748b' } })))),
              statusBadge(p.status));
          })) : empty('Nothing scheduled', 'Write a post and add it to your queue.', h('a', { class: 'btn primary sm', href: '#/compose' }, 'New post'), 'calendar'))),
      h('div', { class: 'col gap-lg' },
        done < steps.length ? h('div', { class: 'card' }, h('h2', 'Get set up'), h('div', { class: 'progress', role: 'progressbar', 'aria-valuenow': done, 'aria-valuemax': steps.length }, h('i', { style: { width: (done / steps.length) * 100 + '%' } })),
          h('div', { class: 'small muted', style: { margin: '6px 0' } }, `${done} of ${steps.length} done`),
          steps.map(([ok, label, href]) => h('a', { class: 'step' + (ok ? ' done' : ''), href }, h('span', { class: 'mark' }, ok ? icon('check') : null), label))) : null,
        h('div', { class: 'card' }, h('h2', 'Next 7 days'), h('div', { class: 'week-strip' }, days)),
        h('div', { class: 'card small muted', style: { lineHeight: 2.1 } }, h('div', {}, h('kbd', 'Ctrl K'), '  search or jump anywhere'), h('div', {}, h('kbd', 'N'), '  write a new post'), h('div', {}, h('kbd', 'Esc'), '  close windows')))));
}

const kpi = (ico, v, label, sub) => h('div', { class: 'card kpi' }, h('div', { class: 'ico' }, icon(ico)), h('b', String(v)), h('span', label), sub ? h('div', { class: 'small muted' }, sub) : null);
const action = (ico, kind, title, text, ...buttons) => h('div', { class: 'action-row' }, h('div', { class: 'ico ' + kind }, icon(ico)),
  h('div', { class: 'txt' }, h('b', title), h('div', { class: 'small muted truncate' }, text)), h('div', { class: 'row' }, buttons));
