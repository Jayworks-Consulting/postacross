// API keys for the public API and the AI-assistant (MCP) connection.
// Only a hash is stored: the key is shown once, when it is made. Three levels of access:
//   read   look at accounts, posts and media
//   draft  also write drafts and upload media, but never schedule or delete anything that is not a draft
//   write  also schedule, reschedule and delete (a workspace that needs approval still sends these for approval)
import { createHash, randomBytes } from 'node:crypto';
import { db, get, all, run } from './db.js';
import { bad, notFound, now } from './util.js';

db.exec(`CREATE TABLE IF NOT EXISTS api_keys(
  id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, name TEXT NOT NULL, scope TEXT NOT NULL, hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER)`);

export const SCOPES = ['read', 'draft', 'write'];
const hash = (k) => createHash('sha256').update(k).digest('hex');

export function createKey(ws, name, scope) {
  if (!SCOPES.includes(scope)) throw bad('Choose read, draft or write access.');
  const label = String(name || '').trim().slice(0, 60);
  if (!label) throw bad('Give the key a name, so you can tell what uses it.');
  if (get('SELECT COUNT(*) n FROM api_keys WHERE ws=?', ws).n >= 20) throw bad('Up to 20 keys. Delete one you no longer use.');
  const key = 'pf_' + randomBytes(24).toString('base64url');
  const id = Number(run('INSERT INTO api_keys(ws,name,scope,hash,prefix,created_at) VALUES(?,?,?,?,?,?)', ws, label, scope, hash(key), key.slice(0, 7), now()).lastInsertRowid);
  return { id, key, name: label, scope, prefix: key.slice(0, 7) };
}
export const listKeys = (ws) => all('SELECT id,name,scope,prefix,created_at,last_used_at FROM api_keys WHERE ws=? ORDER BY id DESC', ws);
export function deleteKey(ws, id) {
  if (!get('SELECT 1 x FROM api_keys WHERE id=? AND ws=?', id, ws)) throw notFound();
  run('DELETE FROM api_keys WHERE id=?', id);
}

// Returns the key's row, or null. Accepts "Authorization: Bearer pf_…" or "x-api-key: pf_…".
export function authenticate(req) {
  const h = String(req.headers.authorization || '');
  const token = (/^Bearer\s+(\S+)$/i.exec(h)?.[1] || String(req.headers['x-api-key'] || '')).trim();
  if (!/^pf_[\w-]{20,80}$/.test(token)) return null;
  const row = get('SELECT * FROM api_keys WHERE hash=?', hash(token));
  if (row && now() - (row.last_used_at || 0) > 60000) run('UPDATE api_keys SET last_used_at=? WHERE id=?', now(), row.id);
  return row || null;
}

// Per-key limits: requests per minute, and posts created per hour. In memory, so they reset when the app restarts.
const hits = new Map();
export function limit(keyId, kind, max, windowMs) {
  const id = `${keyId}:${kind}`, t = now(), cur = hits.get(id);
  if (!cur || t - cur.at > windowMs) { hits.set(id, { at: t, n: 1 }); return true; }
  return ++cur.n <= max;
}
export const canWrite = (key) => key.scope === 'write';
export const canDraft = (key) => key.scope === 'write' || key.scope === 'draft';
