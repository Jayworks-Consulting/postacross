// Personal sign-in. Off until an owner has a password; from then on every screen and API call needs a session, and the
// role comes from who signed in. The public API, review links and public pages keep their own keys and addresses.
// Forgotten every password? Start with POSTACROSS_SIGNIN=off to get back in, then set a new one.
import './env.js';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { get, run } from './db.js';
import { HOSTED, locked, failed, cleared } from './hosting.js';
import { bad, code, escHtml, now, DAY } from './util.js';

const MIN = 10, DAYS = 30;
const digest = (t) => createHash('sha256').update(t).digest('hex');
const hashOf = (password, salt) => scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });

export const enabled = () => process.env.POSTACROSS_SIGNIN !== 'off' && !!get(`SELECT 1 x FROM members WHERE role='owner' AND pass_hash<>''`);
export const ownersWithPassword = () => get(`SELECT COUNT(*) n FROM members WHERE role='owner' AND pass_hash<>''`).n;

// Which workspaces a person may open. Blank means all; owners always see all.
export function canSee(member, wsId) {
  if (!member || member.role === 'owner' || !member.workspaces) return true;
  try { return JSON.parse(member.workspaces).includes(Number(wsId)); } catch { return false; }
}

// An email is the sign-in name, so no two people who can sign in may share one.
export function checkEmail(id, email) {
  const e = String(email || '').trim().toLowerCase();
  if (e && get(`SELECT 1 x FROM members WHERE lower(trim(email))=? AND id<>? AND pass_hash<>''`, e, id)) throw bad('Someone else already signs in with that email.');
}

export function setPassword(id, password) {
  const m = get('SELECT * FROM members WHERE id=?', id);
  if (!m) throw bad('Person not found.');
  const pw = String(password || '');
  if (pw.length < MIN || pw.length > 200) throw bad(`Use a password of at least ${MIN} characters.`);
  if (!/^\S+@\S+$/.test(String(m.email || '').trim())) throw bad(`Add an email for ${m.name} first. It is what they sign in with.`);
  checkEmail(id, m.email);
  if (get(`SELECT 1 x FROM members WHERE lower(trim(email))=? AND id<>?`, m.email.trim().toLowerCase(), id)) throw bad('Two people have this email. Give each their own.');
  if (m.role !== 'owner' && !ownersWithPassword()) throw bad('Set a password for an owner first.');
  const salt = randomBytes(16);
  run('UPDATE members SET pass_hash=? WHERE id=?', `${salt.toString('hex')}:${hashOf(pw, salt).toString('hex')}`, id);
  endAll(id);
}

function matches(stored, password) {
  const [salt, hash] = String(stored || '').split(':');
  // The same work is done for an unknown email, so timing does not say which emails exist.
  const given = hashOf(String(password || '').slice(0, 200), Buffer.from(salt || '00'.repeat(16), 'hex'));
  return !!hash && timingSafeEqual(given, Buffer.from(hash, 'hex'));
}
export const passwordOk = (id, password) => matches(get('SELECT pass_hash FROM members WHERE id=?', id)?.pass_hash, password);

export const endAll = (id) => run('DELETE FROM sessions WHERE member_id=?', id);
export function startSession(id) {
  run('DELETE FROM sessions WHERE expires_at<?', now());
  const token = code(40);
  run('INSERT INTO sessions(token_hash,member_id,created_at,expires_at) VALUES(?,?,?,?)', digest(token), id, now(), now() + DAYS * DAY);
  return token;
}

const tokenOf = (req) => (/(?:^|;\s*)pa_session=([\w-]{20,100})/.exec(req.headers.cookie || '') || [])[1];
export function memberOf(req) {
  const t = tokenOf(req);
  if (!t) return null;
  return get(`SELECT m.id,m.name,m.role,m.email,m.workspaces FROM sessions s JOIN members m ON m.id=s.member_id WHERE s.token_hash=? AND s.expires_at>? AND m.pass_hash<>''`, digest(t), now()) || null;
}
export const endSession = (req) => { const t = tokenOf(req); if (t) run('DELETE FROM sessions WHERE token_hash=?', digest(t)); };

export function cookie(req, token) {
  const secure = HOSTED || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  return `pa_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? DAYS * 86400 : 0}${secure ? '; Secure' : ''}`;
}

// Returns { token } or { error }. Ten wrong tries for one email from one address lock that pair for 15 minutes.
export function signIn(ip, email, password) {
  const e = String(email || '').trim().toLowerCase(), key = `signin:${ip}:${e}`;
  if (locked(key)) return { error: 'Too many wrong passwords. Wait 15 minutes and try again.' };
  const m = get(`SELECT id,pass_hash FROM members WHERE lower(trim(email))=? AND pass_hash<>''`, e);
  if (!matches(m?.pass_hash, password)) { failed(key); return { error: 'That email and password do not match.' }; }
  cleared(key);
  return { token: startSession(m.id) };
}

// Keeps the screen you were heading to (the part after #, which never reaches the server).
const KEEP = `var f=document.forms[0];f.action='/login'+location.hash;`;
export const LOGIN_CSP = `default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'sha256-${createHash('sha256').update(KEEP).digest('base64')}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`;
export const loginPage = ({ error = '', email = '' } = {}) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in · PostAcross</title><link rel="icon" href="/favicon.ico" sizes="32x32"><link rel="icon" href="/icon.svg" type="image/svg+xml">
<style>:root{color-scheme:light dark}body{font:16px system-ui,sans-serif;max-width:340px;margin:12vh auto;padding:0 16px}label{display:block;margin:14px 0 4px}input,button{font:inherit;box-sizing:border-box;width:100%;padding:11px;border-radius:8px;border:1px solid #8888}button{margin-top:20px;background:#0f766e;color:#fff;border:0;cursor:pointer}p[role=alert]{color:#dc2626}small{opacity:.7;display:block;margin-top:18px}</style></head>
<body><h1>Sign in to PostAcross</h1>${error ? `<p role="alert">${escHtml(error)}</p>` : ''}
<form method="post" action="/login"><label for="e">Email</label><input id="e" name="email" type="email" autocomplete="username" required value="${escHtml(email)}">
<label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" required><button>Sign in</button></form>
<small>Forgot your password? Ask an owner to set a new one.</small><script>${KEEP}</script></body></html>`;
