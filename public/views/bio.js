import { h, state, get, post, put, del, mount, empty, guard, toast, sel, copy, confirmBox, promptBox, field, fmtNum, icon } from '../ui.js';

const THEMES = [['Midnight', '#0f172a', '#f8fafc', '#14b8a6'], ['Paper', '#faf7f2', '#1c1917', '#b45309'], ['Snow', '#ffffff', '#111827', '#111827'], ['Forest', '#0f2a1d', '#ecfdf3', '#4ade80'], ['Berry', '#2a0a1e', '#fdf2f8', '#f472b6'], ['Ocean', '#082f49', '#f0f9ff', '#38bdf8']];
const SHAPES = [['pill', 'Rounded'], ['square', 'Square'], ['outline', 'Outline']];
const slugify = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const validUrl = (u) => /^(https?:\/\/[^\s]+\.[^\s]+|https?:\/\/localhost|mailto:\S+@\S+|tel:[+\d][\d ()-]+)/i.test(String(u || '').trim());
const drafts = new Map(); // unpublished edits, kept while the app is open
let chosen = null;

export default async function render(root) {
  const canEdit = ['owner', 'editor'].includes(state.member?.role);
  const pages = await get('/r/bio_pages');
  const redo = () => render(root);
  const head = (...actions) => h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', 'Link in bio'), h('p', 'One page of links for your social profiles, with click counts.')), actions);

  const create = async (name) => {
    const taken = new Set(pages.map((p) => p.slug));
    let slug = slugify(name) || 'my-page', n = 2;
    while (taken.has(slug)) slug = `${slugify(name)}-${n++}`;
    // Addresses are shared by all workspaces, so one may be taken by a page not listed here.
    const make = () => post('/r/bio_pages', { title: name, slug, bio: '', theme: { bg: '#0f172a', fg: '#f8fafc', accent: state.ws.color, style: 'pill' }, links: [] });
    const p = await guard(async () => {
      for (let i = 0; i < 20; i++) {
        try { return await make(); } catch (e) { if (!/already taken/.test(e.message)) throw e; slug = `${slugify(name) || 'my-page'}-${n++}`; }
      }
      return make();
    }, 'Page created');
    if (p) { chosen = p.id; redo(); }
  };
  if (!pages.length) return mount(root, head(), h('div', { class: 'card' }, empty('Make your link page', 'Put one address in your Instagram, TikTok or X bio and list everything you want people to visit.', canEdit ? h('button', { class: 'btn primary', onclick: () => create(state.ws.brand_name || state.ws.name) }, icon('plus'), 'Create my page') : null, 'link')));

  const saved = pages.find((p) => p.id === chosen) || pages[0];
  chosen = saved.id;
  const stats = await get(`/bio/${saved.id}/stats`);

  // Every link gets a permanent number so its click count follows it when links are reordered.
  const original = JSON.parse(JSON.stringify(saved));
  original.theme ||= {}; original.links ||= [];
  let visible = 0, next = Math.max(999, ...original.links.map((l) => l.k || 0), ...Object.keys(stats.byIndex).map(Number));
  original.links = original.links.map((l) => ({ ...l, k: l.k ?? (l.label && l.url && l.active !== false ? visible++ : ++next) }));
  const D = drafts.get(saved.id) || JSON.parse(JSON.stringify(original));
  drafts.set(saved.id, D);
  const newKey = () => Math.max(999, next, ...D.links.map((l) => l.k || 0)) + 1;
  const publicUrl = () => `${(state.ws.public_base_url || location.origin).replace(/\/+$/, '')}/b/${D.slug}`;

  const linksHost = h('div'), preview = h('div', { class: 'bio-screen' }), bar = h('div'), urlHost = h('div');
  const changed = () => JSON.stringify(D) !== JSON.stringify(original);
  const touch = () => { drawPreview(); drawBar(); };

  function drawPreview() {
    const t = D.theme, bg = t.bg || '#0f172a', fg = t.fg || '#f8fafc', ac = t.accent || '#14b8a6';
    const links = D.links.filter((l) => l.label && l.url && l.active !== false);
    Object.assign(preview.style, { background: bg, color: fg });
    mount(preview, h('div', { class: 'bio-av', style: { background: ac, color: bg } }, (D.title || '?').trim()[0]?.toUpperCase()), h('b', { class: 'bio-title' }, D.title), D.bio ? h('p', {}, D.bio) : null,
      links.length ? links.map((l) => h('div', { class: 'bio-link', style: { borderColor: ac, background: t.style === 'outline' ? 'transparent' : ac, color: t.style === 'outline' ? ac : bg, borderRadius: t.style === 'square' ? '6px' : '999px' } }, l.label)) : h('p', {}, 'Your links appear here.'),
      h('small', {}, 'Made with PostAcross'));
  }
  function drawBar() {
    mount(bar, changed() && canEdit ? h('div', { class: 'savebar' }, h('span', { class: 'grow' }, 'Your live page has not changed yet.'),
      h('button', { class: 'btn ghost', onclick: () => { drafts.delete(saved.id); redo(); } }, 'Discard'), h('button', { class: 'btn primary', onclick: publish }, 'Publish changes')) : null);
  }
  async function publish() {
    if (!D.title.trim()) return toast('Give the page a title', true);
    const half = D.links.find((l) => l.active !== false && (l.label || l.url) && !(l.label && validUrl(l.url)));
    if (half) return toast(`Finish or hide the link “${half.label || half.url}”. It needs a name and a full address like https://example.com`, true);
    const r = await guard(() => put('/r/bio_pages/' + saved.id, { title: D.title, bio: D.bio, slug: D.slug, theme: D.theme, links: D.links.filter((l) => l.label || l.url), active: D.active }), 'Published');
    if (r) { drafts.delete(saved.id); redo(); }
  }

  // ---------- links ----------
  let dragging = null;
  const move = (from, to) => { if (to < 0 || to >= D.links.length || from === to) return; const [x] = D.links.splice(from, 1); D.links.splice(to, 0, x); drawLinks(); touch(); };
  function drawLinks() {
    const max = Math.max(1, ...D.links.map((l) => stats.byIndex[l.k] || 0));
    mount(linksHost, D.links.length ? D.links.map((l, i) => {
      const clicks = stats.byIndex[l.k] || 0;
      const warn = h('div', { class: 'small bad-text' });
      const check = () => { warn.textContent = l.url && !validUrl(l.url) ? 'Use a full address, like https://example.com' : ''; };
      const row = h('div', { class: 'link-card' + (l.active === false ? ' off' : '') },
        h('button', { class: 'grip', 'aria-label': `Move link ${i + 1}. Use the arrow keys.`, draggable: canEdit, ondragstart: (e) => { dragging = i; e.dataTransfer.setData('text/plain', String(i)); e.dataTransfer.effectAllowed = 'move'; },
          onkeydown: (e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); const to = i + (e.key === 'ArrowUp' ? -1 : 1); move(i, to); linksHost.querySelectorAll('.grip')[to]?.focus(); } } }, icon('queue')),
        h('div', { class: 'grow col', style: { gap: '6px' } },
          h('input', { type: 'text', value: l.label, placeholder: 'Button text', 'aria-label': 'Button text', disabled: !canEdit, oninput: (e) => { l.label = e.target.value; touch(); } }),
          h('input', { type: 'url', value: l.url, placeholder: 'https://…', 'aria-label': 'Address', disabled: !canEdit, oninput: (e) => { l.url = e.target.value.trim(); check(); touch(); }, onblur: (e) => { if (l.url && !/^[a-z]+:/i.test(l.url) && l.url.includes('.')) { l.url = 'https://' + l.url; e.target.value = l.url; check(); touch(); } } }),
          warn,
          h('div', { class: 'row', style: { gap: '8px', flexWrap: 'nowrap' } }, h('div', { class: 'bar grow' }, h('i', { style: { width: (clicks / max) * 100 + '%' } })), h('span', { class: 'small muted nowrap' }, `${fmtNum(clicks)} click${clicks === 1 ? '' : 's'}`))),
        canEdit ? h('div', { class: 'col', style: { alignItems: 'center', gap: '8px' } }, h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: l.active !== false, 'aria-label': `Show ${l.label || 'this link'}`, onchange: (e) => { l.active = e.target.checked; drawLinks(); touch(); } }),
          h('button', { class: 'btn ghost sm icon', 'aria-label': `Remove ${l.label || 'link'}`, onclick: async () => { if (clicks && !(await confirmBox(`Remove “${l.label}”? Its ${clicks} clicks will no longer be shown.`, 'Remove'))) return; D.links.splice(i, 1); drawLinks(); touch(); } }, icon('close'))) : null);
      row.addEventListener('dragover', (e) => { if (dragging !== null) { e.preventDefault(); row.classList.add('over'); } });
      row.addEventListener('dragleave', () => row.classList.remove('over'));
      row.addEventListener('drop', (e) => { e.preventDefault(); row.classList.remove('over'); if (dragging !== null) move(dragging, i); dragging = null; });
      check();
      return row;
    }) : h('div', { class: 'muted small', style: { padding: '8px 0' } }, 'No links yet. Add your shop, website or booking page.'));
  }
  const addLink = () => { D.links.push({ k: newKey(), label: '', url: '', active: true }); drawLinks(); touch(); linksHost.querySelector('.link-card:last-child input')?.focus(); };

  // ---------- look ----------
  const lookHost = h('div');
  function drawLook() {
    const t = D.theme;
    const colour = (k, label) => h('label', { class: 'colour' }, h('input', { type: 'color', value: t[k] || '#000000', disabled: !canEdit, 'aria-label': label, oninput: (e) => { t[k] = e.target.value; touch(); }, onchange: drawLook }), h('span', {}, label));
    mount(lookHost, h('div', { class: 'theme-row' }, THEMES.map(([name, bg, fg, accent]) => h('button', { class: 'bio-theme', disabled: !canEdit, 'aria-pressed': String(t.bg === bg && t.accent === accent), onclick: () => { Object.assign(t, { bg, fg, accent }); drawLook(); touch(); } }, h('span', { class: 'swatch-card', style: { background: bg } }, h('i', { style: { background: accent } }), h('i', { style: { background: accent } })), name))),
      h('div', { class: 'row', style: { gap: '18px', margin: '14px 0' } }, colour('bg', 'Background'), colour('fg', 'Text'), colour('accent', 'Buttons')),
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Button shape' }, SHAPES.map(([k, l]) => h('button', { 'aria-pressed': String((t.style || 'pill') === k), disabled: !canEdit, onclick: () => { t.style = k; drawLook(); touch(); } }, l))));
  }

  function drawUrl() {
    mount(urlHost, h('div', { class: 'row', style: { gap: '8px' } }, h('span', { class: 'status ' + (saved.active ? 'good' : 'off') }, saved.active ? 'Live' : 'Hidden'), h('code', { class: 'grow truncate' }, publicUrl()),
      h('button', { class: 'btn sm', onclick: () => copy(publicUrl()) }, 'Copy'), h('a', { class: 'btn sm', href: `/b/${saved.slug}`, target: '_blank', rel: 'noopener' }, 'Open', icon('arrow', 14))),
      state.ws.public_base_url ? null : h('div', { class: 'hint', style: { marginTop: '6px' } }, 'Only this computer can open this address. Set a public address in Settings > Publishing before putting it in your bio.'));
  }

  mount(root,
    head(pages.length > 1 ? h('div', { style: { width: '200px' } }, sel(pages.map((p) => [p.id, p.title]), saved.id, (v) => { chosen = +v; redo(); }, { 'aria-label': 'Page' })) : null,
      canEdit ? h('button', { class: 'btn', onclick: async () => { const t = await promptBox('New page', { label: 'Name for the new page', required: true, ok: 'Create' }); if (t) create(t.trim()); } }, icon('plus'), 'New page') : null),
    h('div', { class: 'build' },
      h('div', { class: 'col gap-lg' },
        h('div', { class: 'card' }, urlHost),
        h('section', { class: 'card' }, h('h2', 'Profile'), field('Title', h('input', { type: 'text', value: D.title, disabled: !canEdit, oninput: (e) => { D.title = e.target.value; touch(); } })),
          field('Short bio', h('textarea', { rows: 2, maxlength: 200, disabled: !canEdit, oninput: (e) => { D.bio = e.target.value; touch(); } }, D.bio || '')),
          field('Page address', h('div', { class: 'row', style: { flexWrap: 'nowrap' } }, h('span', { class: 'muted nowrap' }, '/b/'), h('input', { type: 'text', value: D.slug, disabled: !canEdit, oninput: (e) => { D.slug = e.target.value; touch(); }, onblur: (e) => { D.slug = slugify(e.target.value) || saved.slug; e.target.value = D.slug; touch(); } })), D.slug !== saved.slug ? 'Changing the address breaks links you have already shared.' : 'Lowercase letters, numbers and hyphens.')),
        h('section', { class: 'card' }, h('div', { class: 'row between' }, h('h2', 'Links'), h('span', { class: 'small muted' }, `${fmtNum(stats.total)} click${stats.total === 1 ? '' : 's'} in total`)), linksHost, canEdit ? h('button', { class: 'btn', style: { marginTop: '8px' }, onclick: addLink }, icon('plus'), 'Add link') : null),
        h('section', { class: 'card' }, h('h2', 'Look'), lookHost),
        canEdit ? h('div', { class: 'card' }, h('label', { class: 'switch-row' }, h('span', { class: 'grow' }, h('b', 'Page is live'), h('span', { class: 'hint', style: { display: 'block' } }, 'Switch off to hide it without losing anything.')), h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: !!D.active, onchange: (e) => { D.active = e.target.checked ? 1 : 0; touch(); } })),
          h('button', { class: 'btn sm danger', style: { marginTop: '14px' }, onclick: async () => { if (await confirmBox('Delete this page and its click history?', 'Delete') && await guard(() => del('/r/bio_pages/' + saved.id), 'Deleted')) { drafts.delete(saved.id); chosen = null; redo(); } } }, 'Delete page')) : null,
        bar),
      h('aside', { class: 'build-side' }, h('div', { class: 'lbl', style: { marginBottom: '6px' } }, 'Live preview'), h('div', { class: 'phone-frame' }, preview), h('p', { class: 'hint', style: { textAlign: 'center' } }, 'Updates as you type. Visitors see changes after you publish.'))));
  drawUrl(); drawLinks(); drawLook(); touch();
}
