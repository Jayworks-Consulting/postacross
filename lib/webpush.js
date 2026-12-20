// Web Push: notifications to phones and computers that have turned them on, with no third-party library.
// Messages are encrypted for the one device (RFC 8291, aes128gcm) and signed with this copy's own key (VAPID, RFC 8292),
// so the browser maker's push service carries them without being able to read them.
import './env.js';
import { createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, createCipheriv, sign } from 'node:crypto';
import { setting, setSetting } from './db.js';
import { seal, open } from './secrets.js';
import { safeFetch } from './fetcher.js';
import { PUBLIC_URL } from './hosting.js';
import { SOURCE_URL } from './source.js';
import { jparse, bad } from './util.js';

const b64 = (b) => Buffer.from(b).toString('base64url');
const unb64 = (s) => Buffer.from(String(s), 'base64url');

// Made once and kept sealed. Changing it would silently disconnect every device.
function vapid() {
  let k = jparse(open(setting('vapid')), null);
  if (!k?.d) {
    k = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' });
    setSetting('vapid', seal(JSON.stringify(k)));
  }
  return k;
}
export const publicKey = () => { const k = vapid(); return b64(Buffer.concat([Buffer.from([4]), unb64(k.x), unb64(k.y)])); };

export function encrypt(payload, p256dh, auth) {
  const uaPublic = unb64(p256dh), ecdh = createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdh.computeSecret(uaPublic), unb64(auth), info, 32));
  const salt = randomBytes(16);
  const key = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12));
  const c = createCipheriv('aes-128-gcm', key, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const size = Buffer.alloc(4); size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([asPublic.length]), asPublic, body]);
}

export function authorization(endpoint) {
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: (PUBLIC_URL.startsWith('https://') && PUBLIC_URL) || SOURCE_URL || 'https://github.com/Jayworks-Consulting/postacross' };
  const head = `${b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))}.${b64(JSON.stringify(claims))}`;
  const sig = sign('sha256', Buffer.from(head), { key: createPrivateKey({ key: vapid(), format: 'jwk' }), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${b64(sig)}, k=${publicKey()}`;
}

// Checks what a browser handed us before it is stored.
export function cleanSubscription(sub) {
  const endpoint = String(sub?.endpoint || ''), p256dh = String(sub?.keys?.p256dh || ''), auth = String(sub?.keys?.auth || '');
  const secure = endpoint.startsWith('https://') || process.env.POSTACROSS_ALLOW_PRIVATE === '1';
  if (!secure || endpoint.length > 600 || unb64(p256dh).length !== 65 || unb64(p256dh)[0] !== 4 || unb64(auth).length !== 16) throw bad('This browser did not give a usable notification address.');
  return { endpoint, p256dh, auth };
}

// Resolves to 'sent', or 'gone' when the device has unsubscribed and should be forgotten.
export async function push(sub, message) {
  const res = await safeFetch(sub.endpoint, {
    method: 'POST', body: encrypt(JSON.stringify(message), sub.p256dh, sub.auth),
    headers: { authorization: authorization(sub.endpoint), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'normal' },
  });
  if (res.status === 404 || res.status === 410) return 'gone';
  if (!res.ok) throw new Error(`The push service refused the notification (${res.status}).`);
  return 'sent';
}
