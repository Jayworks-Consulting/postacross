import { h, state, get, post, put, del, mount, empty, guard, toast, modal, menu, field, basis, ago, fmtDate, fmtNum, confirmBox, copy, icon, skeleton } from '../ui.js';

const RANGES = [[7, '7 days'], [30, '30 days'], [90, '90 days']];
const TONE = { positive: ['good', 'Positive'], neutral: ['', 'Neutral'], negative: ['bad', 'Negative'] };
const STOP = new Set('the a an and or but of to in on at for with from by is are was were be as it its this that these those you your we our they their has have had will would can could not no new says say after over about into than more most how what when where who why which his her all one two out up down also just get got amid per via vs'.split(' '));
const canEdit = () => ['owner', 'editor'].includes(state.member?.role);
const isSample = (u) => u.includes('example.com/sample');
let view = { days: 30, monitor: 0, tone: '', show: 'all' };

export default async function render(root) {
  let data, monitors, q = '', seq = 0;
  const body = h('div'), headActions = h('div', { class: 'row' });

  async function load() {
    const n = ++seq;
    const wait = setTimeout(() => { if (n === seq) mount(body, skeleton()); }, 160);
    const r = await Promise.all([get('/r/monitors'), get('/listening', { days: view.days, monitor: view.monitor || undefined })]);
    clearTimeout(wait);
    if (n !== seq) return;
    [monitors, data] = r;
    draw();
  }

  // ---------- monitors ----------
  function editor(m) {
    const n = h('input', { type: 'text', value: m?.name || '', placeholder: 'e.g. Our brand' });
    const words = h('input', { type: 'text', value: m?.query || '', placeholder: '"Acme Bakery" OR acmebakery' });
    const news = h('input', { type: 'checkbox', checked: m ? m.sources.includes('news') : true }), red = h('input', { type: 'checkbox', checked: m ? m.sources.includes('reddit') : true });
    const quote = h('button', { class: 'perm', onclick: () => { const v = words.value.trim(); if (v && !v.startsWith('"')) words.value = `"${v}"`; words.focus(); } }, 'Exact phrase');
    const or = h('button', { class: 'perm', onclick: () => { words.value = words.value.trim() + ' OR '; words.focus(); } }, 'Add an alternative (OR)');
    const minus = h('button', { class: 'perm', onclick: () => { words.value = words.value.trim() + ' -'; words.focus(); } }, 'Leave a word out');
    modal(m ? 'Edit monitor' : 'New monitor', h('div', {}, field('Name', n), field('Search words', words, 'Add your brand, product names and common misspellings.'), h('div', { class: 'row', style: { gap: '6px', margin: '-6px 0 14px' } }, quote, or, minus),
      h('div', { class: 'lbl', style: { marginBottom: '6px' } }, 'Where to look'), h('label', { class: 'check' }, news, 'News articles (Google News)'), h('label', { class: 'check', style: { marginTop: '8px' } }, red, 'Reddit posts'),
      basis('PostAcross sends these words to the sources you tick. It finds public results only.')), { actions: [{ label: 'Cancel' }, { label: m ? 'Save' : 'Create and search', kind: 'primary', run: async () => {
      const sources = [news.checked && 'news', red.checked && 'reddit'].filter(Boolean);
      if (!sources.length) { toast('Tick at least one place to look', true); return false; }
      const b = { name: n.value, query: words.value, sources };
      const r = await guard(() => (m ? put('/r/monitors/' + m.id, b) : post('/r/monitors', b)), m ? 'Saved' : undefined);
      if (!r) return false;
      if (!m) { view.monitor = r.id; runOne(r); } else load();
    } }] });
  }
  async function runOne(m) {
    toast(`Searching for “${m.name}”…`);
    const r = await guard(() => post(`/monitors/${m.id}/run`));
    if (r) toast(`${r.added} new mention${r.added === 1 ? '' : 's'}${r.errors.length ? ' · ' + r.errors[0] : ''}`, r.errors.length > 0);
    load();
  }
  async function runAll(btn) {
    btn.disabled = true;
    let added = 0, failed = 0;
    for (const m of monitors.filter((x) => x.active && (!view.monitor || x.id === view.monitor))) { const r = await guard(() => post(`/monitors/${m.id}/run`)); if (r) { added += r.added; failed += r.errors.length; } else failed++; }
    btn.disabled = false;
    toast(`${added} new mention${added === 1 ? '' : 's'}${failed ? ` · ${failed} search${failed === 1 ? '' : 'es'} failed` : ''}`, !!failed);
    load();
  }

  // ---------- one mention ----------
  const update = async (m, change, message) => { if (await guard(() => put('/r/mentions/' + m.id, change), message)) load(); };
  function item(m) {
    const link = /^https?:/.test(m.url) && !isSample(m.url);
    const reply = () => { sessionStorage.setItem('pf_prefill', JSON.stringify({ append: `Thanks for the mention, ${m.source}!`, link: link ? m.url : '' })); location.hash = '#/compose'; };
    return h('article', { class: `card mention ${m.sentiment}${m.status === 'new' ? ' fresh' : ''}` },
      h('div', { class: 'row', style: { flexWrap: 'nowrap', gap: '8px' } }, h('span', { class: 'small muted grow truncate' }, `${m.source} · ${fmtDate(m.published_at)} · ${m.monitor_name}${isSample(m.url) ? ' · sample' : ''}`),
        canEdit() ? h('button', { class: 'badge tone ' + TONE[m.sentiment]?.[0], title: 'Estimated from wording. Press to correct it.', 'aria-haspopup': 'menu', onclick: (e) => menu(e.currentTarget, Object.entries(TONE).map(([k, [, l]]) => ({ label: l, run: () => update(m, { sentiment: k }, 'Tone corrected') }))) }, TONE[m.sentiment]?.[1] || '–') : h('span', { class: 'badge ' + TONE[m.sentiment]?.[0] }, TONE[m.sentiment]?.[1])),
      link ? h('a', { class: 'article-title', href: m.url, target: '_blank', rel: 'noopener' }, m.title, ' ', icon('arrow', 13)) : h('div', { class: 'article-title' }, m.title),
      m.snippet ? h('div', { class: 'small muted clamp' }, m.snippet) : null,
      canEdit() ? h('div', { class: 'row', style: { marginTop: '10px', gap: '6px' } }, h('button', { class: 'btn sm primary', onclick: reply }, 'Respond'),
        h('button', { class: 'btn sm', 'aria-pressed': String(m.status === 'saved'), onclick: () => update(m, { status: m.status === 'saved' ? 'seen' : 'saved' }, m.status === 'saved' ? 'Removed from saved' : 'Saved') }, icon('star', 14), m.status === 'saved' ? 'Saved' : 'Save'),
        h('button', { class: 'btn ghost sm', onclick: async () => { if (await guard(() => post('/r/ideas', { text: `${m.title}\n${link ? m.url : ''}`.trim(), link: link ? m.url : '' }), 'Added to Ideas')) update(m, { status: 'seen' }); } }, 'To ideas'),
        h('span', { class: 'right' }), link ? h('button', { class: 'btn ghost sm', onclick: () => copy(m.url) }, 'Copy link') : null,
        h('button', { class: 'btn ghost sm', onclick: () => update(m, { status: m.status === 'hidden' ? 'seen' : 'hidden' }, m.status === 'hidden' ? 'Restored' : 'Hidden') }, m.status === 'hidden' ? 'Restore' : 'Not relevant')) : null);
  }

  // ---------- page ----------
  const feed = h('div', { class: 'col' });
  function drawFeed() {
    const list = data.mentions.filter((m) => (view.show === 'hidden' ? m.status === 'hidden' : m.status !== 'hidden' && (view.show !== 'saved' || m.status === 'saved'))).filter((m) => (!view.tone || m.sentiment === view.tone) && (!q || `${m.title} ${m.snippet} ${m.source}`.toLowerCase().includes(q)));
    mount(feed, list.length ? list.map(item) : empty(q || view.tone || view.show !== 'all' ? 'Nothing matches' : 'No mentions in this period', q || view.tone || view.show !== 'all' ? null : 'Press “Search now”, or choose a longer period.', null, 'radar'));
  }
  // Words that keep appearing, leaving out common words and the ones you searched for.
  function topWords() {
    const own = new Set(monitors.flatMap((m) => m.query.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []));
    const count = new Map();
    for (const m of data.mentions.filter((x) => x.status !== 'hidden')) for (const w of new Set(`${m.title.replace(/ - [^-]+$/, '')} ${m.snippet}`.toLowerCase().match(/[\p{L}]{3,}/gu) || [])) if (!STOP.has(w) && !own.has(w)) count.set(w, (count.get(w) || 0) + 1);
    return [...count].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 14);
  }
  function chart() {
    const found = Object.fromEntries(data.byDay.map((d) => [d.day, d.n]));
    const size = view.days > 31 ? 7 : 1, cols = [];
    for (let i = view.days - 1; i >= 0; i--) {
      const t = Date.now() - i * 864e5, idx = Math.floor((view.days - 1 - i) / size);
      cols[idx] ||= { from: t, n: 0 }; cols[idx].n += found[new Date(t).toISOString().slice(0, 10)] || 0;
    }
    const max = Math.max(1, ...cols.map((c) => c.n));
    const readout = h('div', { class: 'readout small muted', 'aria-live': 'polite' }, 'Hover or focus a column for its count.');
    const label = (c) => `${size > 1 ? 'Week of ' : ''}${fmtDate(c.from)}: ${c.n} mention${c.n === 1 ? '' : 's'}`;
    return h('div', {}, readout, h('div', { class: 'cols short' }, cols.map((c) => h('button', { class: 'col-b', 'aria-label': label(c), onmouseenter: () => { readout.textContent = label(c); }, onfocus: () => { readout.textContent = label(c); }, onclick: () => { readout.textContent = label(c); } }, h('i', { style: { height: (c.n / max) * 100 + '%' } })))),
      h('div', { class: 'row between small muted', style: { marginTop: '6px' } }, h('span', fmtDate(cols[0].from)), h('span', 'Today')));
  }
  function draw() {
    mount(headActions, monitors.length && canEdit() ? h('button', { class: 'btn', onclick: (e) => runAll(e.currentTarget) }, icon('radar'), 'Search now') : null,
      canEdit() ? h('button', { class: 'btn primary', onclick: () => editor() }, icon('plus'), 'New monitor') : null);
    if (!monitors.length) return mount(body, h('div', { class: 'card' }, empty('Find out who is talking about you', 'Create a monitor for your brand, a product or a competitor. PostAcross searches news sites and Reddit: a sample of the web, not every mention.', canEdit() ? h('button', { class: 'btn primary', onclick: () => editor() }, 'Create my first monitor') : null, 'radar')));
    const total = data.total, s = data.sentiment, change = data.previous ? ((total - data.previous) / data.previous) * 100 : null;
    const current = monitors.find((m) => m.id === view.monitor);
    const words = topWords();
    const chip = (id, label, extra) => h('button', { class: 'chip', 'aria-pressed': String(view.monitor === id), onclick: () => { view.monitor = id; load(); } }, label, extra);
    mount(body,
      h('div', { class: 'row', style: { marginBottom: '14px', gap: '8px' } }, chip(0, 'All monitors'), monitors.map((m) => chip(m.id, m.name, m.last_error ? h('i', { class: 'warn-dot', title: m.last_error }) : null)), h('span', { class: 'right' }),
        h('div', { class: 'seg' }, RANGES.map(([v, l]) => h('button', { 'aria-pressed': String(view.days === v), onclick: () => { view.days = v; load(); } }, l)))),
      current ? h('div', { class: 'card monitor-bar' }, h('div', { class: 'grow' }, h('code', { class: 'small' }, current.query), h('div', { class: 'small ' + (current.last_error ? 'bad-text' : 'muted') }, current.last_error || (current.last_run ? 'Searched ' + ago(current.last_run) : 'Not searched yet'))),
        canEdit() ? [h('button', { class: 'btn sm', onclick: () => runOne(current) }, 'Search now'), h('button', { class: 'btn ghost sm icon', 'aria-label': 'Monitor actions', 'aria-haspopup': 'menu', onclick: (e) => menu(e.currentTarget, [{ label: 'Edit', icon: 'compose', run: () => editor(current) },
          { label: current.active ? 'Stop automatic searching' : 'Search automatically', icon: 'clock', run: async () => { if (await guard(() => put('/r/monitors/' + current.id, { active: !current.active }), 'Saved')) load(); } },
          { label: 'Delete', icon: 'close', danger: true, run: async () => { if (await confirmBox('Delete this monitor and its mentions?', 'Delete') && await guard(() => del('/r/monitors/' + current.id), 'Deleted')) { view.monitor = 0; load(); } } }]) }, icon('more'))] : null) : null,
      h('div', { class: 'grid g-main' },
        h('div', {}, h('div', { class: 'row lib-bar' }, h('div', { class: 'seg' }, [['all', 'All'], ['saved', 'Saved'], ['hidden', 'Hidden']].map(([k, l]) => h('button', { 'aria-pressed': String(view.show === k), onclick: (e) => { view.show = k; [...e.target.parentNode.children].forEach((b) => b.setAttribute('aria-pressed', String(b === e.target))); drawFeed(); } }, l))),
          h('div', { class: 'grow', style: { minWidth: '160px' } }, h('input', { type: 'search', placeholder: 'Search mentions…', 'aria-label': 'Search mentions', value: q, oninput: (e) => { q = e.target.value.toLowerCase(); drawFeed(); } }))), feed),
        h('div', { class: 'col gap-lg' },
          h('section', { class: 'card' }, h('div', { class: 'big' }, fmtNum(total)), h('div', { class: 'small muted' }, `mention${total === 1 ? '' : 's'} in ${view.days} days`),
            h('div', { class: 'delta ' + (change == null ? 'none' : '') }, change == null ? 'No earlier mentions to compare' : `${change >= 0 ? 'Up' : 'Down'} ${Math.abs(change).toFixed(0)}% on the ${view.days} days before`), chart()),
          h('section', { class: 'card' }, h('h2', 'Tone'), h('div', { class: 'mix' }, ['positive', 'neutral', 'negative'].map((k) => h('i', { style: { width: ((s[k] || 0) / Math.max(1, total)) * 100 + '%', background: k === 'positive' ? 'var(--good)' : k === 'negative' ? 'var(--bad)' : 'var(--line-2)' } }))),
            Object.entries(TONE).map(([k, [kind, l]]) => h('button', { class: 'tone-row', 'aria-pressed': String(view.tone === k), onclick: (e) => { view.tone = view.tone === k ? '' : k; e.currentTarget.parentNode.querySelectorAll('.tone-row').forEach((b) => b.setAttribute('aria-pressed', 'false')); e.currentTarget.setAttribute('aria-pressed', String(view.tone === k)); drawFeed(); } }, h('span', { class: 'badge ' + kind }, l), h('b', fmtNum(s[k] || 0)))),
            basis('An estimate from simple word lists. Press a mention’s tone to correct it.')),
          words.length ? h('section', { class: 'card' }, h('h2', 'Words that come up'), h('div', { class: 'row', style: { gap: '6px' } }, words.map(([w, n]) => h('span', { class: 'flow-chip' }, w, h('b', n))))) : null,
          data.topSources.length ? h('section', { class: 'card' }, h('h2', 'Where'), data.topSources.map((x) => h('div', { class: 'bar-row' }, h('div', { class: 'row between small', style: { flexWrap: 'nowrap' } }, h('span', { class: 'truncate' }, x.source), h('b', x.n)), h('div', { class: 'bar' }, h('i', { style: { width: (x.n / data.topSources[0].n) * 100 + '%' } }))))) : null,
          basis(data.basis))));
    drawFeed();
  }
  mount(root, h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', 'Listening'), h('p', 'Public mentions of your brand, products and competitors.')), headActions), body);
  await load();
}
