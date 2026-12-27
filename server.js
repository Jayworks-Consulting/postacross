// PostAcross. Copyright (C) 2026 Jayworks Consulting. SPDX-License-Identifier: AGPL-3.0-only
// PostAcross server: static files, JSON API, public pages (short links, link in bio, media, ingest webhooks) and the scheduler.
import './lib/env.js';
import http from 'node:http';
import { readFileSync, existsSync, statSync, createReadStream } from 'node:fs';
import { join, extname, normalize, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { get, all, run, setting, setSetting, ROOT, DATA } from './lib/db.js';
import { routes, allowed, metricsIngest } from './lib/api.js';
import { tick, PORT, recoverInterrupted, sending } from './lib/posts.js';
import { due, collectAccount } from './lib/channels.js';
import { due as statsDue, fetchAccount } from './lib/stats.js';
import { scanAll } from './lib/alerts.js';
import * as SOC from './lib/social.js';
import { addInboxItem } from './lib/inbox.js';
import * as WA from './lib/whatsapp.js';
import { handlePublic, handleMcp } from './lib/publicapi.js';
import * as RV from './lib/reviewlinks.js';
import { bioPage, bioGo, reportHtml } from './lib/pages.js';
import { refreshFeed, runMonitor } from './lib/listen.js';
import * as LI from './lib/linkedin.js';
import * as META from './lib/meta.js';
import * as XL from './lib/x.js';
import { accountConfig } from './lib/posts.js';
import { seal, open as unseal } from './lib/secrets.js';
import { HttpError, bad, code, now, DAY } from './lib/util.js';
import { HOSTED, extraHosts, clientIp, locked, failed, cleared, checkStartup } from './lib/hosting.js';
import { snapshot } from './lib/backup.js';
import { db } from './lib/db.js';
import * as SI from './lib/signin.js';

const PUB = join(ROOT, 'public');
const INSTALL_FILES = new Map([['/manifest.webmanifest', 'application/manifest+json'], ['/sw.js', 'text/javascript; charset=utf-8'],
  ['/icon-192.png', 'image/png'], ['/icon-512.png', 'image/png'], ['/apple-touch-icon.png', 'image/png'],
  ['/icon-maskable-512.png', 'image/png'], ['/icon.svg', 'image/svg+xml'], ['/favicon.ico', 'image/x-icon']]);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

// First-run basics: an ingest token and a default owner.
if (!setting('ingest_token')) setSetting('ingest_token', code(24));
if (!get('SELECT 1 x FROM members LIMIT 1')) run(`INSERT INTO members(name,role,color,created_at) VALUES('You','owner','#0f766e',?)`, now());

const hostOk = (host) => {
  const h = String(host || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (['localhost', '127.0.0.1', '::1'].includes(h)) return true;
  if (extraHosts().includes(h)) return true;
  return all('SELECT public_base_url u FROM workspaces').some((w) => { try { return w.u && new URL(w.u).hostname.toLowerCase() === h; } catch { return false; } });
};

function authOk(req) {
  const pw = process.env.POSTACROSS_PASSWORD;
  if (!pw) return true;
  const m = /^Basic (.+)$/.exec(req.headers.authorization || '');
  if (!m) return false;
  const ip = clientIp(req);
  if (locked(ip)) return false;
  const given = Buffer.from(Buffer.from(m[1], 'base64').toString().split(':').slice(1).join(':'));
  const want = Buffer.from(pw);
  const ok = given.length === want.length && timingSafeEqual(given, want);
  if (ok) cleared(ip); else failed(ip);
  return ok;
}

async function readJson(req, max = 5e6) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > max) throw bad('Request too large.'); chunks.push(c); }
  if (!n) return {};
  let out;
  try { out = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw bad('That was not valid JSON.'); }
  if (!out || typeof out !== 'object') throw bad('Send a JSON object.');
  return out;
}

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', ...(HOSTED ? { 'strict-transport-security': 'max-age=31536000' } : {}), ...headers });
  res.end(body);
};
const json = (res, status, obj) => send(res, status, JSON.stringify(obj), { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
const html = (res, status, body, framing = "'none'") => send(res, status, body, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'self'; style-src 'unsafe-inline' 'self'; script-src 'self' 'unsafe-inline'; img-src 'self' data: https:; frame-ancestors " + framing });

async function ingest(req, res, url) {
  const m = /^\/ingest\/([^/]+)\/(\d+)\/(inbox|metrics)$/.exec(url.pathname);
  if (!m || req.method !== 'POST') return json(res, 404, { error: 'Not found' });
  const a = Buffer.from(m[1]), b = Buffer.from(setting('ingest_token'));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return json(res, 401, { error: 'Bad token' });
  const ws = +m[2];
  if (!get('SELECT 1 x FROM workspaces WHERE id=?', ws)) return json(res, 404, { error: 'Unknown workspace' });
  const body = await readJson(req, 1e6);
  const list = Array.isArray(body) ? body : body.items || [body];
  if (list.length > 200) throw bad('Up to 200 items per call.');
  const accountId = (r) => {
    if (r.account_id) return +r.account_id;
    const q = String(r.account || '').toLowerCase();
    return q ? get('SELECT id FROM accounts WHERE ws=? AND (lower(name)=? OR lower(handle)=?)', ws, q, q.replace(/^@/, ''))?.id : undefined;
  };
  if (m[3] === 'metrics') return json(res, 200, metricsIngest(ws, list, 'api'));
  const out = [];
  for (const r of list) {
    try { out.push(await addInboxItem(ws, { ...r, account_id: accountId(r) }, { source: 'api' })); } catch (e) { out.push({ error: e.message }); }
  }
  return json(res, 200, { results: out });
}


async function linkedinCallback(res, url) {
  const done = (msg, ok) => send(res, 302, '', { location: `/#/accounts?oauth=${ok ? 'ok' : 'fail'}&msg=${encodeURIComponent(msg)}`, 'cache-control': 'no-store' });
  const st = LI.takeState(url.searchParams.get('state') || '');
  if (!st) return done('That sign-in link expired or was not started here. Press Connect again.', false);
  if (url.searchParams.get('error')) return done(`LinkedIn said: ${url.searchParams.get('error_description') || url.searchParams.get('error')}`, false);
  const acc = get('SELECT * FROM accounts WHERE id=? AND ws=?', st.accountId, st.ws);
  if (!acc) return done('Account not found.', false);
  try {
    const cfg = accountConfig(acc);
    const tok = await LI.exchangeCode({ clientId: cfg.client_id, clientSecret: cfg.client_secret, code: url.searchParams.get('code') || '', redirect: st.redirect, orgId: acc.adapter === 'linkedin_page' ? String(cfg.organization_id || '').trim() : '' });
    const sec = { ...JSON.parse(unseal(acc.secret) || '{}'), ...tok };
    run('UPDATE accounts SET secret=?,last_test_at=?,last_test_ok=1,last_test_msg=? WHERE id=?', seal(JSON.stringify(sec)), now(), `Connected as ${tok.member_name || 'your profile'}.`, acc.id);
    return done(`Connected as ${tok.member_name || 'your LinkedIn profile'}.`, true);
  } catch (e) { return done(String(e.message).slice(0, 200), false); }
}

async function metaCallback(res, url) {
  const done = (msg, ok, extra = '') => send(res, 302, '', { location: `/#/accounts?oauth=${ok ? 'ok' : 'fail'}&msg=${encodeURIComponent(msg)}${extra}`, 'cache-control': 'no-store' });
  const st = META.takeState(url.searchParams.get('state') || '');
  if (!st) return done('That sign-in link expired or was not started here. Press Connect again.', false);
  if (url.searchParams.get('error')) return done(`Meta said: ${url.searchParams.get('error_description') || url.searchParams.get('error')}`, false);
  const acc = get('SELECT * FROM accounts WHERE id=? AND ws=?', st.accountId, st.ws);
  if (!acc) return done('Account not found.', false);
  try {
    const cfg = accountConfig(acc);
    const r = await META.exchangeCode({ appId: cfg.app_id, appSecret: cfg.app_secret, code: url.searchParams.get('code') || '', redirect: st.redirect, version: cfg.api_version, kind: acc.adapter === 'instagram' ? 'instagram' : 'facebook' });
    const { sec, message: msg, pick } = META.withPages(JSON.parse(unseal(acc.secret) || '{}'), r);
    const extra = pick ? `&pick=${acc.id}` : '';
    run('UPDATE accounts SET secret=?,last_test_at=?,last_test_ok=1,last_test_msg=? WHERE id=?', seal(JSON.stringify(sec)), now(), msg, acc.id);
    return done(msg, true, extra);
  } catch (e) { return done(String(e.message).slice(0, 200), false); }
}

async function xCallback(res, url) {
  const done = (msg, ok) => send(res, 302, '', { location: `/#/accounts?oauth=${ok ? 'ok' : 'fail'}&msg=${encodeURIComponent(msg)}`, 'cache-control': 'no-store' });
  const st = XL.takeState(url.searchParams.get('state') || '');
  if (!st) return done('That sign-in link expired or was not started here. Press Connect again.', false);
  if (url.searchParams.get('error')) return done(`X said: ${url.searchParams.get('error_description') || url.searchParams.get('error')}`, false);
  const acc = get('SELECT * FROM accounts WHERE id=? AND ws=?', st.accountId, st.ws);
  if (!acc) return done('Account not found.', false);
  try {
    const cfg = accountConfig(acc);
    const tok = await XL.exchangeCode({ clientId: cfg.client_id, clientSecret: cfg.client_secret, code: url.searchParams.get('code') || '', redirect: st.redirect, verifier: st.verifier });
    const sec = { ...JSON.parse(unseal(acc.secret) || '{}'), ...tok };
    run('UPDATE accounts SET secret=?,handle=CASE WHEN handle=\'\' THEN ? ELSE handle END,last_test_at=?,last_test_ok=1,last_test_msg=? WHERE id=?', seal(JSON.stringify(sec)), tok.username, now(), `Connected as ${tok.member_name}.`, acc.id);
    return done(`Connected as ${tok.member_name || 'your X account'}.`, true);
  } catch (e) { return done(String(e.message).slice(0, 200), false); }
}

async function socialCallback(res, url, provider) {
  const done = (msg, ok, extra = '') => send(res, 302, '', { location: `/#/accounts?oauth=${ok ? 'ok' : 'fail'}&msg=${encodeURIComponent(msg)}${extra}`, 'cache-control': 'no-store' });
  const label = SOC.PROVIDERS[provider].label;
  const st = SOC.takeState(url.searchParams.get('state') || '');
  if (!st || st.provider !== provider) return done('That sign-in link expired or was not started here. Press Connect again.', false);
  if (url.searchParams.get('error')) return done(`${label} said: ${url.searchParams.get('error_description') || url.searchParams.get('error')}`, false);
  const acc = get('SELECT * FROM accounts WHERE id=? AND ws=?', st.accountId, st.ws);
  if (!acc) return done('Account not found.', false);
  try {
    const tok = await SOC.exchangeCode(provider, accountConfig(acc), url.searchParams.get('code') || '', st.redirect);
    const msg = `Connected to ${tok.member_name || tok.choice_name || label}.`;
    run('UPDATE accounts SET secret=?,last_test_at=?,last_test_ok=1,last_test_msg=? WHERE id=?', seal(JSON.stringify({ ...JSON.parse(unseal(acc.secret) || '{}'), ...tok })), now(), msg, acc.id);
    return done(msg, true, tok.choices.length > 1 ? `&pick=${acc.id}` : '');
  } catch (e) { return done(String(e.message).slice(0, 200), false); }
}

async function whatsappHook(req, res, url) {
  if (req.method === 'GET') {
    const challenge = WA.verify(Object.fromEntries(url.searchParams));
    return challenge === null ? send(res, 403, 'Verify token does not match') : send(res, 200, challenge, { 'content-type': 'text/plain' });
  }
  if (req.method !== 'POST') return send(res, 405, 'Method not allowed');
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 1e6) return send(res, 413, 'Too large'); chunks.push(c); }
  const r = await WA.receive(Buffer.concat(chunks), req.headers['x-hub-signature-256'], addInboxItem);
  return send(res, r.status, r.error || 'ok');
}

// Client review page: no password, no scripts. The address itself is the secret.
async function reviewRoute(req, res, token, postId) {
  const page = (status, body, extra = {}) => send(res, status, body, { ...extra, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; media-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" });
  const cookieName = (/(?:^|;\s*)pf_rv_name=([^;]*)/.exec(req.headers.cookie || '') || [])[1];
  let name = ''; try { name = decodeURIComponent(cookieName || ''); } catch { /* ignore */ }
  const link = RV.findLink(token);
  if (!link) return page(404, '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font:16px system-ui;max-width:480px;margin:60px auto;padding:0 16px"><h1>This link is not available</h1><p>It may have expired or been replaced. Ask the person who sent it for a new one.</p>');
  if (req.method === 'GET' && !postId) return page(200, RV.reviewPage(token, { name }));
  if (req.method === 'POST' && postId) {
    const chunks = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > 20000) return page(413, 'Too large'); chunks.push(c); }
    const f = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')));
    let message = '', error = '';
    try { message = RV.decide(link, postId, { name: f.name, decision: f.decision, text: f.text }); } catch (e) { error = e.status ? e.message : 'Something went wrong. Please try again.'; }
    const who = String(f.name || '').trim().slice(0, 60);
    return page(error ? 400 : 200, RV.reviewPage(token, { message, error, name: who || name }), who ? { 'set-cookie': `pf_rv_name=${encodeURIComponent(who)}; Path=/review; Max-Age=2592000; SameSite=Strict; HttpOnly` } : {});
  }
  return page(405, 'Method not allowed');
}

// The sign-in page: a plain form, rendered here so nothing else has to be readable before signing in.
async function loginRoute(req, res) {
  const page = (status, body) => send(res, status, body, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': SI.LOGIN_CSP });
  if (req.method !== 'POST') return page(200, SI.loginPage());
  let from = '';
  try { from = req.headers.origin ? new URL(req.headers.origin).host : String(req.headers.host); } catch { /* refused below */ }
  if (from !== req.headers.host) return page(403, SI.loginPage({ error: 'Open PostAcross and sign in from its own page.' }));
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 4000) return page(413, SI.loginPage({ error: 'That was too long.' })); chunks.push(c); }
  const f = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')));
  const r = SI.signIn(clientIp(req), f.email, f.password);
  if (r.error) return page(401, SI.loginPage({ error: r.error, email: String(f.email || '').slice(0, 200) }));
  return send(res, 303, '', { location: '/', 'set-cookie': SI.cookie(req, r.token), 'cache-control': 'no-store' });
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  // For the host's health check: before the host-name check, because checks arrive under the host's own name. Reveals nothing.
  if (p === '/health') {
    try { get('SELECT 1 x'); return json(res, 200, { ok: true }); } catch { return json(res, 503, { ok: false }); }
  }
  if (!hostOk(req.headers.host)) return send(res, 421, 'Unrecognised host. Set POSTACROSS_HOSTS to allow it.');

  // ---- Public (no password): short links, bio pages, media, ingest ----
  let m;
  if ((m = /^\/s\/([A-Za-z0-9]{3,12})$/.exec(p))) {
    const l = get('SELECT * FROM links WHERE code=?', m[1]);
    if (!l) return send(res, 404, 'Link not found');
    run('INSERT INTO link_clicks(link_id,at,referrer) VALUES(?,?,?)', l.id, now(), String(req.headers.referer || '').slice(0, 200));
    return send(res, 302, '', { location: l.url, 'cache-control': 'no-store' });
  }
  if ((m = /^\/b\/([a-z0-9-]+)$/.exec(p))) { const h = bioPage(m[1]); return h ? html(res, 200, h) : send(res, 404, 'Page not found'); }
  if ((m = /^\/b\/([a-z0-9-]+)\/go\/(\d+)$/.exec(p))) { const to = bioGo(m[1], +m[2]); return to && to !== '#' ? send(res, 302, '', { location: to }) : send(res, 404, 'Link not found'); }
  if ((m = /^\/media\/(\d+)\/[^/]*$/.exec(p))) {
    const row = get('SELECT * FROM media WHERE id=?', +m[1]);
    // Numbers can be counted through, so outsiders also need the file's random name. People using the app need only be let in.
    const allowedIn = () => { if (!SI.enabled()) return authOk(req); const who = SI.memberOf(req); return !!who && SI.canSee(who, row.ws); };
    const f = row && (url.searchParams.get('k') === row.file.split('.')[0] || allowedIn()) && join(DATA, 'media', row.file);
    if (!f || !existsSync(f)) return send(res, 404, 'Not found');
    res.writeHead(200, { 'content-type': row.mime, 'content-length': statSync(f).size, 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' });
    return createReadStream(f).pipe(res);
  }
  if ((m = /^\/review\/(rv_[\w-]+)(?:\/(\d+))?$/.exec(p))) return await reviewRoute(req, res, m[1], m[2] ? +m[2] : 0);
  if (p.startsWith('/ingest/')) return await ingest(req, res, url);
  if (p === '/webhooks/whatsapp') return await whatsappHook(req, res, url);
  // The public API and the assistant connection sign in with their own keys, not the page password.
  const keyJson = (res, status, obj, headers = {}) => send(res, status, JSON.stringify(obj), { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  if (p === '/public/v1' || p.startsWith('/public/v1/')) return await handlePublic(req, res, url, { json: keyJson });
  if (p === '/mcp') return await handleMcp(req, res, url, { json: keyJson, send, hostOk });

  // The files a phone needs to install the app are fetched without the password. They hold nothing private.
  if (req.method === 'GET' && INSTALL_FILES.has(p)) return send(res, 200, readFileSync(join(PUB, p.slice(1))), { 'content-type': INSTALL_FILES.get(p), 'cache-control': 'no-cache' });

  // ---- Personal sign-in if it is on, otherwise the shared password if one is set, for everything else ----
  const signin = SI.enabled();
  let who = null;
  if (p === '/login') return signin ? await loginRoute(req, res) : send(res, 302, '', { location: '/' });
  if (signin) {
    who = SI.memberOf(req);
    // A network sending you back after "Connect" may arrive without your cookie (a different address). The single-use
    // state it carries was made by a signed-in owner, and is checked by the callback itself.
    if (!who && !(req.method === 'GET' && /^\/oauth\/[a-z]+\/callback$/.test(p))) return p.startsWith('/api/') ? json(res, 401, { error: 'Please sign in.' }) : send(res, 302, '', { location: '/login', 'cache-control': 'no-store' });
  } else if (!authOk(req)) return send(res, 401, 'Password required', { 'www-authenticate': 'Basic realm="PostAcross"' });

  if (p === '/oauth/linkedin/callback' && req.method === 'GET') return linkedinCallback(res, url);
  if (p === '/oauth/meta/callback' && req.method === 'GET') return metaCallback(res, url);
  if (p === '/oauth/x/callback' && req.method === 'GET') return xCallback(res, url);
  if ((m = /^\/oauth\/(threads|pinterest|youtube|google|tiktok)\/callback$/.exec(p)) && req.method === 'GET') return socialCallback(res, url, m[1]);

  if (p === '/report') {
    const ws = +url.searchParams.get('ws');
    if (who && !SI.canSee(who, ws)) return send(res, 403, 'You do not have access to that workspace.');
    const to = +url.searchParams.get('to') || now() + 1;
    const from = +url.searchParams.get('from') || to - 30 * DAY;
    const accs = (url.searchParams.get('accounts') || '').split(',').map(Number).filter(Boolean);
    const sections = (url.searchParams.get('sections') || '').split(',').filter(Boolean);
    const h = reportHtml(ws, from, to, accs.length ? accs : null, sections.length ? sections : null);
    // Only PostAcross itself may frame the report, for the preview on the Reports page.
    return h ? html(res, 200, h, "'self'") : send(res, 404, 'Workspace not found');
  }

  if (p.startsWith('/api/')) {
    const apiPath = p.slice(4);
    if (req.method !== 'GET' && req.headers['x-postacross'] !== '1') return json(res, 403, { error: 'Missing request header.' });
    const route = routes.find((r) => r.method === req.method && r.re.test(apiPath));
    if (!route) return json(res, 404, { error: 'Unknown endpoint' });
    const params = route.re.exec(apiPath).groups || {};
    const query = Object.fromEntries(url.searchParams);
    const memberId = +req.headers['x-member'] || 0;
    // Once sign-in is on, who you are comes from the session, never from a header the browser chooses.
    const member = signin ? who : get('SELECT id,name,role,email,workspaces FROM members WHERE id=?', memberId) || get(`SELECT id,name,role,email,workspaces FROM members ORDER BY CASE role WHEN 'owner' THEN 0 ELSE 1 END, id LIMIT 1`);
    const wsId = +(req.headers['x-ws'] || query.ws) || all('SELECT id FROM workspaces ORDER BY id').find((w) => SI.canSee(member, w.id))?.id || 0;
    const needsWs = !/^\/(boot|workspaces|members|settings|seed|me\/|logout|signin)/.test(apiPath);
    if (needsWs && !get('SELECT 1 x FROM workspaces WHERE id=?', wsId)) return json(res, 400, { error: 'Create a workspace first.' });
    if (needsWs && !SI.canSee(member, wsId)) return json(res, 403, { error: 'You do not have access to that workspace.' });
    if (!allowed(member, req.method, apiPath)) return json(res, 403, { error: `Your role (${member?.role || 'none'}) cannot do that.` });
    const body = route.raw || req.method === 'GET' || req.method === 'DELETE' && !+req.headers['content-length'] ? {} : await readJson(req);
    const out = await route.fn({ req, res, params, query, body, ws: wsId, member });
    if (out && out.__csv !== undefined) return send(res, 200, out.__csv, { 'content-type': (out.__type || 'text/csv') + '; charset=utf-8', 'content-disposition': `attachment; filename="${out.__name}"` });
    return json(res, 200, out ?? { ok: true });
  }

  // ---- Static ----
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
  let rel = p === '/' ? '/index.html' : p;
  let decoded;
  try { decoded = decodeURIComponent(rel); } catch { return send(res, 404, 'Not found'); }
  const file = resolve(join(PUB, normalize(decoded)));
  if (!file.startsWith(PUB + sep) || !existsSync(file) || !statSync(file).isFile()) return send(res, 404, 'Not found');
  const body = readFileSync(file);
  if (extname(file) === '.html') return html(res, 200, body);
  return send(res, 200, body, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
}

export function createServer() {
  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (e instanceof HttpError) return json(res, e.status, { error: e.message });
      console.error(e);
      if (!res.headersSent) json(res, 500, { error: 'Something went wrong on the server.' });
    });
  });
  server.requestTimeout = 30 * 60000; // Node's 5 minutes would cut off a large video on a slow connection
  return server;
}

let timers = [];
export function startScheduler() {
  timers.push(setInterval(() => tick().catch((e) => console.error('tick', e.message)), 20000));
  // Hourly, free sources only: curation feeds and listening monitors.
  timers.push(setInterval(async () => {
    if (setting('auto_refresh', '1') !== '1') return;
    for (const f of all('SELECT id, ws FROM feeds WHERE active=1')) { try { await refreshFeed(f.ws, f.id); } catch { /* recorded on the feed */ } }
    for (const mo of all('SELECT id, ws FROM monitors WHERE active=1')) { try { await runMonitor(mo.ws, mo.id); } catch { /* recorded on the monitor */ } }
  }, 3600000));
  // Comments and messages for accounts with auto-replies on. Each network has its own pace.
  timers.push(setInterval(async () => { for (const id of due()) await collectAccount(id, addInboxItem, accountConfig).catch((e) => console.error('collect', e.message)); }, 20000));
  // Results and follower counts for connected accounts.
  timers.push(setInterval(async () => { for (const id of statsDue()) await fetchAccount(id, accountConfig).catch((e) => console.error('stats', e.message)); }, 60000));
  timers.push(setInterval(() => scanAll().catch((e) => console.error('alerts', e.message)), 30000));
  // A copy of the database once a day (checked hourly).
  const backup = () => { try { snapshot(); } catch (e) { console.error('backup', e.message); } };
  timers.push(setInterval(backup, 3600000));
  backup();
  recoverInterrupted();
  tick().catch(() => {});
}
export const stopScheduler = () => { timers.forEach(clearInterval); timers = []; };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  checkStartup();
  const host = process.env.HOST || (HOSTED ? '0.0.0.0' : '127.0.0.1');
  const server = createServer();
  // Starting it twice (a double-clicked shortcut) should say so, not print a stack trace.
  server.once('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `PostAcross is already running, or another program is using port ${PORT}. Open http://localhost:${PORT} in your browser.` : `PostAcross could not start: ${e.message}`);
    process.exit(1);
  });
  server.listen(PORT, host, () => {
    console.log(`PostAcross is running at http://${host === '0.0.0.0' ? '0.0.0.0' : 'localhost'}:${PORT}  (data: ${DATA})`);
    if (host !== '127.0.0.1' && !process.env.POSTACROSS_PASSWORD) console.warn('Warning: listening beyond this computer without POSTACROSS_PASSWORD set.');
    startScheduler();
  });
  // A host stops the service with SIGTERM on every deploy: finish what is running, then close the database cleanly.
  let stopping = false;
  const quit = () => { try { db.close(); } catch { /* already closed */ } process.exit(0); };
  const stop = () => {
    if (stopping) return quit(); // asked twice: go now
    stopping = true;
    stopScheduler();
    server.close(() => {});
    server.closeIdleConnections();
    // Posts on their way are given a moment to arrive. Any that do not are marked to be checked at the next start.
    const until = Date.now() + 25000;
    const wait = () => (sending() && Date.now() < until ? setTimeout(wait, 250) : quit());
    setTimeout(wait, 100);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
