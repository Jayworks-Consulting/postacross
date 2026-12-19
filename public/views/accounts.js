import { h, state, get, post, put, del, mount, empty, guard, toast, modal, field, ago, fmtDateTime, confirmBox, copy, menu, icon, netTile, netInfo } from '../ui.js';
import { refreshAccounts } from '../app.js';
import { manageTemplates } from './_wa.js';
import { guide, copyRow, callback, permChips, PERMS, NEEDS, explain, fixBlock, troubleshoot } from './_guides.js';

// Which connection methods make sense for each network. Direct ones come first and are preselected.
const DIRECT = { instagram: ['instagram'], facebook: ['facebook_page'], x: ['x'], linkedin: ['linkedin', 'linkedin_page'], mastodon: ['mastodon'], bluesky: ['bluesky'], telegram: ['telegram'], discord: ['discord'], threads: ['threads'], pinterest: ['pinterest'], youtube: ['youtube'], google_business: ['google_business'], tiktok: ['tiktok'], whatsapp: ['whatsapp'] };
const SIGN_IN = { meta: 'Meta', x: 'X', linkedin: 'LinkedIn', threads: 'Threads', pinterest: 'Pinterest', youtube: 'Google', google: 'Google', tiktok: 'TikTok' };
const methodsFor = (net, keep) => [...new Set([...(DIRECT[net] || []), ...(net === 'whatsapp' ? [] : ['manual']), 'webhook', 'sandbox', ...(keep ? [keep] : [])])];
const METHOD = {
  instagram: ['Sign in through Meta', 'Posts directly. Needs your own Meta app and a public address.'], facebook_page: ['Sign in with Facebook', 'Posts directly to a Page. Needs your own Meta app.'],
  x: ['Sign in with X', 'Posts directly. Needs your own X app and a plan that allows posting.'], linkedin: ['My LinkedIn profile', 'Posts directly. Needs your own LinkedIn app.'],
  linkedin_page: ['A LinkedIn company Page', 'Needs LinkedIn’s approval for your app first.'], mastodon: ['Access token', 'Posts directly. A two-minute set-up.'], bluesky: ['App password', 'Posts directly. A two-minute set-up.'],
  telegram: ['Telegram bot', 'Posts directly to a channel or group.'], discord: ['Channel webhook', 'Posts directly to a channel.'],
  threads: ['Sign in with Threads', 'Posts directly. Needs a Meta app and a public address.'], pinterest: ['Sign in with Pinterest', 'Creates picture pins. Needs your own Pinterest app.'],
  youtube: ['Sign in with Google', 'Uploads videos. Needs your own Google project.'], google_business: ['Sign in with Google', 'Posts business updates. Needs Google’s approval first.'],
  tiktok: ['Upload to my TikTok drafts', 'You finish and post in the TikTok app.'],
  whatsapp: ['WhatsApp Business', 'Messages come into the Inbox and you answer. No feed posting. Needs a Meta app and a public address.'],
  manual: ['Remind me to post it myself', 'Works for every network. No set-up.'], webhook: ['Zapier, Make or n8n', 'Your automation tool does the posting.'], sandbox: ['Practice mode', 'Posts nowhere. Safe for trying things out.'],
};
// Fields most people leave blank; they are tucked away so the set-up shows only what matters.
const ADVANCED = ['api_version', 'config_id', 'scopes', 'signing_secret', 'service', 'privacy'];

export default async function render(root) {
  await refreshAccounts();
  const queue = await get('/queue').catch(() => []);
  const owner = state.member?.role === 'owner';
  const accs = state.accounts, A = state.boot.adapters;
  const redo = () => render(root);
  const q = new URLSearchParams(location.hash.split('?')[1] || '');

  // ---------- sign-in actions ----------
  const signInLabel = (a) => (a.oauth.connected || a.oauth.needs_pick ? 'Reconnect' : `Connect with ${SIGN_IN[a.oauth.provider]}`);
  const connect = async (a) => {
    const r = await guard(() => post(`/accounts/${a.id}/oauth/start`)); if (!r) return;
    // Show the exact redirect address first: a mismatch with the developer app's list is the most common sign-in failure.
    modal('Before you sign in', h('div', {},
      h('p', {}, 'Your developer app must list this address as a redirect or callback URL, character for character:'), copyRow('Redirect address', r.redirect),
      h('p', { class: 'hint', style: { marginTop: '10px' } }, 'If you see a redirect error, add this address in the app’s Auth settings (no trailing slash, same http or https, same host and port), save and try again.'),
      state.ws.public_base_url ? null : h('p', { class: 'hint' }, 'It uses localhost because no public address is set. Open PostAcross as http://localhost (not 127.0.0.1) while connecting.')),
      { actions: [{ label: 'Cancel' }, { label: 'Continue to sign in', kind: 'primary', run: () => { location.href = r.url; } }] });
  };
  const pickPage = async (a) => {
    const r = await guard(() => get(`/accounts/${a.id}/meta/pages`)); if (!r) return;
    if (!r.pages.length) return toast('No Pages saved. Press Reconnect and tick your Page.', true);
    const close = modal('Choose a Page', h('div', { class: 'list' }, r.pages.map((p) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', p.name), h('div', { class: 'small muted' }, p.instagram ? 'Instagram: @' + p.instagram : 'No Instagram linked')),
      h('button', { class: 'btn sm primary', disabled: p.id === r.selected, onclick: async () => { const x = await guard(() => post(`/accounts/${a.id}/meta/select`, { page_id: p.id }), 'Page saved'); if (x) { close(); redo(); } } }, p.id === r.selected ? 'In use' : 'Use this')))));
  };
  const pickChoice = async (a) => {
    const what = a.oauth.picks;
    const r = await guard(() => get(`/accounts/${a.id}/choices`)); if (!r) return;
    if (!r.choices.length) return toast(`No ${what}s saved. Press Reconnect.`, true);
    const close = modal(`Choose a ${what}`, h('div', { class: 'list' }, r.choices.map((c) => h('div', { class: 'row' }, h('b', { class: 'grow' }, c.name),
      h('button', { class: 'btn sm primary', disabled: c.id === r.selected, onclick: async () => { if (await guard(() => post(`/accounts/${a.id}/choose`, { choice: c.id }), 'Saved')) { close(); redo(); } } }, c.id === r.selected ? 'In use' : 'Use this')))));
  };
  const pick = (a) => (a.oauth.picks ? pickChoice(a) : pickPage(a));
  function tokenForm(a, done) {
    const t = h('input', { type: 'password', autocomplete: 'off', placeholder: 'EAA…', 'aria-label': 'Access token' });
    const out = h('div');
    // With auto-replies or detailed figures on, the token needs those permissions too.
    const perms = h('div', {}, permChips(a.adapter));
    Promise.all([get('/channels'), get('/stats')]).then(([ch, st]) => {
      const c = ch.find((x) => x.id === a.id), s = st.find((x) => x.id === a.id);
      perms.replaceChildren(permChips(a.adapter, [...(c?.on ? c.scopes : []), ...(s?.on && s.detail ? s.scopes : [])]));
    }).catch(() => {});
    const btn = h('button', { class: 'btn primary', onclick: async () => {
      if (!t.value.trim()) return out.replaceChildren(h('div', { class: 'note warn' }, 'Paste the token first.'));
      btn.disabled = true; btn.textContent = 'Connecting…';
      try {
        const r = await post(`/accounts/${a.id}/meta/token`, { token: t.value.trim() });
        await refreshAccounts(); done(r);
      } catch (e) { const hit = explain(e.message); out.replaceChildren(h('div', { class: 'note bad' }, e.message), hit ? fixBlock(hit) : ''); }
      btn.disabled = false; btn.textContent = 'Connect';
    } }, 'Connect');
    return h('div', {},
      h('ol', { class: 'how' },
        h('li', {}, 'Open Graph API Explorer and pick the same app (top right, “Meta App”). ', h('a', { href: 'https://developers.facebook.com/tools/explorer', target: '_blank', rel: 'noopener' }, 'Open it')),
        h('li', {}, 'Choose “User access token” and add exactly these permissions (click to copy). Remove any others.', perms),
        h('li', {}, 'Press “Generate Access Token”. On Facebook’s screen, tick your Page', a.adapter === 'instagram' ? ' and your Instagram account.' : '.'),
        h('li', {}, 'Check it: type ', h('code', 'me/accounts?fields=id,name'), ' in the query box and press Submit. Your Page should be listed.'),
        h('li', {}, 'Copy the token and paste it here. Never share it anywhere else.')),
      field('Access token', t, 'Used once to get your Page tokens, which are stored encrypted. The pasted token is not saved.'), out, btn);
  }
  const pasteToken = (a) => {
    const close = modal('Connect with an access token', tokenForm(a, async (r) => { close(); toast(r.message); await redo(); if (r.pick) { const fresh = state.accounts.find((x) => x.id === a.id); if (fresh) pickPage(fresh); } }), { wide: true });
  };
  const test = async (a, btn) => { if (btn) { btn.disabled = true; btn.textContent = 'Testing…'; } const r = await guard(() => post(`/accounts/${a.id}/test`)); if (r) toast(r.message, !r.ok); await redo(); };

  // ---------- guided set-up (add and edit) ----------
  function wizard(existing, start) {
    const D = { network: existing?.network || '', adapter: existing?.adapter || '', name: existing?.name || '', handle: existing?.handle || '', config: {} };
    const body = h('div');
    const close = modal(existing ? 'Edit account' : 'Add an account', body, { wide: true });
    const head = (n) => existing ? null : h('ol', { class: 'stepper', 'aria-label': `Step ${n} of 4` }, ['Network', 'Method', 'Details', 'Connect'].map((l, i) => h('li', { class: i + 1 < n ? 'done' : i + 1 === n ? 'on' : '' }, h('span', {}, i + 1 < n ? icon('check', 12) : i + 1), l)));
    const foot = (...btns) => h('div', { class: 'wiz-foot' }, btns);
    const chosen = () => h('div', { class: 'row', style: { marginBottom: '14px', gap: '12px', flexWrap: 'nowrap' } }, netTile(D.network, 40), h('div', { class: 'grow' }, h('b', netInfo(D.network).label), D.adapter ? h('div', { class: 'small muted' }, METHOD[D.adapter]?.[0]) : null));
    const show = (...content) => { mount(body, ...content.filter(Boolean)); body.closest('.scrim').scrollTop = 0; };

    const network = () => show(head(1), h('p', { class: 'muted' }, 'Where do you want to post?'),
      h('div', { class: 'pick-grid' }, Object.entries(state.boot.networks).map(([k, v]) => h('button', { class: 'pick', onclick: () => { D.network = k; D.adapter = ''; D.config = {}; method(); } }, netTile(k, 44), v.label))));

    const method = () => {
      const list = methodsFor(D.network, existing?.adapter);
      show(head(2), h('div', { class: 'row', style: { marginBottom: '14px', gap: '12px' } }, netTile(D.network, 40), h('b', netInfo(D.network).label)),
        h('div', { class: 'lbl', style: { marginBottom: '8px' } }, 'How should PostAcross post there?'),
        list.map((k) => h('button', { class: 'method' + (D.adapter === k ? ' on' : ''), onclick: () => { if (D.adapter !== k) D.config = {}; D.adapter = k; details(); } },
          h('span', { class: 'grow' }, h('b', METHOD[k]?.[0] || A[k].label), h('span', { class: 'hint', style: { display: 'block' } }, METHOD[k]?.[1] || A[k].help)), DIRECT[D.network]?.[0] === k ? h('span', { class: 'badge good' }, 'Direct') : null, icon('arrow'))),
        existing ? null : foot(h('button', { class: 'btn ghost', onclick: network }, 'Back')));
    };

    const details = () => {
      const ad = A[D.adapter], same = existing && existing.adapter === D.adapter;
      const saved = (f) => same && (existing.secret_fields.includes(f.k) || !!existing.config_public[f.k]);
      const nm = h('input', { type: 'text', value: D.name, placeholder: `e.g. Acme on ${netInfo(D.network).label}`, oninput: (e) => { D.name = e.target.value; } });
      const input = (f) => field(f.label + (f.secret ? ' (stored encrypted)' : ''), h('input', { type: f.secret ? 'password' : 'text', autocomplete: 'off', placeholder: saved(f) ? 'Saved. Leave blank to keep it.' : f.placeholder || '',
        value: f.secret ? D.config[f.k] || '' : D.config[f.k] ?? (same ? existing.config_public[f.k] || '' : ''), oninput: (e) => { D.config[f.k] = e.target.value.trim(); } }));
      const main = ad.fields.filter((f) => !ADVANCED.includes(f.k)), extra = ad.fields.filter((f) => ADVANCED.includes(f.k));
      const problem = h('div');
      const save = h('button', { class: 'btn primary', onclick: async () => {
        const missing = main.find((f) => !D.config[f.k] && !saved(f) && !(same && existing.config_public[f.k]));
        if (missing) return problem.replaceChildren(h('div', { class: 'note warn' }, `Fill in “${missing.label.split(' (')[0]}” first.`));
        for (const [k, what] of [['app_id', 'The Meta App ID'], ['organization_id', 'The Page ID']]) if (D.config[k] && !/^\d+$/.test(D.config[k])) return problem.replaceChildren(h('div', { class: 'note warn' }, `${what} is numbers only.`));
        if (!D.name.trim()) D.name = netInfo(D.network).label;
        save.disabled = true;
        const r = await guard(() => (existing ? put('/accounts/' + existing.id, { name: D.name, handle: D.handle, adapter: D.adapter, config: D.config }) : post('/accounts', D)));
        save.disabled = false;
        if (!r) return;
        await refreshAccounts();
        if (existing) { close(); toast('Saved'); return redo(); }
        redo(); finish(r);
      } }, existing ? 'Save changes' : 'Save and continue');
      const needsPublic = D.adapter === 'instagram' && !state.ws.public_base_url;
      show(head(3), chosen(),
        NEEDS[D.adapter] ? h('div', { class: 'need' }, icon('clock', 16), h('span', {}, NEEDS[D.adapter])) : null,
        needsPublic ? h('div', { class: 'note warn', style: { marginBottom: '10px' } }, 'No public address is set, so Instagram posts would fail. You can connect now and add it later under Settings > Publishing.') : null,
        D.adapter === 'linkedin_page' ? h('div', { class: 'note warn row', style: { marginBottom: '10px' } }, h('span', { class: 'grow' }, 'Still waiting for LinkedIn’s approval? Use reminders for this Page until then.'), h('button', { class: 'btn sm', onclick: () => { D.adapter = 'manual'; D.config = {}; details(); } }, 'Use reminders for now')) : null,
        h('div', { class: 'how-box' }, guide(D.adapter) || h('p', { class: 'muted' }, ad.help)),
        h('div', { class: 'grid g2', style: { gap: '12px', marginTop: '16px' } }, field('Display name', nm), field('Handle', h('input', { type: 'text', value: D.handle, placeholder: 'without @', oninput: (e) => { D.handle = e.target.value; } }))),
        main.map(input),
        extra.length ? h('details', { class: 'guide' }, h('summary', {}, 'Advanced (most people leave these blank)'), extra.map(input)) : null,
        problem,
        foot(h('button', { class: 'btn ghost', onclick: method }, existing ? 'Change method' : 'Back'), h('button', { class: 'btn ghost', onclick: () => troubleshoot() }, 'Help with an error'), h('span', { class: 'right' }), save));
    };

    const finish = (a) => {
      const meta = a.oauth?.provider === 'meta';
      const success = (acc, message) => show(head(4), h('div', { class: 'empty' }, h('div', { class: 'ico' }, icon('check')), h('h3', 'Connected'), h('p', message || `${acc.name} is ready. Send one short test post to be sure.`),
        h('div', { class: 'row', style: { justifyContent: 'center' } }, h('button', { class: 'btn primary', onclick: () => { close(); sessionStorage.setItem('pf_prefill', JSON.stringify({ accounts: [acc.id] })); location.hash = '#/compose'; } }, 'Write a test post'), h('button', { class: 'btn', onclick: () => { close(); redo(); } }, 'Done'))));
      if (meta) {
        const after = async (r) => { redo(); const fresh = state.accounts.find((x) => x.id === a.id) || a; if (r.pick) { close(); toast(r.message); return pickPage(fresh); } success(fresh, r.message); };
        return show(head(4), h('h3', 'Connect with an access token'), h('p', { class: 'muted' }, 'The most reliable way, and it needs no redirect address.'), h('div', { class: 'how-box' }, tokenForm(a, after)),
          h('details', { class: 'guide' }, h('summary', {}, 'Or use the Facebook sign-in window'),
            h('p', { class: 'muted' }, 'In the Meta app add this under Facebook Login > Settings > Valid OAuth Redirect URIs. If you use “Facebook Login for Business”, also create a Configuration (“User access token”) and add its ID under Advanced.'),
            copyRow('Redirect address', callback('meta')), h('button', { class: 'btn', onclick: () => { close(); connect(a); } }, 'Open sign-in window')),
          foot(h('button', { class: 'btn ghost', onclick: () => troubleshoot() }, 'Help with an error'), h('span', { class: 'right' }), h('button', { class: 'btn ghost', onclick: () => close() }, 'Finish later')));
      }
      if (a.oauth) return show(head(4), h('div', { class: 'empty' }, h('div', { class: 'ico' }, icon('plug')), h('h3', 'Now sign in'), h('p', 'Your details are saved. Sign in to give PostAcross permission to post. You will see the exact redirect address first.'),
        h('div', { class: 'row', style: { justifyContent: 'center' } }, h('button', { class: 'btn primary', onclick: () => { close(); connect(a); } }, signInLabel(a)), h('button', { class: 'btn ghost', onclick: () => close() }, 'Later'))));
      if (['sandbox', 'manual'].includes(a.adapter)) return success(a, 'It is ready to use.');
      const result = h('div');
      const btn = h('button', { class: 'btn primary', onclick: async () => { btn.disabled = true; const r = await guard(() => post(`/accounts/${a.id}/test`)); btn.disabled = false; if (!r) return; redo(); if (r.ok) return success(a, r.message); const hit = explain(r.message); result.replaceChildren(h('div', { class: 'note bad', style: { marginTop: '12px' } }, r.message), hit ? fixBlock(hit) : ''); } }, 'Test connection');
      show(head(4), h('div', { class: 'empty' }, h('div', { class: 'ico' }, icon('plug')), h('h3', 'Check the connection'), h('p', 'PostAcross will try to reach your account.'), h('div', { class: 'row', style: { justifyContent: 'center' } }, btn, h('button', { class: 'btn ghost', onclick: () => close() }, 'Later'))), result);
    };

    if (existing) (start === 'method' ? method : details)(); else network();
  }

  // ---------- cards ----------
  const status = (a) => {
    if (!a.active) return ['off', 'Switched off'];
    if (a.oauth) {
      if (a.oauth.needs_pick) return ['warn', `Choose a ${a.oauth.picks || 'Page'}`];
      if (a.oauth.expired) return ['bad', 'Expired'];
      if (!a.oauth.connected) return ['warn', 'Not connected'];
      return ['good', 'Connected'];
    }
    if (!a.ready) return ['warn', 'Finish set-up'];
    if (a.last_test_at && !a.last_test_ok) return ['bad', 'Test failed'];
    return a.adapter === 'sandbox' ? ['info', 'Practice'] : a.adapter === 'manual' ? ['info', 'Manual'] : ['good', 'Ready'];
  };
  const needsWork = (a) => a.active && ['warn', 'bad'].includes(status(a)[0]);
  const card = (a) => {
    const [kind, text] = status(a);
    const mine = queue.find((x) => x.account.id === a.id);
    const fix = !owner ? null : a.oauth?.needs_pick ? [`Choose ${a.oauth.picks || 'Page'}`, () => pick(a)] : a.oauth && (!a.oauth.connected || a.oauth.expired) ? [signInLabel(a), () => connect(a)] : !a.ready ? ['Finish set-up', () => wizard(a)] : needsWork(a) ? ['Check details', () => wizard(a)] : null;
    const more = (e) => menu(e.currentTarget, [
      { label: 'Test connection', icon: 'check', run: () => test(a) },
      { label: 'Help with an error', icon: 'alert', run: () => troubleshoot(a.last_test_ok ? '' : a.last_test_msg) },
      a.adapter === 'whatsapp' ? { label: 'Message templates', icon: 'file', run: () => manageTemplates(a) } : null,
      { label: 'Edit', icon: 'compose', run: () => wizard(a) },
      a.oauth ? { label: signInLabel(a), icon: 'plug', run: () => connect(a) } : null,
      a.oauth?.provider === 'meta' && (a.oauth.connected || a.oauth.needs_pick) ? { label: 'Choose Page', icon: 'flag', run: () => pickPage(a) } : null,
      a.oauth?.picks && a.oauth.connected ? { label: `Choose ${a.oauth.picks}`, icon: 'flag', run: () => pickChoice(a) } : null,
      a.oauth?.provider === 'meta' ? { label: 'Paste access token', icon: 'link', run: () => pasteToken(a) } : null,
      { label: a.active ? 'Switch off' : 'Switch on', icon: 'clock', run: async () => { await guard(() => put('/accounts/' + a.id, { active: !a.active }), a.active ? 'Switched off' : 'Switched on'); redo(); } },
      { label: 'Delete', icon: 'close', danger: true, run: async () => { if (await confirmBox(`Delete ${a.name}? Accounts with posts can only be switched off.`, 'Delete')) { if (await guard(() => del('/accounts/' + a.id), 'Account deleted')) redo(); } } },
    ]);
    const next = mine?.upcoming?.[0];
    return h('article', { class: `card acct ${needsWork(a) ? 'attention' : ''} ${a.active ? '' : 'inactive'}` },
      h('div', { class: 'row', style: { flexWrap: 'nowrap', gap: '12px' } }, netTile(a.network, 46),
        h('div', { class: 'grow' }, h('h3', { class: 'truncate', style: { margin: 0 } }, a.name), h('div', { class: 'small muted truncate' }, [netInfo(a.network).label, a.handle && '@' + a.handle].filter(Boolean).join(' · '))),
        owner ? h('button', { class: 'btn ghost sm icon', 'aria-label': `Actions for ${a.name}`, 'aria-haspopup': 'menu', onclick: more }, icon('more')) : null),
      h('div', { class: 'row', style: { gap: '8px' } }, h('span', { class: 'status ' + kind }, text), h('span', { class: 'small muted truncate' }, METHOD[a.adapter]?.[0] || A[a.adapter]?.label)),
      (a.oauth?.name || a.oauth?.choice) && a.oauth.connected ? h('div', { class: 'small muted' }, 'Posting as ' + [a.oauth.name, a.oauth.choice].filter(Boolean).join(' · ') + (a.oauth.expires_at ? ' · until ' + new Date(a.oauth.expires_at).toLocaleDateString() : '')) : null,
      a.oauth?.no_instagram ? h('div', { class: 'note warn' }, 'This Page has no Instagram account linked to it.') : null,
      a.last_test_at && !a.last_test_ok ? h('div', { class: 'note bad' }, a.last_test_msg, ' ', h('button', { class: 'btn sm', onclick: () => troubleshoot(a.last_test_msg) }, 'How to fix')) : a.last_test_at ? h('div', { class: 'small muted' }, 'Last checked ' + ago(a.last_test_at)) : null,
      h('dl', { class: 'facts' },
        h('div', {}, h('dt', 'Posting times'), h('dd', {}, mine?.slots?.length ? `${mine.slots.length} a week` : h('a', { href: '#/queue' }, 'Add times'))),
        h('div', {}, h('dt', 'Next post'), h('dd', {}, next ? fmtDateTime(next.scheduled_at) : 'Nothing queued'))),
      fix ? h('button', { class: 'btn primary', onclick: fix[1] }, fix[0]) : null);
  };

  const attention = accs.filter(needsWork), rest = accs.filter((a) => !needsWork(a)).sort((a, b) => b.active - a.active);
  const section = (title, list) => (list.length ? [h('h2', { class: 'sec-h' }, title, h('span', { class: 'badge' }, list.length)), h('div', { class: 'acct-grid' }, list.map(card))] : null);

  if (q.get('pick')) { const pid = +q.get('pick'); setTimeout(() => { const a = state.accounts.find((x) => x.id === pid); if (a) pick(a); }, 300); }
  // A failed sign-in stays on screen with its fix, instead of vanishing with a toast.
  let banner = null;
  if (q.get('oauth') === 'ok') toast(q.get('msg') || 'Connected');
  else if (q.get('oauth')) {
    const msg = q.get('msg') || 'Sign-in failed', hit = explain(msg);
    banner = h('div', { class: 'card banner-bad' }, h('b', 'Sign-in did not finish'), h('p', {}, msg), hit ? fixBlock(hit) : h('button', { class: 'btn sm', onclick: () => troubleshoot(msg) }, 'Help with this'));
  }
  if (q.get('add') && owner) setTimeout(() => wizard(), 50);
  if (q.toString()) history.replaceState(null, '', '#/accounts');

  mount(root,
    h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', 'Accounts'), h('p', accs.length ? `${accs.filter((a) => a.active && !needsWork(a)).length} ready to post${attention.length ? ` · ${attention.length} need${attention.length > 1 ? '' : 's'} attention` : ''}` : 'Where this workspace posts.')),
      h('button', { class: 'btn', onclick: () => troubleshoot() }, icon('alert'), 'Connection help'),
      owner ? h('button', { class: 'btn primary', onclick: () => wizard() }, icon('plus'), 'Add account') : null),
    banner,
    !accs.length ? h('div', { class: 'card' }, empty('Connect your first account', 'A practice account lets you try everything safely before connecting a real one.', owner ? h('button', { class: 'btn primary', onclick: () => wizard() }, icon('plus'), 'Add account') : null, 'plug'))
      : h('div', {}, section('Needs attention', attention), section(attention.length ? 'Everything else' : 'Your accounts', rest)),
    owner ? null : h('div', { class: 'note', style: { marginTop: '16px' } }, 'Only owners can add or change accounts.'));
}
