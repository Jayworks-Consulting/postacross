// JSON API. Routes are registered in a table; the server handles parsing, workspace and member context, and errors.
import './env.js';
import { writeFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { get, all, run, tx, DATA, setting, setSetting, audit } from './db.js';
import { ADAPTERS, adapterInfo, mediaProblem } from './adapters.js';
import { NETWORKS } from './networks.js';
import { seal, open } from './secrets.js';
import * as P from './posts.js';
import * as I from './inbox.js';
import * as A from './analytics.js';
import * as L from './listen.js';
import * as C from './crud.js';
import { aiEnabled, aiName, aiSettings, saveAi, testAi, rewrite, ideas, replies } from './ai.js';
import { helper, checkPost, suggestHashtags, hashtagsIn } from './text.js';
import { bioStats } from './pages.js';
import { seedSample } from './seed.js';
import * as LI from './linkedin.js';
import * as META from './meta.js';
import * as XL from './x.js';
import { now, DAY, jparse, bad, notFound, code, csvObjects, toCsv, int, num, validTz, HttpError, likeText, validDay } from './util.js';
import * as CH from './channels.js';
import * as ST from './stats.js';
import * as AL from './alerts.js';
import * as SOC from './social.js';
import * as PL from './plan.js';
import * as CP from './competitors.js';
import * as WAP from './whatsapp.js';
import * as KEYS from './apikeys.js';
import * as RV from './reviewlinks.js';
import { MIME, storeMedia } from './media.js';
import { SOURCE_URL } from './source.js';
import * as SI from './signin.js';

export const routes = [];
const add = (method, path, fn, opts = {}) => routes.push({ method, re: new RegExp('^' + path.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn, ...opts });

// ---------- Permissions ----------
export function allowed(member, method, path) {
  if (/^\/review-links/.test(path)) return member?.role === 'owner'; // the addresses are secrets: even reading them is owner-only
  if (/^\/(export|api-keys)/.test(path)) return member?.role === 'owner';
  if (method === 'GET') return true;
  if (!member) return false;
  if (/^\/(me\/password|logout)$/.test(path)) return true; // your own sign-in, whatever your role
  if (member.role === 'owner') return true;
  if (member.role === 'viewer') return false;
  if (member.role === 'approver') return /^\/posts\/\d+\/(review|comment)$/.test(path);
  if (/^\/(workspaces|members|settings|seed|export|alerts|api-keys|review-links|signin)/.test(path) || /^\/accounts\/\d+\/(collect|stats)/.test(path)) return false;
  if (/^\/accounts/.test(path) && !/^\/accounts\/\d+\/slots$/.test(path)) return false;
  return true;
}

export const publicAccount = (a) => {
  const { secret, ...rest } = a;
  const info = ADAPTERS[a.adapter];
  const sec = jparse(open(secret), {});
  const pub = jparse(a.config_public, {});
  const hidden = ['access_token', 'expires_at', 'author_urn', 'member_name', 'pages', 'page_id', 'page_name', 'page_token', 'ig_id', 'ig_username', 'refresh_token', 'username', 'user_id', 'choices', 'choice', 'choice_name'];
  const oauth = info?.oauth ? { provider: info.oauth, connected: !!(sec.access_token || sec.page_token), expired: !!(sec.expires_at && Number(sec.expires_at) < now() && !sec.refresh_token), expires_at: sec.expires_at && !sec.refresh_token ? Number(sec.expires_at) : null,
    name: sec.page_name ? `${sec.page_name}${a.adapter === 'instagram' && sec.ig_username ? ' / @' + sec.ig_username : ''}` : sec.member_name || '', needs_pick: (!sec.page_token && (sec.pages || []).length > 1) || (!sec.choice && (sec.choices || []).length > 1), picks: SOC.PROVIDERS[info.oauth]?.picks || '', choice: sec.choice_name || '', no_instagram: a.adapter === 'instagram' && !!sec.page_token && !sec.ig_id } : null;
  const optional = ['signing_secret', 'service', 'api_version', 'scopes', 'config_id', 'privacy', 'waba_id'];
  return { ...rest, config_public: pub, has_secret: !!secret, secret_fields: Object.keys(sec).filter((k) => !hidden.includes(k)), oauth,
    ready: a.adapter === 'sandbox' || a.adapter === 'manual' || (info?.fields || []).every((f) => !!(pub[f.k] || sec[f.k]) || optional.includes(f.k)) && (!oauth || (oauth.connected && !oauth.expired)) };
};
const accounts = (ws) => all('SELECT * FROM accounts WHERE ws=? ORDER BY name', ws).map(publicAccount);

function splitConfig(adapterKey, config = {}, existing = {}) {
  const info = ADAPTERS[adapterKey];
  if (!info) throw bad('Unknown connection type.');
  const pub = { ...jparse(existing.config_public, {}) }, sec = { ...jparse(open(existing.secret), {}) };
  for (const f of info.fields) {
    const v = config[f.k];
    if (v === undefined || v === '') continue; // blank keeps what is saved
    (f.secret ? sec : pub)[f.k] = String(v).trim();
  }
  return { config_public: JSON.stringify(pub), secret: Object.keys(sec).length ? seal(JSON.stringify(sec)) : '' };
}

// ---------- Boot ----------
add('GET', '/boot', (c) => {
  const workspaces = all('SELECT * FROM workspaces ORDER BY id').filter((w) => SI.canSee(c.member, w.id));
  const members = all(`SELECT id,name,email,role,color,workspaces, pass_hash<>'' AS has_password FROM members ORDER BY id`).map((m) => ({ ...m, workspaces: jparse(m.workspaces, null) }));
  return {
    workspaces, members, me: c.member, networks: NETWORKS, adapters: adapterInfo(), ai: aiEnabled(), aiName: aiName(),
    ingestToken: c.member?.role === 'owner' ? setting('ingest_token') : '', port: P.PORT, source: SOURCE_URL, signin: SI.enabled(), plan: PL.usage(),
  };
});

// ---------- Workspaces and members ----------
const WS_COLS = ['name', 'color', 'brand_name', 'tz', 'require_approval', 'link_mode', 'utm_medium', 'public_base_url', 'report_note'];
function wsClean(b) {
  const o = {};
  for (const k of WS_COLS) if (k in b) o[k] = typeof b[k] === 'boolean' ? +b[k] : b[k];
  if ('tz' in o && !validTz(o.tz)) throw bad('Unknown time zone.');
  if ('link_mode' in o && !['none', 'utm', 'short'].includes(o.link_mode)) throw bad('Unknown link mode.');
  if ('public_base_url' in o && o.public_base_url && !/^https?:\/\/[^\s]+$/.test(o.public_base_url)) throw bad('The public address must start with http:// or https://');
  if ('color' in o && !/^#[0-9a-f]{6}$/i.test(o.color)) throw bad('Colour must look like #0f766e');
  return o;
}
add('POST', '/workspaces', (c) => {
  if (typeof c.body.name !== 'string' || !c.body.name.trim()) throw bad('Name the workspace.');
  const v = wsClean({ tz: 'UTC', ...c.body });
  const id = Number(run(`INSERT INTO workspaces(name,color,brand_name,tz,require_approval,link_mode,utm_medium,public_base_url,report_note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
    v.name, v.color || '#0f766e', v.brand_name || '', v.tz, v.require_approval || 0, v.link_mode || 'utm', v.utm_medium || 'social', v.public_base_url || '', v.report_note || '', now()).lastInsertRowid);
  audit(id, c.member?.id, 'workspace.create', v.name);
  return get('SELECT * FROM workspaces WHERE id=?', id);
});
add('PUT', '/workspaces/:id', (c) => {
  const v = wsClean(c.body);
  const keys = Object.keys(v);
  if (keys.length) run(`UPDATE workspaces SET ${keys.map((k) => `${k}=?`).join(',')} WHERE id=?`, ...Object.values(v), +c.params.id);
  return get('SELECT * FROM workspaces WHERE id=?', +c.params.id);
});
add('DELETE', '/workspaces/:id', (c) => {
  const id = +c.params.id;
  if (all('SELECT id FROM workspaces').length < 2) throw bad('You need at least one workspace.');
  if (c.body.confirm !== 'delete') throw bad('Confirmation missing.');
  tx(() => {
    for (const t of ['post_metrics', 'inbox_items', 'automation_runs', 'link_clicks']) void t;
    run('DELETE FROM post_metrics WHERE ws=?', id);
    run('DELETE FROM settings WHERE key IN (?,?)', `alerts_${id}`, `alerts_state_${id}`);
    run('DELETE FROM post_targets WHERE post_id IN (SELECT id FROM posts WHERE ws=?)', id);
    run('DELETE FROM post_comments WHERE post_id IN (SELECT id FROM posts WHERE ws=?)', id);
    run('DELETE FROM inbox_replies WHERE item_id IN (SELECT id FROM inbox_items WHERE ws=?)', id);
    run('DELETE FROM link_clicks WHERE link_id IN (SELECT id FROM links WHERE ws=?)', id);
    run('DELETE FROM bio_clicks WHERE page_id IN (SELECT id FROM bio_pages WHERE ws=?)', id);
    run('DELETE FROM competitor_stats WHERE ws=?', id);
    run('DELETE FROM competitor_posts WHERE ws=?', id);
    for (const t of ['posts', 'accounts', 'categories', 'slots', 'campaigns', 'account_stats', 'account_insights', 'ideas', 'media', 'hashtag_groups', 'snippets', 'feed_items', 'feeds', 'links', 'contacts',
      'inbox_items', 'automations', 'automation_runs', 'broadcasts', 'mentions', 'monitors', 'competitors', 'bio_pages', 'advocacy_items', 'api_keys', 'review_links', 'audit_log']) run(`DELETE FROM ${t} WHERE ws=?`, id);
    run('DELETE FROM workspaces WHERE id=?', id);
    // The next workspace may be given the same number: nobody may inherit it. An emptied list means no access, not all.
    for (const m of all(`SELECT id,workspaces FROM members WHERE workspaces<>''`)) run('UPDATE members SET workspaces=? WHERE id=?', JSON.stringify(jparse(m.workspaces, []).filter((w) => w !== id)), m.id);
  });
  return { ok: true };
});
// Which workspaces to limit someone to, as stored: '' for all of them. Leaves it alone when not mentioned.
function workspaceList(value, role, current = '') {
  if (role === 'owner' || value === null) return '';
  if (value === undefined) return current;
  const ids = (Array.isArray(value) ? value : []).map(Number).filter((id) => get('SELECT 1 x FROM workspaces WHERE id=?', id));
  if (!ids.length) throw bad('Choose at least one workspace, or all of them.');
  return JSON.stringify(ids);
}
add('POST', '/members', (c) => {
  PL.assertMemberRoom();
  if (!String(c.body.name || '').trim()) throw bad('Name is required.');
  const role = ['owner', 'editor', 'approver', 'viewer'].includes(c.body.role) ? c.body.role : 'editor';
  SI.checkEmail(0, c.body.email);
  const id = Number(run('INSERT INTO members(name,email,role,color,workspaces,created_at) VALUES(?,?,?,?,?,?)', c.body.name.trim(), c.body.email || '', role, c.body.color || '#6366f1', workspaceList(c.body.workspaces, role), now()).lastInsertRowid);
  return get('SELECT id,name,email,role,color FROM members WHERE id=?', id);
});
add('PUT', '/members/:id', (c) => {
  const id = +c.params.id, m = get('SELECT * FROM members WHERE id=?', id);
  if (!m) throw notFound();
  const role = ['owner', 'editor', 'approver', 'viewer'].includes(c.body.role) ? c.body.role : m.role;
  if (m.role === 'owner' && role !== 'owner' && get(`SELECT COUNT(*) n FROM members WHERE role='owner'`).n < 2) throw bad('Keep at least one owner.');
  if (SI.enabled() && m.role === 'owner' && role !== 'owner' && m.pass_hash && SI.ownersWithPassword() < 2) throw bad('This is the only owner who can sign in. Give another owner a password first.');
  if (m.pass_hash && !String(c.body.email ?? m.email).trim()) throw bad('They sign in with this email, so it cannot be blank.');
  SI.checkEmail(id, c.body.email ?? m.email);
  run('UPDATE members SET name=?,email=?,role=?,color=?,workspaces=? WHERE id=?', c.body.name || m.name, c.body.email ?? m.email, role, c.body.color || m.color, workspaceList(c.body.workspaces, role, m.workspaces), id);
  return get('SELECT id,name,email,role,color FROM members WHERE id=?', id);
});
add('DELETE', '/members/:id', (c) => {
  const id = +c.params.id, m = get('SELECT * FROM members WHERE id=?', id);
  if (!m) throw notFound();
  if (m.role === 'owner' && get(`SELECT COUNT(*) n FROM members WHERE role='owner'`).n < 2) throw bad('Keep at least one owner.');
  if (SI.enabled() && m.role === 'owner' && m.pass_hash && SI.ownersWithPassword() < 2) throw bad('This is the only owner who can sign in. Give another owner a password first.');
  SI.endAll(id);
  // Person numbers are reused: nothing this person did may pass to whoever is added next.
  tx(() => {
    run(`UPDATE post_comments SET author=CASE WHEN IFNULL(author,'')='' THEN ? ELSE author END, member_id=NULL WHERE member_id=?`, `${m.name} (removed)`, id);
    for (const [t, col] of [['posts', 'created_by'], ['posts', 'reviewed_by'], ['inbox_items', 'assignee'], ['inbox_replies', 'member_id'], ['ideas', 'created_by'], ['links', 'member_id'], ['audit_log', 'member_id']]) run(`UPDATE ${t} SET ${col}=NULL WHERE ${col}=?`, id);
    run(`UPDATE inbox_items SET status='open' WHERE status='assigned' AND assignee IS NULL`);
    run('DELETE FROM members WHERE id=?', id);
  });
  return { ok: true };
});

// ---------- Sign-in ----------
const signedInCookie = (c, id) => c.res.setHeader('set-cookie', SI.cookie(c.req, SI.startSession(id)));
add('PUT', '/members/:id/password', (c) => {
  const id = +c.params.id, was = SI.enabled();
  SI.setPassword(id, c.body.password);
  audit(c.ws || null, c.member?.id, 'signin.password', String(id));
  // Whoever switches sign-in on, or changes their own password here, stays signed in.
  if (SI.enabled() && (!was || id === c.member?.id)) signedInCookie(c, id);
  return { ok: true };
});
add('PUT', '/me/password', (c) => {
  if (!SI.enabled()) throw bad('Sign-in is not switched on.');
  if (!SI.passwordOk(c.member.id, c.body.current)) throw bad('Your current password is not right.');
  SI.setPassword(c.member.id, c.body.password);
  signedInCookie(c, c.member.id);
  return { ok: true };
});
add('POST', '/logout', (c) => { SI.endSession(c.req); c.res.setHeader('set-cookie', SI.cookie(c.req, '')); return { ok: true }; });
add('DELETE', '/signin', (c) => {
  run(`UPDATE members SET pass_hash=''`);
  run('DELETE FROM sessions');
  audit(c.ws || null, c.member?.id, 'signin.off', '');
  return { ok: true };
});

// ---------- Settings ----------
add('GET', '/settings', (c) => ({ ...aiSettings(), ingest_token: c.member?.role === 'owner' ? setting('ingest_token') : '', password_set: !!process.env.POSTACROSS_PASSWORD, auto_refresh: setting('auto_refresh', '1') === '1' }));
add('PUT', '/settings', (c) => {
  if (['ai_provider', 'ai_base', 'ai_key', 'ai_model', 'anthropic_key'].some((k) => k in c.body)) saveAi(c.body);
  if ('auto_refresh' in c.body) setSetting('auto_refresh', c.body.auto_refresh ? '1' : '0');
  return { ok: true };
});
add('POST', '/settings/ai-test', () => testAi());
add('POST', '/settings/rotate-token', () => { const t = code(24); setSetting('ingest_token', t); return { ingest_token: t }; });
add('POST', '/seed/sample', () => seedSample());
// Alerts hold mail passwords and private addresses, so even reading them is for owners.
const ownerOnly = (c) => { if (c.member?.role !== 'owner') throw new HttpError(403, 'Only an owner can see alert settings.'); };
add('GET', '/alerts', (c) => { ownerOnly(c); return AL.view(c.ws); });
add('PUT', '/alerts', (c) => { ownerOnly(c); return AL.save(c.ws, c.body); });
add('POST', '/alerts/test', (c) => { ownerOnly(c); return AL.sendTest(c.ws, c.body.channel); });
add('POST', '/alerts/devices', (c) => { ownerOnly(c); return AL.addDevice(c.ws, c.body.subscription, c.body.name); });
add('DELETE', '/alerts/devices/:id', (c) => { ownerOnly(c); return AL.removeDevice(c.ws, c.params.id); });
add('POST', '/alerts/find-chat', (c) => { ownerOnly(c); return AL.findChat(c.ws, c.body.bot_token); });
add('GET', '/export', (c) => {
  const out = { exported_at: new Date().toISOString(), workspace: get('SELECT * FROM workspaces WHERE id=?', c.ws) };
  for (const t of ['accounts', 'categories', 'slots', 'campaigns', 'posts', 'ideas', 'hashtag_groups', 'snippets', 'feeds', 'contacts', 'inbox_items', 'automations', 'monitors', 'competitors', 'competitor_posts', 'bio_pages', 'advocacy_items']) {
    out[t] = all(`SELECT * FROM ${t} WHERE ws=?`, c.ws).map((r) => { const { secret, ...rest } = r; return rest; });
  }
  out.post_targets = all('SELECT * FROM post_targets WHERE post_id IN (SELECT id FROM posts WHERE ws=?)', c.ws);
  return out;
});

// ---------- Accounts ----------
add('GET', '/accounts', (c) => accounts(c.ws));
// Collecting comments and messages for automations. Switching it is an owner decision: it sends on the account's behalf.
add('GET', '/channels', (c) => CH.channelList(c.ws));
add('PUT', '/accounts/:id/collect', (c) => { CH.setCollect(c.ws, +c.params.id, c.body.on === true); return CH.channelList(c.ws); });
add('POST', '/accounts/:id/collect', async (c) => {
  if (!get('SELECT 1 x FROM accounts WHERE id=? AND ws=?', +c.params.id, c.ws)) throw notFound();
  return CH.collectAccount(+c.params.id, I.addInboxItem, P.accountConfig);
});
// Fetching results and follower counts.
add('GET', '/stats', (c) => ST.statList(c.ws));
add('PUT', '/accounts/:id/stats', (c) => { ST.setStats(c.ws, +c.params.id, c.body); return ST.statList(c.ws); });
add('POST', '/accounts/:id/stats', async (c) => {
  if (!get('SELECT 1 x FROM accounts WHERE id=? AND ws=?', +c.params.id, c.ws)) throw notFound();
  return ST.fetchAccount(+c.params.id, P.accountConfig);
});
// The extra permissions a sign-in asks for once collecting or detailed figures are on.
const extraFor = (a) => [...new Set([...(a.collect ? CH.CHANNELS[a.adapter]?.scopes || [] : []), ...ST.extraScopes(a)])];
add('POST', '/accounts', (c) => {
  const b = c.body;
  if (!NETWORKS[b.network]) throw bad('Pick a network.');
  PL.assertChannelRoom(b.network);
  if (!String(b.name || '').trim()) throw bad('Give the account a name.');
  const cfg = splitConfig(b.adapter || 'manual', b.config);
  const id = Number(run('INSERT INTO accounts(ws,network,name,handle,adapter,config_public,secret,color,notes,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    c.ws, b.network, b.name.trim(), String(b.handle || '').replace(/^@/, ''), b.adapter || 'manual', cfg.config_public, cfg.secret, b.color || NETWORKS[b.network].color, b.notes || '', now()).lastInsertRowid);
  audit(c.ws, c.member?.id, 'account.create', b.name);
  return publicAccount(get('SELECT * FROM accounts WHERE id=?', id));
});
add('PUT', '/accounts/:id', (c) => {
  const a = get('SELECT * FROM accounts WHERE id=? AND ws=?', +c.params.id, c.ws);
  if (!a) throw notFound();
  const b = c.body, adapter = b.adapter || a.adapter;
  const cfg = b.config || adapter !== a.adapter ? splitConfig(adapter, b.config, adapter !== a.adapter ? {} : a) : { config_public: a.config_public, secret: a.secret };
  // Switching an account on, or turning a practice account into a real one, takes a channel.
  const after = { ws: a.ws, adapter, active: 'active' in b ? +!!b.active : a.active };
  if (!PL.countsAsChannel(a) && PL.countsAsChannel(after)) PL.assertChannelRoom(a.network);
  run('UPDATE accounts SET name=?,handle=?,adapter=?,config_public=?,secret=?,active=?,color=?,notes=? WHERE id=?', b.name || a.name, 'handle' in b ? String(b.handle).replace(/^@/, '') : a.handle,
    adapter, cfg.config_public, cfg.secret, 'active' in b ? +!!b.active : a.active, b.color || a.color, 'notes' in b ? String(b.notes ?? '') : a.notes, a.id);
  return publicAccount(get('SELECT * FROM accounts WHERE id=?', a.id));
});
add('DELETE', '/accounts/:id', (c) => {
  const a = get('SELECT * FROM accounts WHERE id=? AND ws=?', +c.params.id, c.ws);
  if (!a) throw notFound();
  if (get('SELECT 1 x FROM post_targets WHERE account_id=? LIMIT 1', a.id)) throw bad('This account has posts. Switch it off instead so history stays intact.');
  // Account numbers are reused, so nothing may keep pointing at this one.
  tx(() => {
    run('UPDATE inbox_items SET account_id=NULL WHERE account_id=?', a.id);
    run('UPDATE automations SET active=0,account_id=NULL WHERE account_id=?', a.id);
    run('UPDATE broadcasts SET account_id=NULL WHERE account_id=?', a.id);
    for (const f of all('SELECT id,draft_accounts FROM feeds WHERE ws=?', c.ws)) run('UPDATE feeds SET draft_accounts=? WHERE id=?', JSON.stringify(jparse(f.draft_accounts, []).filter((x) => +x !== a.id)), f.id);
    run('DELETE FROM slots WHERE account_id=?', a.id); run('DELETE FROM account_stats WHERE account_id=?', a.id); run('DELETE FROM account_insights WHERE account_id=?', a.id); run('DELETE FROM accounts WHERE id=?', a.id);
  });
  return { ok: true };
});
add('POST', '/accounts/:id/test', async (c) => {
  const a = get('SELECT * FROM accounts WHERE id=? AND ws=?', +c.params.id, c.ws);
  if (!a) throw notFound();
  let ok = 1, msg = '';
  try { msg = await ADAPTERS[a.adapter].test({ account: a, cfg: P.accountConfig(a) }); } catch (e) { ok = 0; msg = String(e.message).slice(0, 200); }
  run('UPDATE accounts SET last_test_at=?,last_test_ok=?,last_test_msg=? WHERE id=?', now(), ok, msg, a.id);
  return { ok: !!ok, message: msg };
});
add('POST', '/accounts/:id/oauth/start', (c) => {
  const a = get('SELECT * FROM accounts WHERE id=? AND ws=?', +c.params.id, c.ws);
  if (!a) throw notFound();
  const provider = ADAPTERS[a.adapter]?.oauth;
  if (!provider) throw bad('This connection type does not use sign-in.');
  const cfg = P.accountConfig(a);
  const root = P.baseUrl(P.wsRow(c.ws));
  try {
    if (SOC.PROVIDERS[provider]) { const redirect = `${root}/oauth/${provider}/callback`; return { url: SOC.startAuth({ provider, accountId: a.id, ws: c.ws, clientId: cfg.client_id, redirect }), redirect }; }
    if (provider === 'linkedin') {
      const redirect = `${root}/oauth/linkedin/callback`;
      const page = a.adapter === 'linkedin_page';
      if (page && !LI.orgIdOk(cfg.organization_id)) throw new Error('Enter the Page ID (digits only) and save first.');
      return { url: LI.startAuth({ accountId: a.id, ws: c.ws, clientId: cfg.client_id, redirect, scopes: page ? [...new Set([...(LI.cleanScopes(cfg.scopes) || LI.SCOPES_ORG).split(' '), ...extraFor(a)])].join(' ') : LI.SCOPES }), redirect };
    }
    if (provider === 'x') { const redirect = `${root}/oauth/x/callback`; return { url: XL.startAuth({ accountId: a.id, ws: c.ws, clientId: cfg.client_id, redirect, extra: extraFor(a) }), redirect }; }
    const redirect = `${root}/oauth/meta/callback`;
    return { url: META.startAuth({ accountId: a.id, ws: c.ws, appId: cfg.app_id, redirect, version: cfg.api_version, kind: a.adapter === 'instagram' ? 'instagram' : 'facebook', scopes: extraFor(a).length ? [...new Set([...(META.cleanScopes(cfg.scopes) || (a.adapter === 'instagram' ? META.IG_SCOPES : META.PAGE_SCOPES)).split(','), ...extraFor(a)])].join(',') : cfg.scopes, configId: cfg.config_id }), redirect };
  } catch (e) { throw bad(e.message); }
});
// Which Pinterest board or business location an account posts to.
const secretsOf = (c) => {
  const a = get('SELECT * FROM accounts WHERE id=? AND ws=?', +c.params.id, c.ws);
  if (!a) throw notFound();
  return { a, sec: jparse(open(a.secret), {}) };
};
add('GET', '/accounts/:id/choices', (c) => { const { sec } = secretsOf(c); return { selected: sec.choice || '', choices: sec.choices || [] }; });
add('POST', '/accounts/:id/choose', (c) => {
  const { a, sec } = secretsOf(c);
  const hit = (sec.choices || []).find((x) => x.id === c.body.choice);
  if (!hit) throw bad('That is not in the list. Press Reconnect.');
  run('UPDATE accounts SET secret=? WHERE id=?', seal(JSON.stringify({ ...sec, choice: hit.id, choice_name: hit.name })), a.id);
  return { ok: true };
});
add('POST', '/accounts/:id/meta/token', async (c) => {
  const a = get('SELECT * FROM accounts WHERE id=? AND ws=?', +c.params.id, c.ws);
  if (!a) throw notFound();
  if (ADAPTERS[a.adapter]?.oauth !== 'meta') throw bad('This connection type does not take a Meta token.');
  const token = String(c.body.token || '').trim();
  if (!/^[A-Za-z0-9_-]{20,1000}$/.test(token)) throw bad('Paste the whole access token, with no spaces or quotes.');
  const cfg = P.accountConfig(a);
  let out;
  try {
    const r = await META.pagesFor({ appId: cfg.app_id, appSecret: cfg.app_secret, token, version: cfg.api_version, kind: a.adapter === 'instagram' ? 'instagram' : 'facebook' });
    out = META.withPages(jparse(open(a.secret), {}), r);
  } catch (e) { throw bad(e.message); }
  run('UPDATE accounts SET secret=?,last_test_at=?,last_test_ok=1,last_test_msg=? WHERE id=?', seal(JSON.stringify(out.sec)), now(), out.message, a.id);
  audit(c.ws, c.member?.id, 'account.connect', a.name);
  return { message: out.message, pick: out.pick };
});
add('GET', '/accounts/:id/meta/pages', (c) => {
  const a = get('SELECT * FROM accounts WHERE id=? AND ws=?', +c.params.id, c.ws);
  if (!a) throw notFound();
  const sec = jparse(open(a.secret), {});
  return { selected: sec.page_id || '', pages: (sec.pages || []).map((p) => ({ id: p.id, name: p.name, instagram: p.ig_username || '' })) };
});
add('POST', '/accounts/:id/meta/select', (c) => {
  const a = get('SELECT * FROM accounts WHERE id=? AND ws=?', +c.params.id, c.ws);
  if (!a) throw notFound();
  const sec = jparse(open(a.secret), {});
  let next;
  try { next = META.selectPage(sec, String(c.body.page_id)); } catch (e) { throw bad(e.message); }
  run('UPDATE accounts SET secret=? WHERE id=?', seal(JSON.stringify(next)), a.id);
  return publicAccount(get('SELECT * FROM accounts WHERE id=?', a.id));
});
add('GET', '/accounts/:id/slots', (c) => all('SELECT * FROM slots WHERE account_id=? AND ws=? ORDER BY dow,minute', +c.params.id, c.ws));
add('PUT', '/accounts/:id/slots', (c) => {
  const id = +c.params.id;
  if (!get('SELECT 1 x FROM accounts WHERE id=? AND ws=?', id, c.ws)) throw notFound();
  const slots = (Array.isArray(c.body.slots) ? c.body.slots : []).filter((s) => s && s.dow >= 0 && s.dow <= 6 && s.minute >= 0 && s.minute < 1440);
  tx(() => {
    run('DELETE FROM slots WHERE account_id=?', id);
    const seen = new Set();
    for (const s of slots) { const k = `${s.dow}-${s.minute}`; if (seen.has(k)) continue; seen.add(k); run('INSERT INTO slots(ws,account_id,dow,minute,category_id,created_at) VALUES(?,?,?,?,?,?)', c.ws, id, +s.dow, +s.minute, s.category_id || null, now()); }
  });
  return all('SELECT * FROM slots WHERE account_id=? ORDER BY dow,minute', id);
});

// ---------- Generic resources ----------
add('GET', '/r/:res', (c) => { guard(c.params.res); return C.list(c.params.res, c.ws, c.query); });
add('POST', '/r/:res', (c) => { guard(c.params.res); return C.create(c.params.res, c.ws, c.body, c.member); });
add('PUT', '/r/:res/:id', (c) => { guard(c.params.res); return C.update(c.params.res, c.ws, +c.params.id, c.body); });
add('DELETE', '/r/:res/:id', (c) => { guard(c.params.res); C.remove(c.params.res, c.ws, +c.params.id); return { ok: true }; });
const guard = (r) => { if (!C.RES[r]) throw notFound('Unknown resource'); };

// ---------- Posts ----------
add('GET', '/posts', (c) => P.listPosts(c.ws, c.query));
add('GET', '/posts/:id', (c) => {
  const p = P.getPost(+c.params.id);
  if (!p || p.ws !== c.ws) throw notFound();
  const metrics = Object.fromEntries(p.targets.map((t) => [t.id, get('SELECT * FROM post_metrics WHERE target_id=? ORDER BY captured_at DESC, id DESC LIMIT 1', t.id) || null]));
  return { ...p, comments: P.comments(p.id), metrics };
});
add('POST', '/posts/save', (c) => P.savePost(c.ws, c.member, c.body));
add('POST', '/posts/check', (c) => {
  const mids = (Array.isArray(c.body.media) ? c.body.media : []).map(Number).filter(Boolean);
  const med = mids.map((id) => get('SELECT mime,alt FROM media WHERE id=? AND ws=?', id, c.ws)).filter(Boolean);
  const out = {};
  const ws = P.wsRow(c.ws), b = c.body;
  for (const t of Array.isArray(b.targets) ? b.targets : []) {
    const a = get('SELECT network,adapter FROM accounts WHERE id=? AND ws=?', +t?.account_id, c.ws);
    if (!a) continue;
    // Checked as it will be sent, with the link and its tracking added.
    const text = P.prepareText({ id: 999999, link: String(b.link || ''), link_mode: b.link_mode, campaign_id: null, body: String(b.body || '') }, { body_override: t.body_override }, a, ws, true);
    const list = out[t.account_id] = checkPost({ network: a.network, text, mediaCount: med.length, altMissing: med.filter((m) => /^image/.test(m.mime) && !m.alt).length });
    const why = mediaProblem(a.adapter, med);
    if (why) list.unshift({ level: 'error', msg: why });
  }
  return out;
});
add('POST', '/posts/bulk', (c) => {
  const rows = Array.isArray(c.body.rows) ? c.body.rows.filter((r) => r && typeof r === 'object') : csvObjects(c.body.csv || '');
  if (!rows.length) throw bad('No rows found. The first row must be a header such as text, accounts, datetime.');
  if (rows.length > 500) throw bad('Up to 500 rows at a time.');
  return P.bulkImport(c.ws, c.member, rows, c.body.dry === true);
});
add('POST', '/posts/:id/duplicate', (c) => P.duplicatePost(c.ws, c.member, +c.params.id));
add('PUT', '/posts/:id/reschedule', (c) => {
  const p = get('SELECT * FROM posts WHERE id=? AND ws=?', +c.params.id, c.ws);
  if (!p) throw notFound();
  if (!['draft', 'scheduled', 'pending_approval', 'approved', 'rejected'].includes(p.status)) throw bad('This post can no longer be moved.');
  P.assertIdle(p.id);
  const at = +c.body.scheduled_at;
  if (!P.inRange(at) || at < now() - 60000) throw bad('Pick a time in the future.');
  const status = p.status === 'draft' ? 'draft' : p.status === 'approved' ? 'scheduled' : p.status;
  run('UPDATE posts SET scheduled_at=?,status=?,updated_at=? WHERE id=?', at, status, now(), p.id);
  return P.getPost(p.id);
});
add('POST', '/posts/:id/review', (c) => P.review(c.ws, c.member, +c.params.id, c.body.decision === 'approve' ? 'approve' : 'reject', c.body.text));
add('POST', '/posts/:id/comment', (c) => { P.comment(c.ws, c.member, +c.params.id, c.body.text); return P.comments(+c.params.id); });
add('POST', '/posts/:id/retry', (c) => P.retryPost(c.ws, +c.params.id));
add('POST', '/posts/:id/publish-now', async (c) => {
  const p = get('SELECT * FROM posts WHERE id=? AND ws=?', +c.params.id, c.ws);
  if (!p) throw notFound();
  if (!['scheduled', 'approved'].includes(p.status)) throw bad('Only scheduled or approved posts can be published now.');
  run(`UPDATE posts SET status='scheduled',scheduled_at=? WHERE id=?`, now(), p.id);
  await P.publishPost(p.id);
  return P.getPost(p.id);
});
add('POST', '/posts/:id/unschedule', (c) => {
  const p = get('SELECT * FROM posts WHERE id=? AND ws=?', +c.params.id, c.ws);
  if (!p) throw notFound();
  if (!['scheduled', 'pending_approval', 'approved'].includes(p.status)) throw bad('Nothing to unschedule.');
  P.assertIdle(p.id);
  run(`UPDATE posts SET status='draft',updated_at=? WHERE id=?`, now(), p.id);
  return P.getPost(p.id);
});
// Clicks per campaign, counted over every short link (not just the newest ones).
add('GET', '/campaigns/summary', (c) => Object.fromEntries(all(`SELECT l.campaign_id id, COUNT(k.id) n FROM links l JOIN link_clicks k ON k.link_id=l.id
  WHERE l.ws=? AND l.campaign_id IS NOT NULL GROUP BY l.campaign_id`, c.ws).map((r) => [r.id, r.n])));
// Moving a post into or out of a campaign only changes its label, so published posts are allowed too.
add('PUT', '/posts/:id/campaign', (c) => {
  const p = get('SELECT id FROM posts WHERE id=? AND ws=?', +c.params.id, c.ws);
  if (!p) throw notFound();
  const id = c.body.campaign_id ? +c.body.campaign_id : null;
  if (id && !get('SELECT 1 x FROM campaigns WHERE id=? AND ws=?', id, c.ws)) throw bad('Unknown campaign.');
  run('UPDATE posts SET campaign_id=?,updated_at=? WHERE id=?', id, now(), p.id);
  return { ok: true };
});
add('DELETE', '/posts/:id', (c) => { P.deletePost(c.ws, +c.params.id); return { ok: true }; });
add('POST', '/targets/:id/manual-posted', (c) => { P.markManualPosted(c.ws, +c.params.id, c.body.url); return { ok: true }; });

add('POST', '/helper', async (c) => {
  const { action, text, network, instruction } = c.body;
  if (['ai', 'ideas', 'reply'].includes(action)) {
    const ws = P.wsRow(c.ws), brand = ws.brand_name || ws.name;
    if (action === 'ideas') {
      if (!String(c.body.topic || '').trim()) throw bad('Say what the ideas should be about.');
      return { options: await ideas({ topic: c.body.topic, brand }), source: 'ai' };
    }
    if (action === 'reply') {
      const item = I.getItem(+c.body.item);
      if (!item || item.ws !== c.ws) throw notFound();
      return { options: await replies({ message: item.body, kind: item.kind, brand }), source: 'ai' };
    }
    if (!String(text || '').trim() && !String(instruction || '').trim()) throw bad('Write a draft, or say what the post is about.');
    return { options: await rewrite({ text, instruction: instruction || 'Improve this post', network, brand }), source: 'ai' };
  }
  return { options: helper(action, text, { network }), source: 'local' };
});
add('GET', '/hashtags/suggest', (c) => {
  const text = c.query.text || '';
  const stats = A.hashtagStats(c.ws);
  const mine = stats.tags.filter((t) => t.posts >= 2).slice(0, 6).map((t) => ({ tag: t.tag, why: `used in ${t.posts} of your posts, avg rate ${(t.avgRate * 100).toFixed(1)}%` }));
  const fromText = suggestHashtags(text).map((tag) => ({ tag, why: 'a key word in your draft' }));
  return { fromText, mine, groups: all('SELECT * FROM hashtag_groups WHERE ws=? ORDER BY name', c.ws), existing: hashtagsIn(text) };
});

// ---------- Queue and dashboard ----------
add('GET', '/queue', (c) => {
  const accs = all('SELECT * FROM accounts WHERE ws=? AND active=1 ORDER BY name', c.ws);
  return accs.map((a) => ({
    account: publicAccount(a), slots: all('SELECT * FROM slots WHERE account_id=? ORDER BY dow,minute', a.id),
    upcoming: all(`SELECT p.id,p.body,p.scheduled_at,p.status FROM posts p JOIN post_targets t ON t.post_id=p.id WHERE t.account_id=? AND p.status IN ('scheduled','pending_approval','approved')
      AND p.scheduled_at IS NOT NULL ORDER BY p.scheduled_at LIMIT 12`, a.id),
  }));
});
add('GET', '/dashboard', (c) => {
  const ws = c.ws, t = now();
  const count = (st) => get('SELECT COUNT(*) n FROM posts WHERE ws=? AND status=?', ws, st).n;
  const upcoming = P.listPosts(ws, { status: 'scheduled,pending_approval,approved', from: t - 60000, order: 'asc', limit: 8 });
  const manual = all(`SELECT t.id target_id, t.final_text, p.id post_id, p.scheduled_at, a.name account_name, a.network FROM post_targets t JOIN posts p ON p.id=t.post_id JOIN accounts a ON a.id=t.account_id
    WHERE p.ws=? AND t.status='manual_due' ORDER BY p.scheduled_at`, ws);
  const failed = P.listPosts(ws, { status: 'failed,partial', limit: 10, order: 'desc' });
  const o7 = A.overview(ws, { from: t - 7 * DAY, to: t + DAY });
  return {
    counts: { draft: count('draft'), pending: count('pending_approval'), scheduled: count('scheduled'), rejected: count('rejected'), failed: count('failed') + count('partial'), manual: manual.length,
      inbox_open: get(`SELECT COUNT(*) n FROM inbox_items WHERE ws=? AND status='open'`, ws).n, negative: get(`SELECT COUNT(*) n FROM inbox_items WHERE ws=? AND status='open' AND sentiment='negative'`, ws).n,
      ideas: get(`SELECT COUNT(*) n FROM ideas WHERE ws=? AND status='open'`, ws).n },
    upcoming, manual, failed, last7: { posts: o7.posts, engagement: o7.engagement, rate: o7.engagementRate, withMetrics: o7.postsWithMetrics },
    noSlots: all(`SELECT a.id,a.name FROM accounts a WHERE a.ws=? AND a.active=1 AND NOT EXISTS(SELECT 1 FROM slots s WHERE s.account_id=a.id)`, ws),
    accountCount: get('SELECT COUNT(*) n FROM accounts WHERE ws=?', ws).n,
  };
});

// ---------- Metrics ----------
const MET = ['impressions', 'reach', 'likes', 'comments', 'shares', 'saves', 'clicks', 'video_views'];
// A count as typed in a spreadsheet. 12,345 is read; anything unclear is reported, never taken as 0.
function figure(raw, name) {
  if (raw === '' || raw == null) return null;
  const s = String(raw).trim(), n = Number(/^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s);
  if (s === '' || !Number.isFinite(n) || n < 0) throw new Error(`${name.replace(/_/g, ' ')} "${s.slice(0, 20)}" is not a number`);
  return Math.trunc(n);
}
function importMetrics(ws, rows, source) {
  let updated = 0; const errors = [];
  rows.forEach((r, i) => {
    try {
      let t = null;
      if (r.target_id) t = get('SELECT t.* FROM post_targets t JOIN posts p ON p.id=t.post_id WHERE t.id=? AND p.ws=?', +r.target_id, ws);
      else if (r.post_id) {
        const ts = all('SELECT t.*, a.name an, a.network FROM post_targets t JOIN posts p ON p.id=t.post_id JOIN accounts a ON a.id=t.account_id WHERE p.id=? AND p.ws=?', +r.post_id, ws);
        const want = String(r.account || r.network || '').toLowerCase();
        t = ts.length === 1 ? ts[0] : ts.find((x) => want && (x.an.toLowerCase() === want || x.network === want));
        if (ts.length > 1 && !t) throw new Error('post has several accounts; add an account column');
      } else if (r.url) t = get('SELECT t.* FROM post_targets t JOIN posts p ON p.id=t.post_id WHERE t.external_url=? AND p.ws=?', r.url, ws);
      else if (String(r.text || '').trim()) t = get(`SELECT t.* FROM post_targets t JOIN posts p ON p.id=t.post_id WHERE p.ws=? AND t.status='published' AND p.body LIKE ? ESCAPE '\\' ORDER BY t.published_at DESC LIMIT 1`, ws, likeText(String(r.text).slice(0, 60)) + '%');
      if (!t) throw new Error('no matching published post');
      const v = Object.fromEntries(MET.map((k) => [k, figure(r[k], k)]));
      run(`INSERT INTO post_metrics(ws,target_id,captured_at,impressions,reach,likes,comments,shares,saves,clicks,video_views,source) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
        ws, t.id, now(), v.impressions, v.reach, v.likes ?? 0, v.comments ?? 0, v.shares ?? 0, v.saves ?? 0, v.clicks ?? 0, v.video_views, source);
      updated++;
    } catch (e) { errors.push({ row: i + 2, error: e.message }); }
  });
  return { updated, errors };
}
export const metricsIngest = importMetrics;
add('POST', '/metrics', (c) => importMetrics(c.ws, [c.body], 'manual'));
add('POST', '/metrics/import', (c) => {
  const rows = csvObjects(c.body.csv || '');
  if (!rows.length) throw bad('No rows found. Use a header row such as post_id, impressions, likes, comments.');
  return importMetrics(c.ws, rows, 'csv');
});
add('POST', '/followers', (c) => {
  const rows = c.body.csv ? csvObjects(c.body.csv) : [c.body];
  let n = 0; const errors = [];
  rows.forEach((r, i) => {
    const a = r.account_id ? get('SELECT id FROM accounts WHERE id=? AND ws=?', +r.account_id, c.ws) : String(r.account || '').trim() && get('SELECT id FROM accounts WHERE ws=? AND (lower(name)=lower(?) OR lower(handle)=lower(?))', c.ws, r.account || '', r.account || '');
    const day = String(r.day || new Date().toISOString().slice(0, 10)).slice(0, 10);
    let followers = null;
    try { followers = figure(r.followers, 'followers'); } catch { /* reported below */ }
    if (!a || !validDay(day) || followers === null) { errors.push({ row: i + 2, error: 'needs an account, a day like 2026-01-31 and followers' }); return; }
    run(`INSERT INTO account_stats(ws,account_id,day,followers,source) VALUES(?,?,?,?,?) ON CONFLICT(account_id,day) DO UPDATE SET followers=excluded.followers,source=excluded.source`, c.ws, a.id, day, followers, 'manual');
    n++;
  });
  return { updated: n, errors };
});
add('POST', '/competitors/:id/stats', (c) => {
  const id = +c.params.id;
  if (!get('SELECT 1 x FROM competitors WHERE id=? AND ws=?', id, c.ws)) throw notFound();
  const rows = c.body.csv ? csvObjects(c.body.csv) : [c.body];
  let n = 0; const errors = [];
  rows.forEach((r, i) => {
    const day = String(r.day || new Date().toISOString().slice(0, 10)).slice(0, 10);
    let followers = null;
    try { followers = figure(r.followers, 'followers'); } catch { /* reported below */ }
    if (!validDay(day) || followers === null) { errors.push({ row: i + 2, error: 'needs a real day like 2026-01-31 and followers' }); return; }
    run(`INSERT INTO competitor_stats(ws,competitor_id,day,followers,posts,avg_likes,avg_comments,avg_shares) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(competitor_id,day) DO UPDATE SET followers=excluded.followers,posts=excluded.posts,avg_likes=excluded.avg_likes,avg_comments=excluded.avg_comments,avg_shares=excluded.avg_shares,source='typed'`,
      c.ws, id, day, followers, r.posts === '' || r.posts == null ? null : int(r.posts), num(r.avg_likes), num(r.avg_comments), num(r.avg_shares));
    n++;
  });
  return { updated: n, errors };
});

add('DELETE', '/competitors/:id/stats/:day', (c) => {
  const r = run('DELETE FROM competitor_stats WHERE ws=? AND competitor_id=? AND day=?', c.ws, +c.params.id, String(c.params.day));
  if (!r.changes) throw notFound();
  return { ok: true };
});

// ---------- Competitors' posts ----------
const compReport = (ws, q) => CP.report(ws, { month: q.month, network: q.network, tz: P.wsRow(ws).tz });
add('GET', '/competitors/report', (c) => compReport(c.ws, c.query));
add('POST', '/competitors/link', (c) => CP.addByLink(c.ws, String(c.body.link || ''), c.body.name));
add('POST', '/competitors/:id/refresh', (c) => CP.refresh(c.ws, +c.params.id));
add('POST', '/competitors/:id/posts', (c) => CP.addPosts(c.ws, +c.params.id, c.body, P.wsRow(c.ws).tz));
add('DELETE', '/competitors/posts/:id', (c) => { CP.deletePost(c.ws, +c.params.id); return { ok: true }; });
add('POST', '/competitors/ideas', async (c) => {
  const ws = P.wsRow(c.ws), brand = ws.brand_name || ws.name;
  const r = compReport(c.ws, c.body);
  if (!r.directions.length) throw bad('There is not enough to go on yet. Add or fetch more posts.');
  return { options: await ideas({ topic: CP.topicFor(r, brand), brand }) };
});

// ---------- Analytics ----------
const period = (q) => {
  const to = q.to ? +q.to : now() + 1;
  const from = q.from ? +q.from : to - 30 * DAY;
  const accountIds = q.accounts ? String(q.accounts).split(',').map(Number).filter(Boolean) : null;
  return { from, to, accountIds };
};
add('GET', '/analytics/overview', (c) => ({ ...A.overview(c.ws, period(c.query)), pages: A.pageFigures(c.ws), inbox: A.inboxStats(c.ws, period(c.query).from, period(c.query).to), links: A.linkStats(c.ws, period(c.query).from, period(c.query).to), growth: A.growth(c.ws, period(c.query).accountIds) }));
add('GET', '/analytics/posts', (c) => A.targetRows(c.ws, period(c.query)).sort((a, b) => b.published_at - a.published_at).slice(0, 300));
add('GET', '/analytics/besttimes', (c) => A.bestTimes(c.ws, { accountId: c.query.account_id ? +c.query.account_id : null }));
add('GET', '/analytics/hashtags', (c) => A.hashtagStats(c.ws, period(c.query)));
add('GET', '/analytics/competitors', (c) => A.competitorBoard(c.ws));

// ---------- Inbox, contacts, automations ----------
add('GET', '/inbox', (c) => I.listInbox(c.ws, c.query));
add('GET', '/inbox/:id', (c) => { const it = I.getItem(+c.params.id); if (!it || it.ws !== c.ws) throw notFound(); return { ...it, contact: it.contact_id ? get('SELECT * FROM contacts WHERE id=? AND ws=?', it.contact_id, c.ws) : null, history: it.contact_id ? all('SELECT id,body,received_at,kind FROM inbox_items WHERE contact_id=? AND ws=? AND id<>? ORDER BY received_at DESC LIMIT 10', it.contact_id, c.ws, it.id) : [] }; });
add('POST', '/inbox', (c) => I.addInboxItem(c.ws, c.body, { source: 'manual' }));
add('PUT', '/inbox/:id', (c) => {
  const it = get('SELECT * FROM inbox_items WHERE id=? AND ws=?', +c.params.id, c.ws);
  if (!it) throw notFound();
  const b = c.body;
  if (b.status && ['open', 'done', 'spam', 'assigned'].includes(b.status)) run('UPDATE inbox_items SET status=? WHERE id=?', b.status, it.id);
  if ('assignee' in b) run('UPDATE inbox_items SET assignee=? WHERE id=?', b.assignee ? +b.assignee : null, it.id);
  if (Array.isArray(b.tags)) run('UPDATE inbox_items SET tags=? WHERE id=?', JSON.stringify(b.tags.map(String).slice(0, 12)), it.id);
  return I.getItem(it.id);
});
add('POST', '/inbox/bulk', (c) => {
  const ids = (Array.isArray(c.body.ids) ? c.body.ids : []).map(Number).filter(Boolean);
  if (c.body.status && !['open', 'done', 'spam', 'assigned'].includes(c.body.status)) throw bad('Unknown status.');
  for (const id of ids) {
    if (!get('SELECT 1 x FROM inbox_items WHERE id=? AND ws=?', id, c.ws)) continue;
    if (c.body.status) run('UPDATE inbox_items SET status=? WHERE id=?', c.body.status, id);
    if ('assignee' in c.body) run('UPDATE inbox_items SET assignee=? WHERE id=?', c.body.assignee ? +c.body.assignee : null, id);
  }
  return { ok: true, n: ids.length };
});
add('POST', '/inbox/:id/reply', (c) => I.replyTo(c.ws, c.member, +c.params.id, c.body.text, c.body.via, c.body.template || null));
const waAccount = (c) => {
  const a = get('SELECT * FROM accounts WHERE id=? AND ws=?', +c.params.id, c.ws);
  if (!a) throw notFound();
  if (a.adapter !== 'whatsapp') throw bad('This is not a WhatsApp account.');
  return a;
};
// Message templates are made and approved on WhatsApp's side; creating one is an account change, so owners only (see allowed()).
add('GET', '/accounts/:id/whatsapp/templates', async (c) => { try { return { templates: await WAP.listTemplates(waAccount(c), c.query.fresh === '1') }; } catch (e) { if (e instanceof HttpError) throw e; throw bad(e.message); } });
add('POST', '/accounts/:id/whatsapp/templates', async (c) => { const a = waAccount(c); try { return await WAP.createTemplate(a, c.body); } catch (e) { if (e instanceof HttpError) throw e; throw bad(e.message); } });
add('POST', '/automations/test', (c) => I.testAutomation(c.ws, c.body.automation || {}, c.body.sample || {}));
add('GET', '/automations/:id/runs', (c) => all('SELECT r.*, c.name contact_name FROM automation_runs r LEFT JOIN contacts c ON c.id=r.contact_id WHERE r.automation_id=? AND r.ws=? ORDER BY r.id DESC LIMIT 50', +c.params.id, c.ws));
add('POST', '/broadcast', (c) => I.broadcast(c.ws, c.member, c.body));
add('GET', '/broadcasts', (c) => all('SELECT * FROM broadcasts WHERE ws=? ORDER BY id DESC LIMIT 20', c.ws));
add('GET', '/contacts/:id', (c) => {
  const k = get('SELECT * FROM contacts WHERE id=? AND ws=?', +c.params.id, c.ws);
  if (!k) throw notFound();
  return { ...k, tags: jparse(k.tags, []), fields: jparse(k.fields, {}), items: all('SELECT id,kind,body,received_at,status,sentiment FROM inbox_items WHERE contact_id=? AND ws=? ORDER BY received_at DESC LIMIT 30', k.id, c.ws) };
});
add('GET', '/leads.csv', (c) => ({ __csv: toCsv(all('SELECT name,handle,network,email,phone,tags,source,created_at FROM contacts WHERE ws=? AND lead=1 ORDER BY created_at DESC', c.ws).map((r) => ({ ...r, created_at: new Date(r.created_at).toISOString() })), ['name', 'handle', 'network', 'email', 'phone', 'tags', 'source', 'created_at']), __name: 'leads.csv' }));
add('GET', '/contacts.csv', (c) => ({ __csv: toCsv(all('SELECT name,handle,network,email,phone,tags,lead,created_at FROM contacts WHERE ws=?', c.ws).map((r) => ({ ...r, created_at: new Date(r.created_at).toISOString() })), ['name', 'handle', 'network', 'email', 'phone', 'tags', 'lead', 'created_at']), __name: 'contacts.csv' }));

// ---------- Content: feeds, listening ----------
add('POST', '/feed-items/:id/draft', (c) => {
  const it = get('SELECT feed_id FROM feed_items WHERE id=? AND ws=?', +c.params.id, c.ws);
  if (!it) throw notFound();
  return L.draftFromItem(c.ws, get('SELECT * FROM feeds WHERE id=?', it.feed_id), +c.params.id);
});
add('POST', '/feeds/:id/refresh', async (c) => L.refreshFeed(c.ws, +c.params.id));
add('POST', '/monitors/:id/run', async (c) => L.runMonitor(c.ws, +c.params.id));
add('GET', '/listening', (c) => L.listeningSummary(c.ws, +c.query.days || 30, +c.query.monitor || 0));
add('GET', '/feed-items', (c) => all(`SELECT i.*, f.name feed_name FROM feed_items i JOIN feeds f ON f.id=i.feed_id WHERE i.ws=? AND i.status<>'dismissed' ORDER BY i.published_at DESC LIMIT 100`, c.ws));

// ---------- Media ----------
add('POST', '/media/upload', async (c) => C.one('media', c.ws, await storeMedia(c.ws, c.req.headers['x-filename'], c.req)), { raw: true });
// ---------- API keys (owner only; see allowed()) ----------
add('GET', '/review-links', (c) => RV.listLinks(c.ws));
add('POST', '/review-links', (c) => { const id = RV.createLink(c.ws, c.body); return RV.listLinks(c.ws).find((l) => l.id === id); });
add('DELETE', '/review-links/:id', (c) => { RV.deleteLink(c.ws, +c.params.id); return { ok: true }; });
add('GET', '/api-keys', (c) => KEYS.listKeys(c.ws));
add('POST', '/api-keys', (c) => KEYS.createKey(c.ws, c.body.name, c.body.scope));
add('DELETE', '/api-keys/:id', (c) => { KEYS.deleteKey(c.ws, +c.params.id); return { ok: true }; });

// ---------- Short links, bio, advocacy ----------
add('GET', '/links', (c) => all(`SELECT l.*, COUNT(k.id) clicks FROM links l LEFT JOIN link_clicks k ON k.link_id=l.id WHERE l.ws=? GROUP BY l.id ORDER BY l.id DESC LIMIT 200`, c.ws));
add('GET', '/bio/:id/stats', (c) => { if (!get('SELECT 1 x FROM bio_pages WHERE id=? AND ws=?', +c.params.id, c.ws)) throw notFound(); return bioStats(+c.params.id); });
add('GET', '/advocacy', (c) => {
  const ws = P.wsRow(c.ws);
  const items = C.list('advocacy_items', c.ws);
  const board = all(`SELECT m.id member_id, m.name, m.color, COUNT(k.id) clicks, COUNT(DISTINCT l.id) links FROM links l JOIN members m ON m.id=l.member_id LEFT JOIN link_clicks k ON k.link_id=l.id
    WHERE l.ws=? AND l.advocacy_id IS NOT NULL GROUP BY m.id ORDER BY clicks DESC`, c.ws);
  const clicks = Object.fromEntries(all(`SELECT l.advocacy_id id, COUNT(k.id) n FROM links l LEFT JOIN link_clicks k ON k.link_id=l.id WHERE l.ws=? AND l.advocacy_id IS NOT NULL GROUP BY l.advocacy_id`, c.ws).map((r) => [r.id, r.n]));
  const sharers = all(`SELECT l.advocacy_id id, m.name, m.color, COUNT(k.id) clicks FROM links l JOIN members m ON m.id=l.member_id LEFT JOIN link_clicks k ON k.link_id=l.id
    WHERE l.ws=? AND l.advocacy_id IS NOT NULL GROUP BY l.advocacy_id, m.id ORDER BY clicks DESC`, c.ws);
  return { items: items.map((i) => ({ ...i, clicks: clicks[i.id] || 0, sharers: sharers.filter((x) => x.id === i.id) })), board, base: P.baseUrl(ws) };
});
add('GET', '/advocacy/:id/share', (c) => {
  const it = get('SELECT * FROM advocacy_items WHERE id=? AND ws=?', +c.params.id, c.ws);
  if (!it || !c.member) throw notFound();
  const ws = P.wsRow(c.ws);
  let l = get('SELECT * FROM links WHERE advocacy_id=? AND member_id=? AND ws=?', it.id, c.member.id, c.ws);
  if (!l) {
    let dest = it.link;
    try { const u = new URL(dest); u.searchParams.set('utm_source', 'advocacy'); u.searchParams.set('utm_medium', ws.utm_medium || 'social'); u.searchParams.set('utm_content', `adv-${it.id}-m${c.member.id}`); dest = u.toString(); } catch { /* keep as is */ }
    const cd = code(6);
    run('INSERT INTO links(ws,code,url,member_id,advocacy_id,network,label,created_at) VALUES(?,?,?,?,?,?,?,?)', c.ws, cd, dest, c.member.id, it.id, 'advocacy', it.title, now());
    l = get('SELECT * FROM links WHERE code=?', cd);
  }
  const short = `${P.baseUrl(ws)}/s/${l.code}`;
  const text = `${it.body}`.trim();
  const enc = encodeURIComponent;
  return { short, text, clicks: get('SELECT COUNT(*) n FROM link_clicks WHERE link_id=?', l.id).n, intents: {
    linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${enc(short)}`,
    x: `https://twitter.com/intent/tweet?text=${enc(text)}&url=${enc(short)}`,
    facebook: `https://www.facebook.com/sharer/sharer.php?u=${enc(short)}`,
    whatsapp: `https://wa.me/?text=${enc(text + ' ' + short)}`,
  } };
});

// ---------- Exports ----------
add('GET', '/report.csv', (c) => {
  const p = period(c.query);
  const rows = A.targetRows(c.ws, p).map((r) => ({ published: new Date(r.published_at).toISOString(), network: r.network, account: r.account_name, post: (r.body || '').slice(0, 200), type: r.type, impressions: r.impressions, reach: r.reach, likes: r.likes, comments: r.comments, shares: r.shares, saves: r.saves, clicks: r.clicks, engagement_rate: r.rate == null ? '' : r.rate.toFixed(4), results_source: r.source || '', url: r.external_url }));
  return { __csv: toCsv(rows, ['published', 'network', 'account', 'post', 'type', 'impressions', 'reach', 'likes', 'comments', 'shares', 'saves', 'clicks', 'engagement_rate', 'results_source', 'url']), __name: 'posts-report.csv' };
});
add('GET', '/calendar.ics', (c) => {
  const posts = P.listPosts(c.ws, { status: 'scheduled,pending_approval,approved,published', limit: 2000, order: 'desc' }).filter((p) => p.scheduled_at || p.published_at);
  const f = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = (s) => String(s).replace(/[\\;,]/g, (m) => '\\' + m).replace(/\r?\n/g, '\\n');
  const ev = posts.map((p) => `BEGIN:VEVENT\r\nUID:post-${p.id}@postacross\r\nDTSTAMP:${f(now())}\r\nDTSTART:${f(p.scheduled_at || p.published_at)}\r\nDURATION:PT15M\r\nSUMMARY:${esc(`[${p.targets.map((t) => t.network).join('/')}] ${(p.body || '').slice(0, 60)}`)}\r\nDESCRIPTION:${esc(p.body || '')}\r\nEND:VEVENT`).join('\r\n');
  return { __csv: `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//PostAcross//EN\r\n${ev}\r\nEND:VCALENDAR`, __name: 'postacross.ics', __type: 'text/calendar' };
});

void MIME;
