// Phone and computer notifications, against a stand-in push service. Nothing leaves this computer.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createECDH, createDecipheriv, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pf-wp-'));
process.env.POSTACROSS_DATA = dir;
process.env.POSTACROSS_ALLOW_PRIVATE = '1';

const got = [];
const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  got.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
  res.writeHead(req.url === '/gone' ? 410 : 201).end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const { run, setting } = await import('../lib/db.js');
const AL = await import('../lib/alerts.js');
const WP = await import('../lib/webpush.js');
const { allowed } = await import('../lib/api.js');
after(() => { server.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold the database */ } });

// A stand-in for the browser's side of a subscription.
function device(path) {
  const ecdh = createECDH('prime256v1');
  const publicKey = ecdh.generateKeys(), auth = randomBytes(16);
  return { ecdh, publicKey, auth, sub: { endpoint: base + path, keys: { p256dh: publicKey.toString('base64url'), auth: auth.toString('base64url') } } };
}
function read(d, body) {
  const salt = body.subarray(0, 16), asPublic = body.subarray(21, 21 + body[20]), data = body.subarray(21 + body[20]);
  const ikm = Buffer.from(hkdfSync('sha256', d.ecdh.computeSecret(asPublic), d.auth, Buffer.concat([Buffer.from('WebPush: info\0'), d.publicKey, asPublic]), 32));
  const c = createDecipheriv('aes-128-gcm', Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16)), Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12)));
  c.setAuthTag(data.subarray(data.length - 16));
  const plain = Buffer.concat([c.update(data.subarray(0, data.length - 16)), c.final()]);
  return JSON.parse(plain.subarray(0, plain.length - 1));
}

test('a device gets an encrypted, signed notification with counts only; a dead one is forgotten', async () => {
  const ws = Number(run(`INSERT INTO workspaces(name,created_at) VALUES('Shop',?)`, Date.now()).lastInsertRowid);
  const phone = device('/phone'), old = device('/gone');
  AL.addDevice(ws, phone.sub, 'Phone');
  const v = AL.addDevice(ws, old.sub, 'Old');
  assert.equal(v.devices.length, 2);
  assert.ok(!JSON.stringify(v).includes(phone.sub.keys.auth) && !JSON.stringify(v).includes('/phone'), 'subscription details are not returned');
  assert.ok(!setting(`alerts_${ws}`).includes(phone.sub.keys.auth), 'stored sealed');

  run(`INSERT INTO posts(ws,body,status,created_at,updated_at) VALUES(?,'Secret launch text','pending_approval',?,?)`, ws, Date.now(), Date.now() + 5);
  const r = await AL.scan(ws);
  assert.equal(r.sent, 1);
  const sent = got.find((g) => g.url === '/phone');
  assert.equal(sent.headers['content-encoding'], 'aes128gcm');
  assert.ok(!sent.body.includes('approve'), 'not readable in transit');
  assert.deepEqual(read(phone, sent.body), { title: 'PostAcross', body: '1 post to approve.', url: '/#/approvals' });
  assert.deepEqual(AL.view(ws).devices.map((d) => d.name), ['Phone']);

  const [, jwt, k] = sent.headers.authorization.match(/^vapid t=(.+), k=(.+)$/);
  assert.equal(k, WP.publicKey());
  const [head, claims, sig] = jwt.split('.');
  const point = Buffer.from(k, 'base64url');
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).aud, base);

  assert.equal(AL.removeDevice(ws, AL.view(ws).devices[0].id).devices.length, 0);
});

test('unusable subscriptions are refused and only owners manage devices', () => {
  assert.throws(() => WP.cleanSubscription({ endpoint: base, keys: { p256dh: 'abc', auth: 'def' } }), /usable/);
  delete process.env.POSTACROSS_ALLOW_PRIVATE;
  assert.throws(() => WP.cleanSubscription(device('/x').sub), /usable/, 'plain http is refused');
  process.env.POSTACROSS_ALLOW_PRIVATE = '1';
  assert.equal(allowed({ role: 'editor' }, 'POST', '/alerts/devices'), false);
  assert.equal(allowed({ role: 'editor' }, 'DELETE', '/alerts/devices/abc'), false);
});
