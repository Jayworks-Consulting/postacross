// "What is working": competitors' posts for a month, and what drew the most response.
import { h, state, get, post, del, mount, empty, guard, toast, modal, field, sel, basis, fmtNum, fmtDate, netTile, netInfo, confirmBox, icon, sourceBadge } from '../ui.js';

const canEdit = () => ['owner', 'editor'].includes(state.member?.role);
const view = { month: '', network: '' };
const monthName = (m) => new Date(m + '-15T12:00:00').toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const lastMonths = (current) => { const [y, m] = current.split('-').map(Number); return [0, 1, 2].map((i) => new Date(Date.UTC(y, m - 1 - i, 15)).toISOString().slice(0, 7)); };
const times = (x) => (x == null ? 'n/a' : `${x}x usual`);

export default async function working(root, tabs, redo) {
  const query = { network: view.network, ...(view.month ? { month: view.month } : {}) };
  const r = await get('/competitors/report', query);
  view.month = r.month;
  const current = new Date().toISOString().slice(0, 7);

  // ---------- add an account from its address ----------
  const link = h('input', { type: 'url', placeholder: 'https://instagram.com/theirname', 'aria-label': 'Profile address' });
  const add = async (e) => {
    e.preventDefault();
    if (!link.value.trim()) return link.focus();
    const btn = e.target.querySelector('button'); btn.disabled = true;
    const res = await guard(() => post('/competitors/link', { link: link.value }));
    btn.disabled = false;
    if (!res) return;
    if (res.error) toast(res.error, true);
    else if (res.automatic) toast(`Added ${res.competitor.name}: ${res.found} posts found`);
    else toast(`Added ${res.competitor.name}. This network does not share other accounts' posts, so add the ones you want by hand.`);
    view.network = '';
    redo();
  };
  const linkBox = canEdit() ? h('form', { class: 'card', style: { marginBottom: '16px' }, onsubmit: add },
    h('h2', { style: { marginTop: 0 } }, 'Add an account to watch'),
    h('div', { class: 'row', style: { gap: '8px' } }, h('div', { class: 'grow', style: { minWidth: '220px' } }, link), h('button', { class: 'btn primary', type: 'submit' }, icon('plus'), 'Add')),
    h('p', { class: 'hint', style: { marginBottom: 0 } }, 'Paste a competitor’s profile address, or your own. Instagram (business and creator accounts), Bluesky and Mastodon are read through their official services. For other networks, you add posts yourself. Nothing is scraped.')) : null;

  // ---------- add posts by hand ----------
  function addPosts(a) {
    const d = h('input', { type: 'date', value: new Date().toLocaleDateString('en-CA') });
    const url = h('input', { type: 'url', placeholder: 'https://…' }), text = h('textarea', { rows: 3, placeholder: 'What the post says' });
    const format = sel([['image', 'Single picture'], ['video', 'Video'], ['carousel', 'Carousel'], ['text', 'Text only'], ['link', 'Link'], ['other', 'Something else']], 'image');
    const [likes, comments, shares] = [0, 1, 2].map(() => h('input', { type: 'number', min: 0 }));
    const csv = h('textarea', { rows: 4, class: 'mono', 'aria-label': 'Spreadsheet rows', placeholder: 'day,url,text,format,likes,comments,shares\n2026-01-31,https://…,Our new blend,video,120,8,3' });
    modal(`Add a post by ${a.name}`, h('div', {},
      h('div', { class: 'grid g2', style: { gap: '0 12px' } }, field('Day it was posted', d), field('Kind of post', format)),
      field('Post address', url), field('Words', text),
      h('div', { class: 'grid g3', style: { gap: '0 12px' } }, field('Likes', likes), field('Comments', comments), field('Shares', shares)),
      h('details', {}, h('summary', {}, 'Paste many posts from a spreadsheet'), h('div', { style: { marginTop: '8px' } }, csv))),
      { wide: true, actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', run: async () => {
        const body = csv.value.trim() ? { csv: csv.value } : { day: d.value, url: url.value, text: text.value, format: format.value, likes: likes.value, comments: comments.value, shares: shares.value };
        const res = await guard(() => post(`/competitors/${a.id}/posts`, body)); if (!res) return false;
        if (res.errors.length) { toast(`${res.updated} saved. Row ${res.errors[0].row}: ${res.errors[0].error}`, true); if (!res.updated) return false; }
        else toast('Saved');
        redo();
      } }] });
  }
  const fetchNow = async (a, btn) => {
    btn.disabled = true;
    const res = await guard(() => post(`/competitors/${a.id}/refresh`));
    if (res) toast(`${res.found} posts read`);
    redo();
  };
  const remove = async (a) => { if (await confirmBox(`Stop watching ${a.name}? Their saved posts and figures are deleted too.`, 'Remove') && await guard(() => del('/r/competitors/' + a.id), 'Removed')) redo(); };

  const accounts = r.accounts.length ? h('div', { class: 'acct-grid', style: { marginBottom: '16px' } }, r.accounts.map((a) => h('article', { class: 'card comp' },
    h('div', { class: 'row', style: { flexWrap: 'nowrap', gap: '10px' } }, netTile(a.network, 30), h('div', { class: 'grow', style: { minWidth: 0 } }, h('h3', { class: 'truncate', style: { margin: 0 } }, a.name), h('div', { class: 'small muted truncate' }, a.handle ? '@' + a.handle.replace(/^@/, '') : netInfo(a.network)?.label))),
    h('div', { class: 'small muted' }, `${a.posts} posts this month, ${a.saved} saved in all. `, a.automatic ? (a.fetched_at ? `Last read ${fmtDate(a.fetched_at)}.` : 'Not read yet.') : 'Added by hand.'),
    a.fetch_error ? h('div', { class: 'small bad-text' }, a.fetch_error) : null,
    canEdit() ? h('div', { class: 'row', style: { gap: '6px', marginTop: 'auto' } },
      a.automatic ? h('button', { class: 'btn sm primary', onclick: (e) => fetchNow(a, e.currentTarget) }, 'Read latest posts') : null,
      h('button', { class: 'btn sm', onclick: () => addPosts(a) }, 'Add a post'),
      h('button', { class: 'btn ghost sm', onclick: () => remove(a) }, 'Remove')) : null))) : null;

  if (!r.accounts.length && !r.network) return mount(root, tabs, head(), linkBox || h('div', { class: 'card' }, empty('Nobody to watch yet', 'An editor can add competitors here.', null, 'compare')));

  function head() {
    return h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', 'Competitors'), h('p', 'See what others posted this month and what people responded to, to decide what to make next.')),
      h('div', { class: 'row', style: { gap: '8px' } },
        sel(lastMonths(current).map((m) => [m, monthName(m)]), view.month, (v) => { view.month = v; redo(); }, { 'aria-label': 'Month' }),
        sel([['', 'All networks'], ...Object.entries(state.boot.networks).filter(([k]) => k !== 'whatsapp').map(([k, v]) => [k, v.label])], view.network, (v) => { view.network = v; redo(); }, { 'aria-label': 'Network' })));
  }

  // ---------- ideas ----------
  const ideaBox = h('div', {});
  const getIdeas = async (e) => {
    const btn = e.currentTarget; btn.disabled = true;
    const res = await guard(() => post('/competitors/ideas', { month: view.month, network: view.network }));
    btn.disabled = false;
    if (res) mount(ideaBox, res.options.map((text) => h('div', { class: 'row between', style: { flexWrap: 'nowrap', gap: '10px', padding: '8px 0', borderTop: '1px solid var(--line)' } }, h('span', {}, text),
      h('button', { class: 'btn sm', onclick: async (ev) => { const b = ev.currentTarget; if (await guard(() => post('/r/ideas', { text }), 'Saved to your Library')) b.disabled = true; } }, 'Save idea'))),
      h('p', { class: 'hint' }, 'Written by AI from the figures and hashtags above, not from their words. Check them before use.'));
  };

  const directions = h('section', { class: 'card', style: { marginBottom: '16px' } }, h('h2', { style: { marginTop: 0 } }, 'Where to head next'),
    r.directions.length ? [h('ul', { class: 'stack', style: { paddingLeft: '18px' } }, r.directions.map((d) => h('li', { style: { marginBottom: '8px' } }, h('b', d.text), h('div', { class: 'small muted' }, d.why)))),
      canEdit() ? (state.boot.ai ? h('button', { class: 'btn', onclick: getIdeas }, icon('bulb'), 'Turn this into post ideas') : h('p', { class: 'small muted' }, 'Add an AI key in Settings to turn this into post ideas.')) : null, ideaBox]
      : h('p', { class: 'muted' }, r.posts ? 'Not enough posts yet to point anywhere. Three or more of a kind are needed.' : `No posts saved for ${monthName(view.month)}.`),
    basis(r.basis));

  const top = r.top.length ? h('section', { class: 'card', style: { marginBottom: '16px' } }, h('h2', { style: { marginTop: 0 } }, 'Posts people responded to most'),
    r.top.map((p) => h('div', { class: 'rank-row', style: { alignItems: 'flex-start' } }, netTile(p.network, 22),
      h('div', { class: 'grow', style: { minWidth: 0 } },
        h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } }, h('b', p.competitor), h('span', { class: 'small muted' }, `${fmtDate(p.published_at)} · ${p.format}`), sourceBadge(p.source === 'api' ? '' : p.source),
          h('span', { class: 'badge ' + (p.lift > 1.1 ? 'good' : '') }, times(p.lift)),
          canEdit() ? h('button', { class: 'btn ghost sm icon', style: { marginLeft: 'auto' }, 'aria-label': `Delete this post by ${p.competitor}`, onclick: async () => { if (await confirmBox('Delete this saved post?', 'Delete') && await guard(() => del('/competitors/posts/' + p.id), 'Deleted')) redo(); } }, icon('close', 14)) : null),
        h('div', { style: { overflowWrap: 'anywhere' } }, p.text ? (p.text.length > 220 ? p.text.slice(0, 220) + '…' : p.text) : h('span', { class: 'muted' }, 'No words')),
        h('div', { class: 'small muted' }, [p.likes != null ? `${fmtNum(p.likes)} likes` : null, p.comments != null ? `${fmtNum(p.comments)} comments` : null, p.shares != null ? `${fmtNum(p.shares)} shares` : null].filter(Boolean).join(' · '),
          p.url ? [' · ', h('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open')] : null))))) : null;

  const table = (title, rows, label) => (rows.length ? h('section', { class: 'card' }, h('h3', { style: { marginTop: 0 } }, title), h('div', { class: 'scroll-x' }, h('table', { class: 'table' },
    h('thead', {}, h('tr', {}, h('th', label), h('th', { class: 'n' }, 'Posts'), h('th', { class: 'n' }, 'Response'))),
    h('tbody', {}, rows.map((g) => h('tr', {}, h('td', g.key), h('td', { class: 'n' }, g.posts), h('td', { class: 'n' }, times(g.lift)))))))) : null);

  mount(root, tabs, head(), linkBox, accounts, directions, top,
    h('div', { class: 'grid g3', style: { alignItems: 'start' } }, table('Kind of post', r.formats, 'Kind'), table('Day of the week', r.weekdays, 'Day'), table('Hashtags', r.hashtags, 'Hashtag')));
}
