// Seals account tokens at rest (AES-256-GCM). The key lives in data/.key and is never logged or exported.
import './env.js';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA } from './db.js';

// On a host, set POSTACROSS_KEY (64 hex characters) so the key is kept with the service settings, not only on the disk.
// If it is lost every connected account has to be reconnected, so keep a copy somewhere safe.
const keyFile = join(DATA, '.key');
const fromEnv = process.env.POSTACROSS_KEY ? Buffer.from(process.env.POSTACROSS_KEY.trim(), 'hex') : null;
if (process.env.POSTACROSS_KEY && fromEnv.length !== 32) throw new Error('POSTACROSS_KEY must be 64 hex characters (32 bytes).');
if (!fromEnv && !existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32), { mode: 0o600 });
const KEY = fromEnv || readFileSync(keyFile);

export function seal(text) {
  if (!text) return '';
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', KEY, iv);
  const ct = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return 'v1:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}

export function open(sealed) {
  if (!sealed || !sealed.startsWith('v1:')) return '';
  try {
    const b = Buffer.from(sealed.slice(3), 'base64');
    const d = createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch { return ''; }
}
