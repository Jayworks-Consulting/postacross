import { h, state, post, mount, guard, toast, download, basis, icon, netTile, fmtDateTime, toInput, confirmBox } from '../ui.js';

const csvCell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const toCsv = (rows) => rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

// Cells pasted straight from Excel or Google Sheets arrive separated by tabs; some Excel files use semicolons.
function toCommaCsv(text) {
  const first = text.split(/\r?\n/, 1)[0];
  const sep = first.includes('\t') ? '\t' : !first.includes(',') && first.includes(';') ? ';' : ',';
  if (sep === ',') return text;
  const rows = [[]]; let cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { rows[rows.length - 1].push(cell); cell = ''; }
    else if (c === '\n') { rows[rows.length - 1].push(cell); cell = ''; rows.push([]); }
    else if (c !== '\r') cell += c;
  }
  rows[rows.length - 1].push(cell);
  return rows.map((r) => r.map((v) => (/[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v)).join(',')).join('\n');
}

export default async function render(root) {
  const accounts = state.accounts.filter((a) => a.active !== 0);
  let result = null, problemsOnly = false, seq = 0, timer, busy = false;
  const out = h('div', { class: 'col', 'aria-live': 'polite' });

  function template() {
    const names = accounts.map((a) => a.name);
    const soon = (days, time) => `${toInput(Date.now() + days * 864e5).slice(0, 10)} ${time}`;
    download('postacross-posts.csv', toCsv([['text', 'accounts', 'datetime', 'link', 'first_comment', 'status'],
      ['Fresh batch just landed. #coffee', names.slice(0, 2).join('|') || 'Instagram', soon(7, '09:00'), '', '', ''],
      ['Behind the scenes (goes in the next queue time)', names[0] || 'LinkedIn', '', 'https://example.com/blog', '', ''],
      ['An idea to finish later', names[0] || 'Facebook', '', '', '', 'draft']]), 'text/csv');
  }

  const area = h('textarea', { rows: 8, class: 'mono', 'aria-label': 'Spreadsheet rows', placeholder: 'text,accounts,datetime\n"Fresh batch just landed",' + (accounts[0]?.name || 'Instagram') + ',2030-01-15 09:00' });
  const changed = () => { seq++; clearTimeout(timer); result = null; draw(); timer = setTimeout(check, 500); };
  area.addEventListener('input', changed);

  async function take(file) {
    if (!file) return;
    if (/\.xlsx?$/i.test(file.name)) return toast('Save the spreadsheet as CSV first, or copy the cells and paste them here', true);
    if (file.size > 2e6) return toast('That file is too large. Up to 500 rows at a time.', true);
    area.value = await file.text();
    clearTimeout(timer); result = null; await check();
  }
  async function check() {
    const n = ++seq, csv = toCommaCsv(area.value.trim());
    if (!csv || !csv.includes('\n')) { result = null; return draw(); }
    const r = await guard(() => post('/posts/bulk', { csv, dry: true }));
    if (n !== seq) return;
    result = r; problemsOnly = false; draw();
  }
  async function create() {
    if (busy || !result) return;
    const ready = result.rows.filter((r) => !r.errors.length);
    const scheduled = ready.filter((r) => r.mode !== 'draft').length;
    const skipped = result.rows.length - ready.length;
    busy = true;
    try {
      if (!(await confirmBox(`Create posts from ${ready.length} row${ready.length === 1 ? '' : 's'}?${scheduled ? ` ${scheduled} will ${result.review ? 'go for approval' : 'be scheduled to publish'}.` : ''}${skipped ? ` ${skipped} with problems will be left out.` : ''}`, 'Create posts'))) return;
      const done = await guard(() => post('/posts/bulk', { csv: toCommaCsv(area.value.trim()), dry: false }));
      if (!done) return;
      area.value = ''; result = { done }; draw();
    } finally { busy = false; }
  }
  function downloadSkipped(rows) {
    const cols = Object.keys(rows[0].source);
    download('postacross-rows-to-fix.csv', toCsv([[...cols, 'problem'], ...rows.map((r) => [...cols.map((c) => r.source[c]), r.errors.join('; ')])]), 'text/csv');
  }

  const rowView = (r) => h('div', { class: 'bulk-row' },
    h('span', { class: 'small muted', title: 'Row in your spreadsheet' }, '#' + r.row),
    h('div', { style: { minWidth: 0 } }, h('div', { class: 'clamp' }, r.text || h('span', { class: 'muted' }, '(no text)')),
      h('div', { class: 'row', style: { gap: '4px', marginTop: '4px' } }, r.accounts.map((a) => h('span', { title: a.name }, netTile(a.network, 18)))),
      r.errors.map((t) => h('div', { class: 'small bad-text' }, 'Problem: ' + t)), r.warnings.map((t) => h('div', { class: 'small muted' }, 'Check: ' + t))),
    h('div', { class: 'bulk-when' }, r.errors.length ? h('span', { class: 'badge bad' }, 'Left out') : h('span', { class: 'badge ' + (r.mode === 'draft' ? '' : 'good') }, r.mode === 'draft' ? 'Draft' : r.mode === 'queue' ? 'Next queue time' : 'Scheduled'), h('div', { style: { marginTop: '4px' } }, r.at ? fmtDateTime(r.at) : '')));

  function draw() {
    if (result?.done) {
      const d = result.done, bad = d.rows.filter((r) => r.errors.length);
      return mount(out, h('section', { class: 'card' }, h('h2', `Created from ${d.created} row${d.created === 1 ? '' : 's'}`),
        h('div', { class: 'row' }, h('a', { class: 'btn primary', href: d.review ? '#/approvals' : '#/calendar' }, d.review ? 'Open Approvals' : 'See the calendar'), bad.length ? h('button', { class: 'btn', onclick: () => downloadSkipped(bad) }, `Download the ${bad.length} row${bad.length === 1 ? '' : 's'} to fix`) : null),
        bad.length ? [h('p', { class: 'small muted', style: { marginTop: '12px' } }, 'Fix these and upload only that file, so the others are not created twice.'), bad.map(rowView)] : null));
    }
    if (!result) return mount(out, h('section', { class: 'card' }, h('p', { class: 'muted small', style: { margin: 0 } }, area.value.trim() ? 'Checking… (the first line must be the column names, with at least one post under it)' : 'Your rows appear here to check before anything is created.')));
    const bad = result.rows.filter((r) => r.errors.length), ready = result.rows.length - bad.length;
    const list = problemsOnly ? bad : result.rows;
    mount(out, h('section', { class: 'card' },
      h('div', { class: 'row between' }, h('h2', { style: { margin: 0 } }, 'Check before creating'), h('div', { class: 'row', style: { gap: '6px' } }, h('span', { class: 'badge good' }, `${ready} ready`), bad.length ? h('button', { class: 'chip', 'aria-pressed': String(problemsOnly), onclick: () => { problemsOnly = !problemsOnly; draw(); } }, `${bad.length} with problems`) : null)),
      result.review && ready ? h('div', { class: 'note', style: { marginTop: '10px' } }, 'Posts from editors go for approval before they are published.') : null,
      h('div', { style: { margin: '6px 0 12px' } }, list.slice(0, 500).map(rowView)),
      h('div', { class: 'row' }, h('button', { class: 'btn primary', disabled: !ready, onclick: create }, ready ? `Create posts from ${ready} row${ready === 1 ? '' : 's'}` : 'Nothing ready yet'), h('span', { class: 'small muted' }, 'Nothing has been created yet.'))));
  }

  const drop = h('div', { class: 'drop' }, h('b', 'Drop a CSV file here'), h('div', { class: 'small muted' }, 'or paste cells copied from Excel or Google Sheets into the box below'),
    h('div', { class: 'row' }, h('label', { class: 'btn' }, icon('upload', 14), 'Choose file', h('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv', class: 'hidden', onchange: (e) => { take(e.target.files[0]); e.target.value = ''; } }))));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); take(e.dataTransfer.files[0]); });

  const col = (name, text) => h('div', { style: { padding: '5px 0' } }, h('code', {}, name), h('div', { class: 'small muted' }, text));
  mount(root,
    h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', 'Bulk upload'), h('p', 'Create up to 500 posts from one spreadsheet. You check every row first.')),
      h('button', { class: 'btn', onclick: template }, icon('file', 14), 'Download template')),
    accounts.length ? null : h('div', { class: 'note warn', style: { marginBottom: '14px' } }, 'Add an account first, so rows have somewhere to go. ', h('a', { href: '#/accounts' }, 'Go to Accounts')),
    h('div', { class: 'grid g-main', style: { alignItems: 'start' } },
      h('div', { class: 'col' }, h('section', { class: 'card' }, drop, area), out),
      h('div', { class: 'col' },
        h('section', { class: 'card' }, h('h3', 'Columns'), col('text', 'The post itself.'), col('accounts', 'Account names, handles or networks. Separate several with |'), col('datetime', `Like 2030-01-15 09:00, in ${state.ws.tz}. Leave empty to use the next queue time.`), col('link, first_comment', 'Optional.'), col('status', 'Write draft to save without scheduling.'),
          basis('A row with a mistake is left out and explained, never guessed. Pictures and videos cannot be added by spreadsheet: add them by editing the post.')),
        accounts.length ? h('section', { class: 'card' }, h('h3', 'Your account names'), accounts.map((a) => h('div', { class: 'row', style: { gap: '8px', padding: '4px 0', flexWrap: 'nowrap' } }, netTile(a.network, 20), h('span', { class: 'truncate' }, a.name)))) : null)));
  draw();
}
