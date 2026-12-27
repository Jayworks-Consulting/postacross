// Running on a host: safe start, health check, host names, password lockout, env key, daily backup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const root = fileURLToPath(new URL('..', import.meta.url));
const tmp = () => mkdtempSync(join(tmpdir(), 'pf-host-'));
const clean = (d) => { try { rmSync(d, { recursive: true, force: true }); } catch { /* locked on Windows */ } };
const baseEnv = (d, extra = {}) => ({ ...process.env, POSTACROSS_PASSWORD: '', POSTACROSS_ALLOW_PRIVATE: '', POSTACROSS_HOSTED: '', RAILWAY_ENVIRONMENT: '', POSTACROSS_DATA: d, ...extra });

test('a hosted copy refuses to start without a strong password, or with the private-address switch', () => {
  const d = tmp();
  const run = (extra) => spawnSync(process.execPath, ['server.js'], { cwd: root, env: baseEnv(d, { POSTACROSS_HOSTED: '1', PORT: '0', ...extra }), encoding: 'utf8', timeout: 60000 });
  assert.match(run({}).stderr, /POSTACROSS_PASSWORD must be set/);
  assert.match(run({ POSTACROSS_PASSWORD: 'short' }).stderr, /too short/);
  assert.match(run({ POSTACROSS_PASSWORD: 'a-long-enough-password', POSTACROSS_ALLOW_PRIVATE: '1' }).stderr, /ALLOW_PRIVATE/);
  clean(d);
});

test('a bad key is refused', () => {
  const d = tmp();
  const r = spawnSync(process.execPath, ['server.js'], { cwd: root, env: baseEnv(d, { POSTACROSS_KEY: 'abc', PORT: '0' }), encoding: 'utf8', timeout: 60000 });
  assert.match(r.stderr, /POSTACROSS_KEY must be 64 hex/);
  clean(d);
});

test('hosted: health answers under any host name, other paths need the right host and password, and wrong passwords lock out', async () => {
  const d = tmp(), port = 38000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, ['server.js'], { cwd: root, env: baseEnv(d, { POSTACROSS_HOSTED: '1', PORT: String(port), POSTACROSS_PASSWORD: 'a-long-enough-password', POSTACROSS_PUBLIC_URL: 'https://forge.example.com', POSTACROSS_KEY: 'ab'.repeat(32) }) });
  try {
    const url = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 300; i++) { try { await fetch(url + '/health'); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
    // fetch() will not let us choose the Host header, so use the plain http client.
    const hit = (path, headers = {}) => new Promise((resolve, reject) => {
      const r = http.request({ host: '127.0.0.1', port, path, headers, method: 'GET' }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, headers: { get: (k) => res.headers[k.toLowerCase()] }, json: async () => JSON.parse(b) })); });
      r.on('error', reject); r.end();
    });
    const h = await hit('/health', { host: 'healthcheck.railway.app' });
    assert.equal(h.status, 200);
    assert.deepEqual(await h.json(), { ok: true });
    assert.equal(h.headers.get('strict-transport-security'), 'max-age=31536000');
    assert.equal((await hit('/api/boot', { host: 'evil.example' })).status, 421);
    assert.equal((await hit('/api/boot', { host: 'forge.example.com' })).status, 401);
    const basic = (pw) => ({ host: 'forge.example.com', authorization: 'Basic ' + Buffer.from('u:' + pw).toString('base64') });
    assert.equal((await hit('/api/boot', basic('a-long-enough-password'))).status, 200);
    for (let i = 0; i < 10; i++) assert.equal((await hit('/api/boot', basic('wrong' + i))).status, 401);
    assert.equal((await hit('/api/boot', basic('a-long-enough-password'))).status, 401); // locked, even with the right one
    assert.ok(readdirSync(join(d, 'backups')).some((f) => /^postacross-\d{4}-\d{2}-\d{2}\.db$/.test(f))); // first backup on start
  } finally { child.kill(); await new Promise((r) => setTimeout(r, 400)); clean(d); }
});

test('the daily backup is a real database, made once a day, keeping seven', async () => {
  const d = tmp();
  process.env.POSTACROSS_DATA = d;
  const { snapshot } = await import('../lib/backup.js');
  const { DatabaseSync } = await import('node:sqlite');
  const first = snapshot(new Date('2026-01-01T10:00:00Z'));
  assert.ok(first);
  assert.equal(snapshot(new Date('2026-01-01T20:00:00Z')), null);
  for (let day = 2; day <= 9; day++) snapshot(new Date(`2026-01-0${day}T10:00:00Z`));
  const files = readdirSync(join(d, 'backups')).filter((f) => f.endsWith('.db'));
  assert.equal(files.length, 7);
  const copy = new DatabaseSync(join(d, 'backups', files[0]), { readOnly: true });
  assert.ok(copy.prepare('SELECT COUNT(*) n FROM sqlite_master').get().n > 5);
  copy.close();
});

test('settings and the database saved under the old name keep working', () => {
  const d = tmp();
  const env = baseEnv(d, { PORT: '0', POSTFORGE_HOSTED: '1' });
  for (const k of ['POSTACROSS_HOSTED', 'POSTACROSS_PASSWORD', 'POSTFORGE_PASSWORD']) delete env[k];
  const r = spawnSync(process.execPath, ['server.js'], { cwd: root, env, encoding: 'utf8', timeout: 60000 });
  assert.match(r.stderr, /POSTACROSS_PASSWORD must be set/); // the old HOSTED name was understood
  const old = tmp(); // an existing install: only the old database file is there
  writeFileSync(join(old, 'postforge.db'), '');
  spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./lib/db.js')"], { cwd: root, env: baseEnv(old), timeout: 60000 });
  assert.ok(statSync(join(old, 'postforge.db')).size > 0);
  assert.ok(!existsSync(join(old, 'postacross.db')));
  clean(d); clean(old);
});
