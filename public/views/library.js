import { h, state, get, post, put, del, api, mount, empty, guard, toast, modal, menu, field, sel, confirmBox, ago, copy, basis, fmtDate, icon } from '../ui.js';
import { cropImage, canCrop } from './_crop.js';

const TABS = [['ideas', 'Ideas', 'bulb'], ['media', 'Media', 'library'], ['hashtags', 'Hashtags', 'hash'], ['templates', 'Templates', 'file'], ['feeds', 'Content feeds', 'radar']];
const canEdit = () => ['owner', 'editor'].includes(state.member?.role);
const isVideo = (m) => /^video/.test(m.mime);
const size = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
// Hand something to Compose. "append" adds to an unfinished post instead of replacing it.
const useIn = (p) => { sessionStorage.setItem('pf_prefill', JSON.stringify(p)); location.hash = '#/compose'; };
const more = (label, items) => h('button', { class: 'btn ghost sm icon', 'aria-label': label, 'aria-haspopup': 'menu', onclick: (e) => menu(e.currentTarget, items) }, icon('more'));
const searchBox = (placeholder, on) => h('input', { type: 'search', placeholder, 'aria-label': placeholder, oninput: (e) => on(e.target.value.trim().toLowerCase()) });
const remove = async (question, path, done) => { if (await confirmBox(question, 'Delete') && await guard(() => del(path), 'Deleted')) done(); };
const highlight = (t) => t.split(/(\{\{\s*\w+\s*\}\}|#[\p{L}\p{N}_]+)/gu).map((x, i) => (i % 2 ? h('span', { class: 'lk' }, x) : x));

export default async function render(root, ctx) {
  let tab = TABS.some(([k]) => k === ctx.query.tab) ? ctx.query.tab : 'ideas';
  const tabHost = h('div'), host = h('div');
  let seq = 0;
  async function draw() {
    const n = ++seq;
    const [ideas_, media_, groups, snips, feeds_] = await Promise.all([get('/r/ideas', { status: 'open' }), get('/r/media'), get('/r/hashtag_groups'), get('/r/snippets'), get('/r/feeds')]);
    if (n !== seq) return;
    const counts = { ideas: ideas_.length, media: media_.length, hashtags: groups.length, templates: snips.length, feeds: feeds_.length };
    mount(tabHost, h('div', { class: 'tabs', role: 'tablist' }, TABS.map(([k, l]) => h('button', { role: 'tab', 'aria-selected': String(tab === k), onclick: () => { tab = k; history.replaceState(null, '', '#/library?tab=' + k); draw(); } }, l, h('span', { class: 'tab-n' }, counts[k])))));
    const data = { ideas: ideas_, media: media_, hashtags: groups, templates: snips, feeds: feeds_ };
    const body = await { ideas, media, hashtags, templates, feeds }[tab](data[tab], draw);
    if (n === seq) mount(host, body);
  }
  mount(root, h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', 'Library'), h('p', 'Everything you reuse, ready to drop into a post.'))), tabHost, host);
  await draw();
}

// ---------- ideas ----------
async function ideas(open, redo) {
  let q = '', archived = false, list = open;
  const grid = h('div');
  const edit = (i) => { const t = h('textarea', { rows: 4 }), l = h('input', { type: 'url', value: i.link || '', placeholder: 'https://…' }); t.value = i.text;
    modal('Edit idea', h('div', {}, field('Idea', t), field('Link (optional)', l)), { actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', run: async () => { if (!(await guard(() => put('/r/ideas/' + i.id, { text: t.value, link: l.value }), 'Saved'))) return false; redo(); } }] }); };
  const draw = () => {
    const rows = list.filter((i) => !q || i.text.toLowerCase().includes(q));
    mount(grid, rows.length ? h('div', { class: 'masonry' }, rows.map((i) => h('article', { class: 'card idea' }, h('div', { class: 'idea-text' }, i.text), i.link ? h('a', { class: 'small truncate', href: i.link, target: '_blank', rel: 'noopener' }, i.link) : null,
      h('div', { class: 'row', style: { marginTop: '10px', gap: '4px' } }, h('span', { class: 'small muted grow' }, ago(i.created_at)),
        canEdit() ? [h('button', { class: 'btn sm primary', onclick: async () => { await put('/r/ideas/' + i.id, { status: 'used' }); useIn({ append: i.text, link: i.link }); } }, 'Write post'),
          more('Idea actions', [{ label: 'Edit', icon: 'compose', run: () => edit(i) }, { label: archived ? 'Move back to ideas' : 'Mark as used', icon: 'check', run: async () => { if (await guard(() => put('/r/ideas/' + i.id, { status: archived ? 'open' : 'used' }))) redo(); } }, { label: 'Delete', icon: 'close', danger: true, run: () => remove('Delete this idea?', '/r/ideas/' + i.id, redo) }])] : null))))
      : empty(q ? 'No ideas match' : archived ? 'Nothing used yet' : 'No ideas yet', q || archived ? null : 'Jot thoughts down as they come, then turn them into posts.', null, 'bulb'));
  };
  const input = h('textarea', { rows: 2, placeholder: 'Jot an idea or paste a link, then press Enter…', 'aria-label': 'New idea' });
  const add = async () => {
    const v = input.value.trim(); if (!v) return;
    const link = v.match(/https?:\/\/\S+/)?.[0] || '';
    if (await guard(() => post('/r/ideas', { text: v, link }), 'Idea saved')) { redo(); }
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); add(); } });
  const suggest = () => {
    const topic = h('input', { type: 'text', maxlength: 500, placeholder: 'e.g. our bakery’s holiday opening hours' });
    const out = h('div', { class: 'col', style: { marginTop: '12px' } });
    let saved = 0;
    const run = async (e) => {
      const b = e.currentTarget; b.disabled = true;
      mount(out, h('div', { class: 'sk', style: { height: '70px' } }));
      const r = await guard(() => post('/helper', { action: 'ideas', topic: topic.value }));
      b.disabled = false;
      mount(out, r ? [h('div', { class: 'small muted' }, 'AI suggestions. Your topic was sent to Anthropic.'), r.options.map((o) => h('div', { class: 'card', style: { padding: '12px' } }, h('div', { style: { marginBottom: '8px' } }, o), h('button', { class: 'btn sm primary', onclick: async (ev) => { const btn = ev.currentTarget; btn.disabled = true; if (await guard(() => post('/r/ideas', { text: o }), 'Idea saved')) saved++; else btn.disabled = false; } }, 'Save idea')))] : []);
    };
    modal('Suggest ideas with AI', h('div', {}, field('What should they be about?', topic), h('button', { class: 'btn primary', onclick: run }, 'Suggest'), out), { wide: true, onClose: () => { if (saved) redo(); } });
  };
  draw();
  return h('div', {},
    canEdit() ? h('div', { class: 'capture' }, input, h('button', { class: 'btn primary', onclick: add }, icon('plus'), 'Add idea'), state.boot.ai ? h('button', { class: 'btn', onclick: suggest }, icon('bulb'), 'Suggest with AI') : null) : null,
    h('div', { class: 'row lib-bar' }, h('div', { class: 'grow', style: { maxWidth: '320px' } }, searchBox('Search ideas…', (v) => { q = v; draw(); })), h('span', { class: 'right' }),
      h('label', { class: 'check small' }, h('input', { type: 'checkbox', onchange: async (e) => { archived = e.target.checked; list = archived ? await get('/r/ideas', { status: 'used' }) : open; draw(); } }), 'Show used ideas')), grid);
}

// ---------- media ----------
async function media(list, redo) {
  let q = '', kind = '';
  const picked = new Set(), grid = h('div'), bar = h('div');
  const upload = async (files) => {
    let n = 0;
    for (const f of files) { toast(`Uploading ${f.name || 'file'}…`); if (await guard(() => api('POST', '/media/upload', f, { raw: true, headers: { 'x-filename': encodeURIComponent(f.name || 'pasted.png'), 'content-type': 'application/octet-stream' } }))) n++; }
    if (n) { toast(`${n} file${n > 1 ? 's' : ''} uploaded`); redo(); }
  };
  const file = h('input', { type: 'file', multiple: true, accept: 'image/*,video/mp4,video/quicktime,video/webm', class: 'hidden', onchange: (e) => upload([...e.target.files]) });
  const view = (m) => isVideo(m) ? h('video', { src: `/media/${m.id}/x`, muted: true }) : h('img', { src: `/media/${m.id}/x`, alt: m.alt || m.filename, loading: 'lazy' });
  function detail(m) {
    const name = h('input', { type: 'text', value: m.filename }), alt = h('textarea', { rows: 3, placeholder: 'What the picture shows' }), tags = h('input', { type: 'text', value: (m.tags || []).join(', '), placeholder: 'product, summer' });
    alt.value = m.alt || '';
    const save = async () => guard(() => put('/r/media/' + m.id, { filename: name.value, alt: alt.value, tags: tags.value.split(',').map((x) => x.trim()).filter(Boolean) }), 'Saved');
    const close = modal('File details', h('div', { class: 'media-detail' },
      h('div', { class: 'media-big' }, isVideo(m) ? h('video', { src: `/media/${m.id}/x`, controls: true }) : h('img', { src: `/media/${m.id}/x`, alt: m.alt })),
      h('div', {}, h('div', { class: 'small muted', style: { marginBottom: '10px' } }, `${size(m.size)} · added ${fmtDate(m.created_at)}`), field('Name', name), isVideo(m) ? null : field('Alt text', alt, 'Read aloud to people who cannot see the image.'), field('Tags', tags),
        h('div', { class: 'row' }, h('a', { class: 'btn sm', href: `/media/${m.id}/${encodeURIComponent(m.filename)}`, download: m.filename }, 'Download'), canEdit() && canCrop(m) ? h('button', { class: 'btn sm', onclick: async () => { await save(); close(); cropImage({ ...m, filename: name.value, alt: alt.value }, redo); } }, 'Crop or resize') : null, canEdit() ? h('button', { class: 'btn sm danger', onclick: () => remove('Delete this file? Posts that use it lose it.', '/r/media/' + m.id, () => { close(); redo(); }) }, 'Delete') : null))),
      { wide: true, actions: canEdit() ? [{ label: 'Cancel' }, { label: 'Use in a post', run: async () => { await save(); useIn({ media: [m.id] }); } }, { label: 'Save', kind: 'primary', run: async () => { if (!(await save())) return false; redo(); } }] : [] });
  }
  const drawBar = () => mount(bar, picked.size ? h('div', { class: 'ib-bulk pick-bar' }, h('b', { class: 'small' }, `${picked.size} selected`), h('span', { class: 'right' }),
    h('button', { class: 'btn sm primary', onclick: () => useIn({ media: [...picked] }) }, 'Use in a post'),
    h('button', { class: 'btn sm danger', onclick: async () => { if (!(await confirmBox(`Delete ${picked.size} file${picked.size > 1 ? 's' : ''}? Files used by a post waiting to go out are kept. Other posts lose the ones you delete.`, 'Delete'))) return; for (const id of picked) await guard(() => del('/r/media/' + id)); redo(); } }, 'Delete'),
    h('button', { class: 'btn ghost sm', onclick: () => { picked.clear(); draw(); } }, 'Clear')) : null);
  function draw() {
    const rows = list.filter((m) => (!kind || (kind === 'video') === isVideo(m)) && (!q || `${m.filename} ${m.alt} ${(m.tags || []).join(' ')}`.toLowerCase().includes(q)));
    mount(grid, rows.length ? h('div', { class: 'media-grid' }, rows.map((m) => h('figure', { class: 'asset' + (picked.has(m.id) ? ' sel' : '') },
      h('button', { class: 'asset-open', 'aria-label': `Open ${m.filename}`, onclick: () => detail(m) }, view(m), isVideo(m) ? h('span', { class: 'asset-tag' }, 'Video') : !m.alt ? h('span', { class: 'asset-tag warn' }, 'No alt text') : null),
      canEdit() ? h('input', { type: 'checkbox', class: 'asset-pick', checked: picked.has(m.id), 'aria-label': `Select ${m.filename}`, onchange: (e) => { e.target.checked ? picked.add(m.id) : picked.delete(m.id); e.target.closest('figure').classList.toggle('sel', e.target.checked); drawBar(); } }) : null,
      h('figcaption', { class: 'truncate' }, m.filename))))
      : empty(q || kind ? 'Nothing matches' : 'No media yet', q || kind ? null : 'Drop images or video anywhere on this page, or press Upload.', null, 'library'));
    drawBar();
  }
  draw();
  const zone = h('div', { class: 'dropzone',
    ondragover: (e) => { if (canEdit() && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); zone.classList.add('drop'); } },
    ondragleave: (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('drop'); },
    ondrop: (e) => { if (!e.dataTransfer.files.length || !canEdit()) return; e.preventDefault(); zone.classList.remove('drop'); upload([...e.dataTransfer.files]); } },
    h('div', { class: 'row lib-bar' }, h('div', { class: 'grow', style: { maxWidth: '320px' } }, searchBox('Search name, alt text or tag…', (v) => { q = v; draw(); })),
      h('div', { style: { width: '140px' } }, sel([['', 'All files'], ['image', 'Images'], ['video', 'Videos']], '', (v) => { kind = v; draw(); }, { 'aria-label': 'File type' })), h('span', { class: 'right' }),
      canEdit() ? h('button', { class: 'btn primary', onclick: () => file.click() }, icon('upload'), 'Upload') : null, file), bar, grid,
    h('p', { class: 'hint', style: { marginTop: '14px' } }, 'JPG, PNG, GIF and WebP up to 30 MB; MP4, MOV and WebM up to 200 MB. Each network has its own limits too. Instagram prefers JPEG.'),
    h('div', { class: 'drop-hint' }, icon('upload', 30), 'Drop to upload'));
  return zone;
}

// ---------- hashtags ----------
async function hashtags(groups, redo) {
  const stats = await get('/analytics/hashtags');
  const edit = (g) => {
    const n = h('input', { type: 'text', value: g?.name || '', placeholder: 'e.g. Coffee basics' }), t = h('textarea', { rows: 4, placeholder: 'coffee freshroast #specialtycoffee' }), count = h('div', { class: 'hint' });
    const tidy = () => [...new Set(t.value.split(/[\s,]+/).map((x) => x.replace(/^#+/, '')).filter(Boolean))].map((x) => '#' + x);
    const show = () => { count.textContent = `${tidy().length} hashtags. The # is added for you.`; };
    t.value = g?.tags || ''; t.addEventListener('input', show); show();
    modal(g ? 'Edit group' : 'New hashtag group', h('div', {}, field('Name', n), field('Hashtags', t), count), { actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', run: async () => { const b = { name: n.value, tags: tidy().join(' ') }; if (!(await guard(() => (g ? put('/r/hashtag_groups/' + g.id, b) : post('/r/hashtag_groups', b)), 'Saved'))) return false; redo(); } }] });
  };
  const max = Math.max(0.0001, ...stats.tags.map((t) => t.avgRate));
  return h('div', { class: 'grid g-main' },
    h('div', {}, canEdit() ? h('div', { class: 'row lib-bar' }, h('span', { class: 'right' }), h('button', { class: 'btn primary', onclick: () => edit() }, icon('plus'), 'New group')) : null,
      groups.length ? h('div', { class: 'col' }, groups.map((g) => { const tags = (g.tags || '').split(/\s+/).filter(Boolean); return h('article', { class: 'card' },
        h('div', { class: 'row between', style: { marginBottom: '10px' } }, h('div', {}, h('b', g.name), h('span', { class: 'small muted' }, ` · ${tags.length}`)),
          h('div', { class: 'row', style: { gap: '4px' } }, h('button', { class: 'btn sm', onclick: () => copy(g.tags) }, 'Copy'), canEdit() ? [h('button', { class: 'btn sm primary', onclick: () => useIn({ append: g.tags }) }, 'Use'), more('Group actions', [{ label: 'Edit', icon: 'compose', run: () => edit(g) }, { label: 'Delete', icon: 'close', danger: true, run: () => remove(`Delete “${g.name}”?`, '/r/hashtag_groups/' + g.id, redo) }])] : null)),
        h('div', { class: 'row', style: { gap: '6px' } }, tags.map((t) => h('span', { class: 'word' }, t)))); })) : empty('No groups yet', 'Save sets of hashtags you use together and add them with one press.', null, 'hash')),
    h('div', { class: 'card' }, h('h2', 'What has worked'), stats.tags.length ? stats.tags.slice(0, 10).map((t) => h('div', { class: 'bar-row' }, h('div', { class: 'row between' }, h('button', { class: 'perm', title: 'Copy', onclick: () => copy('#' + t.tag) }, '#' + t.tag), h('b', (t.avgRate * 100).toFixed(1) + '%')), h('div', { class: 'bar' }, h('i', { style: { width: (t.avgRate / max) * 100 + '%' } })), h('div', { class: 'small muted' }, `${t.posts} post${t.posts === 1 ? '' : 's'}`))) : h('div', { class: 'muted' }, 'Appears once published posts have results.'), basis(stats.basis)));
}

// ---------- templates ----------
async function templates(list, redo) {
  let kind = '', q = '';
  const grid = h('div');
  const edit = (s, startKind = 'reply') => {
    const n = h('input', { type: 'text', value: s?.name || '', placeholder: 'e.g. Where to buy' }), b = h('textarea', { rows: 5 }), k = sel([['reply', 'Saved reply, for the Inbox'], ['caption', 'Caption, for Compose']], s?.kind || startKind);
    b.value = s?.body || '';
    const insert = (v) => { b.setRangeText(v, b.selectionStart, b.selectionEnd, 'end'); b.focus(); };
    modal(s ? 'Edit template' : 'New template', h('div', {}, h('div', { class: 'grid g2', style: { gap: '12px' } }, field('Name', n), field('Type', k)), field('Text', b),
      h('div', { class: 'row', style: { gap: '6px' } }, h('span', { class: 'small muted' }, 'Replies can insert:'), [['First name', '{{first_name}}'], ['Handle', '{{handle}}']].map(([l, v]) => h('button', { class: 'perm', onclick: () => insert(v) }, l)))),
      { actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', run: async () => { const body = { kind: k.value, name: n.value, body: b.value }; if (!(await guard(() => (s ? put('/r/snippets/' + s.id, body) : post('/r/snippets', body)), 'Saved'))) return false; redo(); } }] });
  };
  const draw = () => {
    const rows = list.filter((s) => (!kind || s.kind === kind) && (!q || `${s.name} ${s.body}`.toLowerCase().includes(q)));
    mount(grid, rows.length ? h('div', { class: 'masonry' }, rows.map((s) => h('article', { class: 'card' }, h('div', { class: 'row between', style: { marginBottom: '8px' } }, h('b', { class: 'truncate' }, s.name), h('span', { class: 'badge ' + (s.kind === 'reply' ? 'info' : '') }, s.kind === 'reply' ? 'Reply' : 'Caption')),
      h('div', { class: 'idea-text small' }, highlight(s.body)),
      h('div', { class: 'row', style: { marginTop: '12px', gap: '4px' } }, h('button', { class: 'btn sm', onclick: () => copy(s.body) }, 'Copy'), canEdit() && s.kind === 'caption' ? h('button', { class: 'btn sm primary', onclick: () => useIn({ append: s.body }) }, 'Use') : null, h('span', { class: 'right' }),
        canEdit() ? more('Template actions', [{ label: 'Edit', icon: 'compose', run: () => edit(s) }, { label: 'Delete', icon: 'close', danger: true, run: () => remove(`Delete “${s.name}”?`, '/r/snippets/' + s.id, redo) }]) : null))))
      : empty(q || kind ? 'Nothing matches' : 'No templates yet', q || kind ? null : 'Save answers you give often and captions you reuse.', null, 'file'));
  };
  draw();
  return h('div', {}, h('div', { class: 'row lib-bar' }, h('div', { class: 'seg' }, [['', 'All'], ['reply', 'Replies'], ['caption', 'Captions']].map(([k, l]) => h('button', { 'aria-pressed': String(kind === k), onclick: (e) => { kind = k; [...e.target.parentNode.children].forEach((b) => b.setAttribute('aria-pressed', String(b === e.target))); draw(); } }, l))),
    h('div', { class: 'grow', style: { maxWidth: '280px' } }, searchBox('Search templates…', (v) => { q = v; draw(); })), h('span', { class: 'right' }), canEdit() ? h('button', { class: 'btn primary', onclick: () => edit(null, kind || 'reply') }, icon('plus'), 'New template') : null), grid);
}

// ---------- content feeds ----------
async function feeds(sources, redo) {
  let items = await get('/feed-items'), only = 0, q = '';
  const list = h('div');
  const draw = () => {
    const rows = items.filter((i) => (!only || i.feed_id === only) && (!q || `${i.title} ${i.summary}`.toLowerCase().includes(q)));
    mount(list, rows.length ? h('div', { class: 'col' }, rows.map((i) => h('article', { class: 'card article' }, h('div', { class: 'small muted' }, `${i.feed_name} · ${fmtDate(i.published_at)}`), h('a', { class: 'article-title', href: i.link, target: '_blank', rel: 'noopener' }, i.title), i.summary ? h('div', { class: 'small muted clamp' }, i.summary) : null,
      canEdit() ? h('div', { class: 'row', style: { marginTop: '10px', gap: '6px' } }, h('button', { class: 'btn sm primary', onclick: () => useIn({ append: i.title, link: i.link }) }, 'Share'), i.post_id ? h('a', { class: 'btn sm', href: '#/compose/' + i.post_id }, 'Open draft') : h('button', { class: 'btn sm', onclick: async () => { if (await guard(() => post(`/feed-items/${i.id}/draft`), 'Draft saved')) { i.status = 'drafted'; redo(); } } }, 'Make a draft'),
        h('button', { class: 'btn sm', onclick: async () => { if (await guard(() => post('/r/ideas', { text: i.title + '\n' + i.link, link: i.link }), 'Saved to Ideas')) redo(); } }, 'Save as idea'), h('span', { class: 'right' }), h('button', { class: 'btn ghost sm', onclick: async () => { if (await guard(() => put('/r/feed_items/' + i.id, { status: 'dismissed' }))) { items = items.filter((x) => x.id !== i.id); draw(); } } }, 'Hide')) : null)))
      : empty(sources.length ? 'No articles to show' : 'No feeds yet', sources.length ? 'Press Refresh on a source to fetch the latest.' : 'Follow blogs or news sites to find things worth sharing.', null, 'radar'));
  };
  const add = () => { const n = h('input', { type: 'text', placeholder: 'Industry news' }), u = h('input', { type: 'url', placeholder: 'https://example.com/feed.xml' });
    modal('Follow a source', h('div', {}, field('Name', n), field('RSS or Atom address', u, 'Most blogs and news sites publish one, often at /feed or /rss. PostAcross only reads it.')), { actions: [{ label: 'Cancel' }, { label: 'Add and fetch', kind: 'primary', run: async () => { const f = await guard(() => post('/r/feeds', { name: n.value, url: u.value })); if (!f) return false; await guard(() => post(`/feeds/${f.id}/refresh`)); redo(); } }] }); };
  const autoDraft = (f) => {
    const accts = state.accounts.filter((a) => a.active && !state.boot.networks[a.network]?.messaging), picked = new Set(f.draft_accounts || []);
    const on = h('input', { type: 'checkbox', checked: !!f.auto_draft, id: 'ad-on' }), tpl = h('textarea', { rows: 3, maxlength: 500 }, f.draft_template || '{title}');
    modal(`Drafts from ${f.name}`, h('div', { class: 'col', style: { gap: '14px' } },
      h('label', { class: 'row', for: 'ad-on', style: { gap: '8px', flexWrap: 'nowrap', alignItems: 'flex-start' } }, on, h('span', {}, h('b', 'Turn new articles into drafts'), h('span', { class: 'small muted', style: { display: 'block' } }, 'Checked every hour while PostAcross is running. Only articles that arrive after you switch this on, at most 5 per check. Nothing is ever posted: you review each draft first.'))),
      field('Wording', tpl, 'Use {title}, {summary} and {link}. The article link is also attached to the post, so you do not need {link} unless you want it in the text.'),
      field('Accounts', accts.length ? h('div', { class: 'col', style: { gap: '6px' } }, accts.map((a) => h('label', { class: 'row', style: { gap: '8px' } }, h('input', { type: 'checkbox', checked: picked.has(a.id), onchange: (e) => (e.target.checked ? picked.add(a.id) : picked.delete(a.id)) }), a.name))) : h('span', { class: 'muted small' }, 'Connect an account first.'), 'Leave all unticked to save drafts with no account, and choose later.')),
      { actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', run: async () => { if (!await guard(() => put('/r/feeds/' + f.id, { auto_draft: on.checked ? 1 : 0, draft_accounts: [...picked], draft_template: tpl.value || '{title}' }), 'Saved')) return false; redo(); } }] });
  };
  draw();
  return h('div', { class: 'grid g-main' },
    h('div', {}, h('div', { class: 'row lib-bar' }, h('div', { class: 'grow', style: { maxWidth: '320px' } }, searchBox('Search articles…', (v) => { q = v; draw(); }))), list),
    h('div', { class: 'card' }, h('div', { class: 'row between' }, h('h2', 'Sources'), canEdit() ? h('button', { class: 'btn sm primary', onclick: add }, icon('plus'), 'Follow') : null),
      sources.length ? h('div', { class: 'list' }, sources.map((f) => h('div', { class: 'row', style: { flexWrap: 'nowrap' } },
        h('button', { class: 'source', 'aria-pressed': 'false', onclick: (e) => { only = only === f.id ? 0 : f.id; e.currentTarget.closest('.list').querySelectorAll('.source').forEach((b) => b.setAttribute('aria-pressed', 'false')); e.currentTarget.setAttribute('aria-pressed', String(only === f.id)); draw(); } }, h('b', { class: 'truncate' }, f.name), h('span', { class: 'small truncate ' + (f.last_error ? 'bad-text' : 'muted') }, f.last_error || ((f.auto_draft ? 'Auto-draft on · ' : '') + (f.last_fetched ? 'Updated ' + ago(f.last_fetched) : 'Not fetched yet')))),
        canEdit() ? more(`Actions for ${f.name}`, [{ label: 'Refresh', icon: 'radar', run: async () => { const r = await guard(() => post(`/feeds/${f.id}/refresh`)); if (r) toast(`${r.added} new${r.drafted ? `, ${r.drafted} drafted` : ''}`); redo(); } }, { label: 'Auto-draft…', icon: 'file', run: () => autoDraft(f) }, { label: 'Delete', icon: 'close', danger: true, run: () => remove(`Stop following “${f.name}”?`, '/r/feeds/' + f.id, redo) }]) : null))) : h('div', { class: 'muted small' }, 'None yet.')));
}
