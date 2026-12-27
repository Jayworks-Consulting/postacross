import { h, state, get, post, put, del, mount, empty, guard, toast, modal, menu, field, copy, avatar, basis, confirmBox, icon, fmtNum, ago } from '../ui.js';

const canEdit = () => ['owner', 'editor'].includes(state.member?.role);
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
const validLink = (u) => /^https?:\/\/[^\s]+\.[^\s]+|^https?:\/\/localhost/i.test(u);
let show = 'live';

export default async function render(root) {
  const d = await get('/advocacy');
  const redo = () => render(root);

  // ---------- add or edit, optionally starting from a post already published ----------
  function editor(it, seed) {
    const t = h('input', { type: 'text', value: it?.title || seed?.title || '', placeholder: 'e.g. We are hiring a barista' });
    const b = h('textarea', { rows: 4 }), l = h('input', { type: 'url', value: it?.link || seed?.link || '', placeholder: 'https://…' });
    b.value = it?.body || seed?.body || '';
    modal(it ? 'Edit content' : 'Add content to share', h('div', {}, field('Title (only your team sees it)', t), field('Suggested message', b, 'People can change it before they post. Encourage them to use their own words.'), field('Link', l, 'Each person gets their own tracked link to this address.')),
      { actions: [{ label: 'Cancel' }, { label: it ? 'Save' : 'Add', kind: 'primary', run: async () => {
        let link = l.value.trim(); if (link && !/^https?:\/\//i.test(link)) link = 'https://' + link;
        if (!validLink(link)) { toast('Enter a full web address, like https://example.com/page', true); return false; }
        const body = { title: t.value, body: b.value, link };
        if (!(await guard(() => (it ? put('/r/advocacy_items/' + it.id, body) : post('/r/advocacy_items', body)), it ? 'Saved' : 'Added'))) return false;
        redo();
      } }] });
  }
  async function fromPost() {
    const posts = (await get('/posts', { status: 'published', order: 'desc', limit: 40 })).filter((p) => p.link || /https?:\/\/\S+/.test(p.body));
    const close = modal('Start from a published post', posts.length ? h('div', {}, posts.slice(0, 15).map((p) => h('button', { class: 'method', onclick: () => { close(); const link = p.link || p.body.match(/https?:\/\/\S+/)[0].replace(/[.,;!?]+$/, ''); editor(null, { title: p.body.slice(0, 60), body: p.body.replace(link, '').trim(), link }); } }, h('span', { class: 'grow' }, h('span', { class: 'clamp' }, p.body), h('span', { class: 'small muted', style: { display: 'block' } }, ago(p.published_at))), icon('arrow'))))
      : empty('No published posts with a link', 'Add the content by hand instead.', null, 'link'), { wide: true });
  }

  // ---------- share window ----------
  async function share(it) {
    const s = await guard(() => get(`/advocacy/${it.id}/share`)); if (!s) return;
    const txt = h('textarea', { rows: 5, 'aria-label': 'Your message' }); txt.value = s.text;
    const enc = encodeURIComponent, full = () => `${txt.value.trim()}\n${s.short}`;
    const open = (url) => window.open(url, '_blank', 'noopener');
    // LinkedIn and Facebook ignore pre-filled text, so the message is copied for pasting.
    const net = (label, color, short, run, note) => h('button', { class: 'share-btn', onclick: run }, h('span', { class: 'tile', style: { background: color } }, short), h('span', {}, h('b', label), h('span', { class: 'small muted', style: { display: 'block' } }, note)));
    modal('Share this', h('div', {},
      h('p', { class: 'muted' }, 'Make it sound like you. Your own tracked link is added at the end.'), txt,
      h('div', { class: 'copy-row', style: { margin: '8px 0 14px' } }, h('input', { type: 'text', readonly: true, value: s.short, 'aria-label': 'Your link' }), h('button', { class: 'btn', onclick: () => copy(full()) }, 'Copy all')),
      h('div', { class: 'share-grid' },
        net('LinkedIn', '#0a66c2', 'in', async () => { await copy(txt.value); open(s.intents.linkedin); }, 'Copies your text to paste'),
        net('X', '#111827', 'X', () => open(`https://twitter.com/intent/tweet?text=${enc(txt.value.trim())}&url=${enc(s.short)}`), 'Text filled in for you'),
        net('Facebook', '#1877f2', 'Fb', async () => { await copy(txt.value); open(s.intents.facebook); }, 'Copies your text to paste'),
        net('WhatsApp', '#128c4a', 'Wa', () => open(`https://wa.me/?text=${enc(full())}`), 'Text filled in for you')),
      h('p', { class: 'hint', style: { marginTop: '12px' } }, `Your link has had ${s.clicks} click${s.clicks === 1 ? '' : 's'}.`)), { wide: true });
  }

  const live = d.items.filter((i) => i.active), paused = d.items.filter((i) => !i.active);
  if (!paused.length) show = 'live'; // the switch is hidden with nothing paused
  const list = show === 'live' ? live : paused;
  const clicks = d.items.reduce((s, i) => s + i.clicks, 0), top = Math.max(1, ...d.board.map((m) => m.clicks));
  const stat = (v, l) => h('div', { class: 'card kpi' }, h('b', fmtNum(v)), h('span', l));

  const card = (it) => h('article', { class: 'card adv' + (it.active ? '' : ' off') },
    h('div', { class: 'row between', style: { flexWrap: 'nowrap' } }, h('h3', { class: 'truncate', style: { margin: 0 } }, it.title),
      canEdit() ? h('button', { class: 'btn ghost sm icon', 'aria-label': `Actions for ${it.title}`, 'aria-haspopup': 'menu', onclick: (e) => menu(e.currentTarget, [{ label: 'Edit', icon: 'compose', run: () => editor(it) },
        { label: it.active ? 'Pause sharing' : 'Resume sharing', icon: 'clock', run: async () => { if (await guard(() => put('/r/advocacy_items/' + it.id, { active: !it.active }), it.active ? 'Paused' : 'Live again')) redo(); } },
        { label: 'Delete', icon: 'close', danger: true, run: async () => { if (await confirmBox('Delete this content? Links already shared keep working.', 'Delete') && await guard(() => del('/r/advocacy_items/' + it.id), 'Deleted')) redo(); } }]) }, icon('more')) : null),
    it.body ? h('div', { class: 'idea-text small' }, it.body) : null,
    h('a', { class: 'link-chip', href: it.link, target: '_blank', rel: 'noopener' }, icon('link', 14), h('span', { class: 'truncate' }, host(it.link))),
    h('div', { class: 'row', style: { marginTop: 'auto', flexWrap: 'nowrap', gap: '8px' } },
      h('div', { class: 'faces grow' }, it.sharers.slice(0, 5).map((m) => h('span', { title: `${m.name}: ${m.clicks} clicks` }, avatar(m.name, m.color, 26))), h('span', { class: 'small muted' }, it.sharers.length ? ` ${fmtNum(it.clicks)} click${it.clicks === 1 ? '' : 's'}` : 'Not shared yet')),
      it.active ? h('button', { class: 'btn primary sm', onclick: () => share(it) }, icon('send', 14), 'Share') : h('span', { class: 'badge' }, 'Paused')));

  mount(root,
    h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', 'Advocacy'), h('p', 'Make it easy for your people to share your content, and see which shares bring visitors.')),
      canEdit() ? [h('button', { class: 'btn', onclick: fromPost }, 'From a post'), h('button', { class: 'btn primary', onclick: () => editor() }, icon('plus'), 'Add content')] : null),
    state.ws.public_base_url ? null : h('div', { class: 'note warn', style: { marginBottom: '14px' } }, 'Tracked links only open on this computer. Set a public address in Settings > Publishing before people share them.'),
    d.items.length ? h('div', { class: 'grid g3 stats-row' }, stat(live.length, 'Items to share'), stat(d.board.length, 'People taking part'), stat(clicks, 'Clicks from shares')) : null,
    !d.items.length ? h('div', { class: 'card' }, empty('Turn your team into your reach', 'Add an article, offer or job advert. Each person shares it with their own link, so you can see what brings visitors.', canEdit() ? h('button', { class: 'btn primary', onclick: () => editor() }, icon('plus'), 'Add content') : null, 'star'))
      : h('div', { class: 'grid g-main' },
        h('div', {}, paused.length ? h('div', { class: 'seg lib-bar' }, [['live', `Live (${live.length})`], ['paused', `Paused (${paused.length})`]].map(([k, l]) => h('button', { 'aria-pressed': String(show === k), onclick: () => { show = k; redo(); } }, l))) : null,
          list.length ? h('div', { class: 'acct-grid' }, list.map(card)) : empty('Nothing here', null, null, 'star')),
        h('section', { class: 'card' }, h('h2', 'Leaderboard'), d.board.length ? d.board.map((m, i) => h('div', { class: 'leader' }, h('span', { class: 'rank' + (i < 3 && m.clicks ? ' lead' : '') }, i + 1), avatar(m.name, m.color, 32),
          h('div', { class: 'grow' }, h('div', { class: 'row between', style: { flexWrap: 'nowrap' } }, h('b', { class: 'truncate' }, m.name, m.member_id === state.member?.id ? ' (you)' : ''), h('span', { class: 'small nowrap' }, `${fmtNum(m.clicks)} click${m.clicks === 1 ? '' : 's'}`)), h('div', { class: 'bar' }, h('i', { style: { width: (m.clicks / top) * 100 + '%' } })), h('div', { class: 'small muted' }, `${m.links} item${m.links === 1 ? '' : 's'} shared`))))
          : h('div', { class: 'muted small' }, 'Nobody has shared yet. Press Share on an item to get your own link.'),
          basis('Clicks on each person’s own short link. Link previews and bots can add a few.'))));
}
