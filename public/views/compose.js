import { h, state, get, post, put, api, mount, modal, toast, guard, field, sel, netInfo, netTile, avatar, pageHead, empty, promptBox, toInput, fromInput, fmtDateTime, zparts, zToEpoch, DOW, hourLabel, icon } from '../ui.js';
import { cropImage, canCrop } from './_crop.js';
import { bumpBadges } from '../app.js';

const seg = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : null;
const glen = (s) => (seg ? [...seg.segment(s)].length : [...s].length);
const URL_RE = /https?:\/\/[^\s<>"')\]]+/g;
const lenFor = (net, t) => (netInfo(net).urlWeight ? glen(t.replace(URL_RE, '')) + (t.match(URL_RE) || []).length * netInfo(net).urlWeight : glen(t));
const isVideo = (m) => /^video/.test(m.mime);
const thumb = (m) => (isVideo(m) ? h('video', { src: `/media/${m.id}/x`, muted: true }) : h('img', { src: `/media/${m.id}/x`, alt: m.alt || '' }));
// Links and hashtags stand out in previews, the way networks show them.
const rich = (t) => t.split(/(https?:\/\/[^\s]+|#[\p{L}\p{N}_]+|@[\p{L}\p{N}_.]+)/gu).map((x, i) => (i % 2 ? h('span', { class: 'lk' }, x) : x));

export default async function render(root, ctx) {
  const editId = ctx.params[0] ? +ctx.params[0] : null;
  if (!['owner', 'editor'].includes(state.member?.role)) return mount(root, pageHead('Compose'), empty('Your role cannot write posts', 'Ask an owner to make you an editor. You can still see the calendar and approvals.', h('a', { class: 'btn', href: '#/calendar' }, 'Open calendar'), 'compose'));
  const accounts = state.accounts.filter((a) => a.active && !state.boot.networks[a.network]?.messaging);
  if (!accounts.length) return mount(root, pageHead('Compose'), empty('Connect an account first', 'Add an account (practice mode is safe to start with) so you have somewhere to post.', h('a', { class: 'btn primary', href: '#/accounts?add=1' }, 'Add account'), 'plug'));
  const [campaigns, categories, library] = await Promise.all([get('/r/campaigns'), get('/r/categories'), get('/r/media')]);
  const needsReview = !!state.ws.require_approval && state.member?.role === 'editor';
  const draftKey = `pf_draft_${state.ws.id}`;

  const S = { selected: new Set(), body: '', overrides: {}, media: [], first_comment: '', link: '', link_mode: '', campaign_id: '', category_id: '', recycle_days: 0, mode: 'queue', when: '', tab: 'all', preview: null, settings: {} };
  let restored = false;
  if (editId) {
    const p = await get('/posts/' + editId);
    Object.assign(S, { body: p.body, first_comment: p.first_comment, link: p.link, link_mode: p.link_mode, campaign_id: p.campaign_id || '', category_id: p.category_id || '', recycle_days: p.recycle_days, title: p.title, notes: p.notes, when: p.scheduled_at ? toInput(p.scheduled_at) : '', mode: 'schedule' });
    p.targets.forEach((t) => { S.selected.add(t.account_id); if (t.body_override) S.overrides[t.account_id] = t.body_override; if (t.settings && Object.keys(t.settings).length) S.settings[t.account_id] = { ...t.settings }; });
    // Only the newest files are listed; an older attachment must not drop off when the post is saved.
    S.media = p.media.map((id) => library.find((m) => m.id === id) || { id, filename: `File ${id}`, mime: '' });
  } else {
    let pre = null, saved = null;
    try { pre = JSON.parse(sessionStorage.getItem('pf_prefill') || 'null'); sessionStorage.removeItem('pf_prefill'); } catch { /* ignore */ }
    try { saved = JSON.parse(localStorage.getItem(draftKey) || 'null'); } catch { /* ignore */ }
    // From the browser extension: added to whatever is already being written, never over it.
    if (ctx.query.share) {
      pre = { ...pre, append: ctx.query.share.slice(0, 4000) };
      history.replaceState(null, '', '#/compose'); // so a reload does not add it again
    }
    if (saved && !pre?.body) {
      restored = true;
      const { selected = [], media = [], ...rest } = saved;
      Object.assign(S, rest);
      S.selected = new Set(selected.filter((id) => accounts.some((a) => a.id === id)));
      S.media = media.map((id) => library.find((m) => m.id === id)).filter(Boolean);
    }
    if (pre?.body) S.body = pre.body;
    if (pre?.link) S.link = pre.link;
    if (pre?.campaign) S.campaign_id = pre.campaign;
    if (pre?.append && !S.body.includes(pre.append)) S.body = S.body.trim() ? `${S.body.trimEnd()}\n\n${pre.append}` : pre.append;
    if (pre?.media) S.media = [...S.media, ...pre.media.map((id) => library.find((m) => m.id === id)).filter((m) => m && !S.media.some((x) => x.id === m.id))];
    if (pre?.accounts) S.selected = new Set(pre.accounts.filter((id) => accounts.some((a) => a.id === id)));
    if (pre?.when) { S.when = toInput(pre.when); S.mode = 'schedule'; }
    if (!S.selected.size && accounts.length === 1) S.selected.add(accounts[0].id);
  }

  const selAccs = () => accounts.filter((a) => S.selected.has(a.id));
  const textFor = (a) => S.overrides[a.id] ?? S.body;
  const cur = () => (S.tab === 'all' ? S.body : S.overrides[S.tab] ?? S.body);
  const setCur = (v) => { if (S.tab === 'all') S.body = v; else S.overrides[S.tab] = v; };
  const over = () => selAccs().filter((a) => lenFor(a.network, textFor(a)) > netInfo(a.network).limit);

  // ---------- autosave (this device only; new posts) ----------
  const savedNote = h('span', { class: 'small muted', role: 'status' });
  function autosave() {
    if (editId) return;
    const has = S.body.trim() || S.media.length || S.link || S.first_comment;
    try {
      if (!has) { localStorage.removeItem(draftKey); savedNote.textContent = ''; return; }
      const { tab, preview, ...keep } = S;
      localStorage.setItem(draftKey, JSON.stringify({ ...keep, selected: [...S.selected], media: S.media.map((m) => m.id) }));
      savedNote.textContent = 'Kept on this device';
    } catch { /* storage unavailable: nothing to keep */ }
  }

  // ---------- accounts ----------
  const accBox = h('div', { class: 'acc-pick', role: 'group', 'aria-label': 'Accounts to post to' });
  function toggle(ids, on) { ids.forEach((id) => (on ? S.selected.add(id) : S.selected.delete(id))); if (!S.selected.has(S.tab)) S.tab = 'all'; drawAccounts(); drawEditor(); drawSettings(); refresh(); drawTimes(); }
  function drawAccounts() {
    const all = selAccs().length === accounts.length;
    mount(accBox, accounts.map((a) => { const on = S.selected.has(a.id); return h('button', { class: 'acc' + (a.ready ? '' : ' warn'), 'aria-pressed': String(on), title: `${a.name} · ${netInfo(a.network).label}${a.ready ? '' : ' (connection not finished)'}`, onclick: () => toggle([a.id], !on) },
      h('span', { class: 'acc-ico' }, netTile(a.network, 34), on ? h('span', { class: 'tick' }, icon('check')) : null), h('span', { class: 'acc-name truncate' }, a.name)); }),
    accounts.length > 1 ? h('button', { class: 'btn ghost sm', onclick: () => toggle(accounts.map((a) => a.id), !all) }, all ? 'Clear' : 'Select all') : null);
  }

  // ---------- editor ----------
  const ta = h('textarea', { 'aria-label': 'Post text', placeholder: 'What would you like to share?', oninput: () => { setCur(ta.value); grow(); refresh(); } });
  const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.max(180, ta.scrollHeight + 2) + 'px'; };
  const tabHost = h('div'), mediaHost = h('div', { class: 'attach' }), counterHost = h('div', { class: 'row', style: { gap: '6px' } }), checksHost = h('div', { class: 'checks', 'aria-live': 'polite' });
  const fileInput = h('input', { type: 'file', multiple: true, accept: 'image/*,video/mp4,video/quicktime,video/webm', class: 'hidden', onchange: async (e) => { await addFiles(e.target.files); e.target.value = ''; } });
  let uploading = 0;
  async function addFiles(files) {
    uploading++; drawBar();
    for (const f of files) {
      savedNote.textContent = `Uploading ${f.name}…`;
      const m = await guard(() => api('POST', '/media/upload', f, { raw: true, headers: { 'x-filename': encodeURIComponent(f.name || 'pasted.png'), 'content-type': 'application/octet-stream' } }));
      if (m) { S.media.push(m); library.unshift(m); }
    }
    uploading--;
    savedNote.textContent = '';
    drawMedia(); refresh(); drawBar();
  }
  const tool = (ico, label, run) => h('button', { class: 'btn ghost sm', title: label, 'aria-label': label, onclick: run }, icon(ico), h('span', { class: 'tool-label' }, label));
  const editor = h('div', { class: 'writer',
    ondragover: (e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); editor.classList.add('drop'); } },
    ondragleave: (e) => { if (!editor.contains(e.relatedTarget)) editor.classList.remove('drop'); },
    ondrop: (e) => { if (!e.dataTransfer.files.length) return; e.preventDefault(); editor.classList.remove('drop'); addFiles(e.dataTransfer.files); },
    onpaste: (e) => { const f = [...e.clipboardData.files]; if (f.length) { e.preventDefault(); addFiles(f); } } },
    tabHost, ta, mediaHost,
    h('div', { class: 'writer-bar' }, tool('upload', 'Upload', () => fileInput.click()), tool('library', 'Library', pickMedia), tool('smile', 'Emoji', emojiPicker), tool('hash', 'Hashtags', hashtagTool), tool('bulb', 'Write help', helperTool), tool('file', 'Templates', snippetTool), fileInput, h('span', { class: 'right' }), counterHost),
    h('div', { class: 'drop-hint' }, icon('upload', 28), 'Drop images or video to attach'));

  function drawEditor() {
    ta.value = cur();
    const many = selAccs().length > 1;
    mount(tabHost, many ? h('div', { class: 'tabs', role: 'tablist' }, [['all', 'All accounts'], ...selAccs().map((a) => [a.id, a.name])].map(([k, l]) => h('button', { role: 'tab', 'aria-selected': String(S.tab === k), onclick: () => { S.tab = k; if (k !== 'all') S.preview = k; drawEditor(); drawPreview(); ta.focus(); } }, l, k !== 'all' && S.overrides[k] != null ? h('i', { class: 'edited', title: 'Custom text' }) : null))) : null,
      S.tab !== 'all' ? h('div', { class: 'small muted row', style: { padding: '8px 16px 0' } }, S.overrides[S.tab] != null ? 'This account has its own text.' : 'Type to give this account its own text.', S.overrides[S.tab] != null ? h('button', { class: 'btn ghost sm', onclick: () => { delete S.overrides[S.tab]; drawEditor(); refresh(); } }, 'Use the shared text') : null) : null);
    requestAnimationFrame(grow);
  }
  function drawMedia() {
    mount(mediaHost, S.media.map((m) => h('figure', {}, thumb(m),
      // The cropped copy takes the original's place in this post.
      canCrop(m) ? h('button', { class: 'crop-btn', 'aria-label': `Crop or resize ${m.filename}`, onclick: () => cropImage(m, (saved) => { library.unshift(saved); S.media = S.media.map((x) => (x.id === m.id ? saved : x)); drawMedia(); refresh(); }) }, 'Crop') : null,
      h('button', { class: 'x', 'aria-label': `Remove ${m.filename}`, onclick: () => { S.media = S.media.filter((x) => x.id !== m.id); drawMedia(); refresh(); } }, icon('close', 14)),
      isVideo(m) ? null : h('button', { class: 'alt' + (m.alt ? ' has' : ''), onclick: async () => { const v = await promptBox('Alt text', { label: 'Describe the image for people who cannot see it', value: m.alt || '', multiline: true }); if (v === null) return; m.alt = v; await guard(() => put('/r/media/' + m.id, { alt: v })); drawMedia(); refresh(); } }, m.alt ? ['ALT', icon('check', 11)] : '+ ALT'))));
  }
  async function pickMedia() {
    const chosen = new Set(S.media.map((m) => m.id));
    const grid = h('div', { class: 'media-grid' });
    const draw = () => mount(grid, library.map((m) => h('button', { class: 'media-tile' + (chosen.has(m.id) ? ' sel' : ''), 'aria-pressed': String(chosen.has(m.id)), style: { padding: 0, textAlign: 'left' }, onclick: () => { chosen.has(m.id) ? chosen.delete(m.id) : chosen.add(m.id); draw(); } }, thumb(m), h('div', { class: 'cap' }, m.filename))));
    draw();
    modal('Choose media', library.length ? grid : empty('No media yet', 'Upload, drag or paste a file into the writing box.'), { wide: true, actions: [{ label: 'Cancel' }, { label: 'Attach', kind: 'primary', run: () => { S.media = [...S.media.filter((m) => chosen.has(m.id)), ...library.filter((m) => chosen.has(m.id) && !S.media.some((x) => x.id === m.id))]; drawMedia(); refresh(); } }] });
  }

  // ---------- writing tools ----------
  function insert(txt) { const s = ta.selectionStart ?? ta.value.length; ta.setRangeText(txt, s, ta.selectionEnd ?? s, 'end'); setCur(ta.value); ta.focus(); grow(); refresh(); }
  function emojiPicker() {
    const set = '😀 😂 😍 🙏 👏 🔥 ✨ 🎉 💡 ❤️ 👍 🚀 ☕ 📣 ✅ 👉 📍 🛍️ 🎁 🌟'.split(' ');
    const close = modal('Emoji', h('div', { class: 'row' }, set.map((e) => h('button', { class: 'btn ghost', style: { fontSize: '22px', minWidth: '46px', minHeight: '46px' }, onclick: () => { close(); insert(e); } }, e))));
  }
  async function hashtagTool() {
    const r = await guard(() => get('/hashtags/suggest', { text: cur() }));
    if (!r) return;
    const mk = (tag, why) => h('button', { class: 'chip', title: why, onclick: () => insert((ta.value && !/\s$/.test(ta.value) ? ' ' : '') + '#' + tag + ' ') }, '#' + tag);
    modal('Hashtags', h('div', {},
      r.mine.length ? h('div', {}, h('h3', 'From your results'), h('div', { class: 'row' }, r.mine.map((m) => mk(m.tag, m.why))), h('p', { class: 'hint' }, 'Hashtags on your better-performing posts. A hint, not a promise.')) : null,
      r.fromText.length ? h('div', { style: { marginTop: '12px' } }, h('h3', 'Words from your draft'), h('div', { class: 'row' }, r.fromText.map((m) => mk(m.tag, m.why)))) : null,
      h('div', { style: { marginTop: '12px' } }, h('h3', 'Saved groups'), r.groups.length ? r.groups.map((g) => h('div', { class: 'row', style: { marginBottom: '6px' } }, h('b', g.name), h('span', { class: 'muted small grow' }, g.tags), h('button', { class: 'btn sm', onclick: () => insert('\n\n' + g.tags) }, 'Insert'))) : h('div', { class: 'muted small' }, 'None yet. Create groups in Library > Hashtags.'))));
  }
  async function snippetTool() {
    const list = await get('/r/snippets', { kind: 'caption' });
    const close = modal('Caption templates', list.length ? h('div', { class: 'list' }, list.map((s) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', s.name), h('div', { class: 'small muted' }, s.body.slice(0, 100))), h('button', { class: 'btn sm primary', onclick: () => { close(); insert(s.body); } }, 'Insert')))) : empty('No templates yet', 'Save reusable captions in Library > Templates.'));
  }
  function helperTool() {
    const net = selAccs().find((a) => a.id === S.tab)?.network || selAccs()[0]?.network || 'other';
    const out = h('div', { class: 'col', style: { marginTop: '14px' } });
    const run = async (action, extra = {}) => {
      if (!cur().trim() && !(action === 'ai' && instr.value.trim())) return mount(out, h('div', { class: 'note' }, state.boot.ai ? 'Write a first line, or say what the post is about and press the AI button.' : 'Write a first line, then choose a tool.'));
      mount(out, h('div', { class: 'sk', style: { height: '70px' } }));
      const r = await guard(() => post('/helper', { action, text: cur(), network: net, ...extra }));
      if (!r) return mount(out);
      mount(out, h('div', { class: 'small muted' }, r.source === 'ai' ? 'AI drafts. Check facts before using.' : 'Built-in templates (no AI). Edit to taste.'),
        r.options.map((o) => h('div', { class: 'card', style: { padding: '12px' } }, h('div', { style: { whiteSpace: 'pre-wrap', marginBottom: '8px' } }, o), h('button', { class: 'btn sm primary', onclick: () => { close(); setCur(o); ta.value = o; grow(); refresh(); } }, 'Use this'))));
    };
    const instr = h('input', { type: 'text', placeholder: state.boot.ai ? 'e.g. friendlier, or: a post about our new opening hours' : 'Add an API key in Settings to enable AI', disabled: !state.boot.ai });
    const close = modal('Writing help', h('div', {},
      h('div', { class: 'row' }, [['shorten', 'Shorten to fit'], ['hook', 'Hook ideas'], ['cta', 'Add a call to action'], ['thread', 'Split into thread'], ['hashtags', 'Suggest hashtags']].map(([a, l]) => h('button', { class: 'chip', onclick: () => run(a) }, l))),
      h('div', { class: 'row', style: { marginTop: '12px' } }, h('div', { class: 'grow' }, instr), h('button', { class: 'btn primary', disabled: !state.boot.ai, onclick: () => run('ai', { instruction: instr.value || 'Improve this post' }) }, cur().trim() ? 'Rewrite with AI' : 'Write with AI')), out), { wide: true });
  }

  // ---------- options ----------
  const summaries = {};
  const option = (key, ico, title, ...content) => h('details', { class: 'opt' }, h('summary', {}, icon(ico), h('b', title), (summaries[key] = h('span', { class: 'sum truncate' }))), h('div', { class: 'opt-body' }, content));
  const TRACK = { '': `Workspace default (${{ utm: 'tags only', short: 'short links', none: 'off' }[state.ws.link_mode]})`, utm: 'Add UTM tags', short: 'Short link + UTM tags', none: 'Leave links alone' };
  const REPEAT = [[0, 'Do not repeat'], [30, 'Repeat in 30 days'], [60, 'Repeat in 60 days'], [90, 'Repeat in 90 days'], [180, 'Repeat in 180 days']];
  const options = h('div', { class: 'card flush opts' },
    option('link', 'link', 'Link', h('div', { class: 'grid g2', style: { gap: '12px' } },
      field('Link to include', h('input', { type: 'url', placeholder: 'https://…', value: S.link, oninput: (e) => { S.link = e.target.value; refresh(); } })),
      field('Link tracking', sel(Object.entries(TRACK), S.link_mode, (v) => { S.link_mode = v; refresh(); })))),
    option('first', 'compose', 'First comment', field('', h('input', { type: 'text', value: S.first_comment, placeholder: 'e.g. hashtags or the link', 'aria-label': 'First comment', oninput: (e) => { S.first_comment = e.target.value; refresh(); } }), 'Posted right after, on networks that support it.')),
    option('tags', 'flag', 'Campaign and category', h('div', { class: 'grid g2', style: { gap: '12px' } },
      field('Campaign', sel([['', 'None'], ...campaigns.map((c) => [c.id, c.name])], S.campaign_id, (v) => { S.campaign_id = v; refresh(); })),
      field('Category', sel([['', 'None'], ...categories.map((c) => [c.id, c.name])], S.category_id, (v) => { S.category_id = v; refresh(); })))),
    option('repeat', 'clock', 'Repeat', field('', sel(REPEAT, S.recycle_days, (v) => { S.recycle_days = +v; refresh(); }, { 'aria-label': 'Repeat' }), 'Re-queues a copy after it publishes (up to 12 times).')));
  // ---------- settings that belong to one account ----------
  const settingsHost = h('div', { class: 'col', style: { gap: '12px' } });
  const choicesCache = new Map();
  async function drawSettings() {
    const list = selAccs().filter((a) => state.boot.adapters[a.adapter]?.settings?.length);
    mount(settingsHost, list.map((a) => {
      const schema = state.boot.adapters[a.adapter].settings, mine = (S.settings[a.id] ||= {});
      const input = (f) => {
        const set = (v) => { if (v) mine[f.k] = v; else delete mine[f.k]; autosave(); };
        if (f.type === 'select') return field(f.label, sel(f.options, mine[f.k] || '', set), f.hint);
        if (f.type === 'choice') {
          const s = h('select', { 'aria-label': f.label, onchange: (e) => set(e.target.value) }, h('option', { value: '' }, 'Account’s board'));
          const fill = (rows) => { rows.forEach((c) => s.append(h('option', { value: c.id, selected: mine[f.k] === c.id }, c.name))); };
          if (choicesCache.has(a.id)) fill(choicesCache.get(a.id)); else get(`/accounts/${a.id}/choices`).then((r) => { choicesCache.set(a.id, r.choices); fill(r.choices); }).catch(() => {});
          return field(f.label, s, f.hint);
        }
        const inp = h('input', { type: f.type === 'url' ? 'url' : 'text', value: mine[f.k] || '', maxlength: f.max || 2000, placeholder: f.type === 'url' ? 'https://…' : '', 'aria-label': f.label, oninput: (e) => set(e.target.value.trim()) });
        return field(f.label, inp, f.hint);
      };
      return h('div', { class: 'card flush opts' }, h('details', { class: 'opt', open: !!Object.keys(mine).length || ['youtube', 'pinterest'].includes(a.adapter) },
        h('summary', {}, icon('flag'), h('b', `Settings for ${a.name}`), h('span', { class: 'sum truncate' }, netInfo(a.network).label)),
        h('div', { class: 'opt-body' }, h('div', { class: 'grid g2', style: { gap: '12px' } }, schema.map(input)))));
    }));
  }
  function drawSummaries() {
    summaries.link.textContent = S.link || 'None';
    summaries.first.textContent = S.first_comment || 'None';
    summaries.tags.textContent = [campaigns.find((c) => c.id == S.campaign_id)?.name, categories.find((c) => c.id == S.category_id)?.name].filter(Boolean).join(' · ') || 'None';
    summaries.repeat.textContent = REPEAT.find(([v]) => v == S.recycle_days)?.[1] || `Every ${S.recycle_days} days`;
  }

  // ---------- preview ----------
  const previewHost = h('div');
  function drawPreview() {
    const list = selAccs();
    if (!list.length) return mount(previewHost, h('div', { class: 'preview' }, empty('No preview yet', 'Pick an account to see how the post will look.', null, 'send')));
    const a = list.find((x) => x.id === S.preview) || list[0];
    const text = textFor(a), ig = a.network === 'instagram';
    const head = h('div', { class: 'pv-head' }, avatar(a.name, a.color || netInfo(a.network).color, 36), h('div', { class: 'grow' }, h('b', { class: 'truncate' }, a.name), h('div', { class: 'small muted truncate' }, `@${a.handle || a.name} · ${netInfo(a.network).label}`)));
    const media = S.media.length ? h('div', { class: 'pv-media' + (S.media.length === 1 || ig ? ' one' : '') }, S.media.slice(0, ig ? 1 : 4).map(thumb)) : netInfo(a.network).needsMedia ? h('div', { class: 'pv-need' }, icon('upload', 24), `${netInfo(a.network).label} needs an image or video`) : null;
    const body = h('div', { class: 'pv-text' }, text ? [ig ? h('b', (a.handle || a.name) + ' ') : null, rich(text)] : h('span', { class: 'muted' }, 'Your words appear here.'));
    mount(previewHost,
      list.length > 1 ? h('div', { class: 'row', style: { marginBottom: '10px', gap: '6px' } }, list.map((x) => h('button', { class: 'pv-tab', 'aria-pressed': String(x.id === a.id), 'aria-label': `Preview ${x.name}`, title: x.name, onclick: () => { S.preview = x.id; drawPreview(); } }, netTile(x.network, 30)))) : null,
      h('div', { class: 'preview' }, head, ig ? [media, body] : [body, media],
        ig && S.media.length > 1 ? h('div', { class: 'hint', style: { marginTop: '8px' } }, `Carousel of ${S.media.length}`) : null,
        S.first_comment ? h('div', { class: 'pv-comment small' }, h('b', 'First comment: '), S.first_comment) : null),
      h('p', { class: 'hint' }, 'An approximation. Each network renders posts its own way.' + (S.link_mode !== 'none' && (URL_RE.test(text) || S.link) ? ' Links get tracking tags when posted.' : '')));
    URL_RE.lastIndex = 0;
  }

  // ---------- checks, counters ----------
  let tmr, seq = 0;
  function refresh() {
    drawCounters(); drawPreview(); drawSummaries(); drawBar(); autosave();
    clearTimeout(tmr);
    const n = ++seq;
    tmr = setTimeout(async () => {
      if (!selAccs().length || (!S.body.trim() && !S.media.length)) return mount(checksHost);
      try {
        const res = await post('/posts/check', { body: S.body, media: S.media.map((m) => m.id), targets: selAccs().map((a) => ({ account_id: a.id, body_override: S.overrides[a.id] })) });
        if (n !== seq) return;
        const items = selAccs().flatMap((a) => (res[a.id] || []).map((c) => ({ ...c, who: selAccs().length > 1 ? a.name : '' })));
        mount(checksHost, items.length ? items.map((c) => h('div', { class: 'check-item ' + c.level }, icon(c.level === 'info' ? 'file' : 'alert', 15), h('span', {}, c.who ? h('b', c.who + ': ') : null, c.msg))) : h('div', { class: 'check-item good' }, icon('approve', 15), h('span', {}, 'Ready to go on every selected account.')));
      } catch { /* checks are advisory */ }
    }, 250);
  }
  function drawCounters() {
    mount(counterHost, selAccs().map((a) => { const n = lenFor(a.network, textFor(a)), lim = netInfo(a.network).limit; return h('span', { class: 'counter ' + (n > lim ? 'over' : n > lim * 0.9 ? 'near' : ''), title: `${a.name}: ${n} of ${lim}` }, h('i', { class: 'dot', style: { background: netInfo(a.network).color } }), lim > 9999 ? n : lim - n); }));
  }

  // ---------- action bar: when + save ----------
  const whenInput = h('input', { type: 'datetime-local', 'aria-label': 'Date and time', value: S.when, onchange: () => { S.when = whenInput.value; drawBar(); autosave(); } });
  const timesHost = h('div', { class: 'row', style: { gap: '6px' } });
  const whenRow = h('div', { class: 'when-row' }, h('div', { style: { width: '220px' } }, whenInput), timesHost);
  const modeHost = h('div', { class: 'seg', role: 'group', 'aria-label': 'When to post' });
  const why = h('div', { class: 'small muted why', role: 'status' });
  const primary = h('button', { class: 'btn primary', onclick: () => save(S.mode) });
  const draftBtn = h('button', { class: 'btn ghost', onclick: () => save('draft') }, 'Save draft');
  const reviewBtn = needsReview ? null : h('button', { class: 'btn ghost', onclick: () => save('approval') }, 'Get approval');
  const modes = [!editId && ['queue', 'Queue'], ['schedule', 'Schedule'], !needsReview && ['now', 'Now']].filter(Boolean);
  if (!modes.some(([k]) => k === S.mode)) S.mode = modes[0][0];
  let busy = false;
  function blocker() {
    if (uploading) return 'Wait for the upload to finish';
    if (!selAccs().length) return 'Pick at least one account';
    if (!S.body.trim() && !S.media.length && !Object.values(S.overrides).some((x) => x.trim())) return 'Write something or attach media';
    if (over().length) return `Too long for ${over().map((a) => a.name).join(', ')}`;
    if (S.mode === 'schedule' && !S.when) return 'Choose a date and time';
    if (S.mode === 'schedule' && fromInput(S.when) < Date.now()) return 'That time has passed';
    return '';
  }
  function drawBar() {
    mount(modeHost, modes.map(([k, l]) => h('button', { 'aria-pressed': String(S.mode === k), onclick: () => { S.mode = k; drawBar(); autosave(); } }, l)));
    whenRow.classList.toggle('hidden', S.mode !== 'schedule');
    const b = blocker();
    mount(primary, icon(S.mode === 'now' ? 'send' : S.mode === 'queue' ? 'queue' : 'calendar'), needsReview ? 'Send for approval' : { queue: 'Add to queue', schedule: 'Schedule post', now: 'Post now' }[S.mode]);
    primary.disabled = busy || !!b;
    draftBtn.disabled = busy || uploading > 0 || (!S.body.trim() && !S.media.length);
    if (reviewBtn) reviewBtn.disabled = busy || uploading > 0 || !!(b && !/date|passed/.test(b));
    why.classList.toggle('problem', !!b);
    why.textContent = b || (S.mode === 'schedule' ? `${fmtDateTime(fromInput(S.when))} · ${state.ws.tz}` : S.mode === 'queue' ? 'Uses the next free time for each account' : '');
  }
  async function save(mode) {
    if (busy || uploading) return;
    busy = true; drawBar();
    const body = { id: editId || undefined, mode, title: S.title, notes: S.notes, body: S.body, media: S.media.map((m) => m.id), first_comment: S.first_comment, link: S.link, link_mode: S.link_mode, campaign_id: S.campaign_id || null, category_id: S.category_id || null, recycle_days: +S.recycle_days || 0,
      targets: selAccs().map((a) => ({ account_id: a.id, body_override: S.overrides[a.id] || '', settings: S.settings[a.id] || {} })), scheduled_at: S.when ? fromInput(S.when) : null };
    if (needsReview && mode === 'now') body.mode = 'approval';
    const r = await guard(() => post('/posts/save', body));
    busy = false;
    if (!r) return drawBar();
    try { if (!editId) localStorage.removeItem(draftKey); } catch { /* ignore */ }
    toast({ queue: `Queued ${r.length} post${r.length > 1 ? 's' : ''}`, schedule: needsReview ? 'Sent for approval' : 'Scheduled', now: 'Sending now…', approval: 'Sent for approval', draft: 'Draft saved' }[body.mode]);
    bumpBadges();
    location.hash = '#/calendar';
  }
  async function drawTimes() {
    const acc = selAccs()[0];
    try {
      const bt = await get('/analytics/besttimes', acc ? { account_id: acc.id } : undefined);
      const mine = bt.best.length >= 3, list = mine ? bt.best : bt.starter || [], t0 = zparts(Date.now());
      const next = (dow, hour) => { for (let d = 0; d < 8; d++) { const x = zparts(zToEpoch(t0.y, t0.mo, t0.d + d, 12, 0)); if (x.dow === dow) { const at = zToEpoch(x.y, x.mo, x.d, hour, 0); if (at > Date.now() + 600000) return at; } } return null; };
      mount(timesHost, h('span', { class: 'small muted', title: bt.basis }, mine ? 'Your best times:' : 'Starter ideas (not measured for you):'),
        list.slice(0, 3).map((c) => { const at = next(c.dow, c.hour); return at ? h('button', { class: 'chip', onclick: () => { S.when = whenInput.value = toInput(at); drawBar(); autosave(); } }, `${DOW[c.dow]} ${hourLabel(c.hour)}`) : null; }));
    } catch { mount(timesHost); }
  }

  const discard = async () => { try { localStorage.removeItem(draftKey); } catch { /* ignore */ } render(root, ctx); };
  const view = h('div', { onkeydown: (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !primary.disabled) { e.preventDefault(); save(S.mode); } } },
    pageHead(editId ? 'Edit post' : 'New post', '', savedNote, h('a', { class: 'btn ghost', href: '#/calendar' }, 'Close')),
    restored ? h('div', { class: 'note row', style: { marginBottom: '14px' } }, h('span', { class: 'grow' }, 'This is the post you had not saved yet.'), h('button', { class: 'btn sm', onclick: discard }, 'Start fresh')) : null,
    h('div', { class: 'compose' },
      h('div', { class: 'col gap-lg' },
        h('div', {}, h('div', { class: 'lbl', style: { marginBottom: '8px' } }, 'Post to'), accBox),
        editor, checksHost, settingsHost, options,
        h('div', { class: 'actionbar' }, whenRow, h('div', { class: 'row', style: { gap: '6px' } }, modeHost, h('span', { class: 'right' }), draftBtn, reviewBtn, primary), why)),
      h('aside', { class: 'pv-col', 'aria-label': 'Preview' }, h('div', { class: 'lbl', style: { marginBottom: '8px' } }, 'Preview'), previewHost)));
  mount(root, view);
  drawAccounts(); drawEditor(); drawSettings(); drawMedia(); refresh(); drawTimes();
  if (!editId && window.matchMedia('(pointer: fine)').matches) requestAnimationFrame(() => ta.focus());
}
