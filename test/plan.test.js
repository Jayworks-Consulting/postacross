// Plan limits on a hosted copy: channels and people are capped, nothing is removed, and a typo cannot remove the limits.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'pf-plan-'));
process.env.POSTACROSS_DATA = dir;
process.env.POSTACROSS_ALLOW_PRIVATE = '1';
delete process.env.POSTACROSS_PASSWORD;
delete process.env.POSTACROSS_PLAN;

const { db, get, run } = await import('../lib/db.js');
const PL = await import('../lib/plan.js');
const { createServer } = await import('../server.js');

let app, base;
const call = (method, path, body) => fetch(base + '/api' + path, { method, headers: { 'content-type': 'application/json', 'x-postacross': '1', 'x-workspace': '1' }, body: body ? JSON.stringify(body) : undefined });
const addAccount = (network = 'mastodon', name = 'A') => call('POST', '/accounts', { network, name, adapter: 'manual' });
before(async () => {
  app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.address().port}`;
  run(`INSERT INTO workspaces(id,name,tz,created_at) VALUES(1,'Acme','UTC',?)`, Date.now());
  if (!get('SELECT 1 x FROM members LIMIT 1')) run(`INSERT INTO members(name,role,color,created_at) VALUES('You','owner','#0f766e',?)`, Date.now());
});
after(() => { delete process.env.POSTACROSS_PLAN; app.close(); db.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* locked */ } });

test('with no plan set there are no limits, as on a copy you run yourself', async () => {
  assert.equal(PL.usage(), null);
  for (let i = 0; i < 7; i++) assert.equal((await addAccount('mastodon', 'Free' + i)).status, 200);
  assert.equal((await call('POST', '/members', { name: 'Extra', role: 'editor' })).status, 200);
});

test('Standard stops at 5 channels and one person, and removes nothing already there', async () => {
  process.env.POSTACROSS_PLAN = 'standard';
  const before = get('SELECT COUNT(*) n FROM accounts').n;
  assert.ok(before >= 7);
  const r = await addAccount('bluesky', 'One more');
  assert.equal(r.status, 403);
  assert.match((await r.json()).error, /Standard plan includes 5 channels/);
  const m = await call('POST', '/members', { name: 'Second', role: 'editor' });
  assert.equal(m.status, 403);
  assert.match((await m.json()).error, /one person/);
  assert.equal(get('SELECT COUNT(*) n FROM accounts').n, before);
  const u = PL.usage();
  assert.deepEqual([u.channels.limit, u.members.limit, u.label], [5, 1, 'Standard']);
});

test('deleting a channel makes room again, and WhatsApp does not count as a channel', async () => {
  process.env.POSTACROSS_PLAN = 'standard';
  run(`DELETE FROM accounts`);
  for (let i = 0; i < 5; i++) assert.equal((await addAccount('mastodon', 'S' + i)).status, 200);
  assert.equal((await addAccount('mastodon', 'S5')).status, 403);
  assert.equal((await addAccount('whatsapp', 'Chat')).status, 200);
  assert.equal(PL.usage().channels.used, 5);
  run(`DELETE FROM accounts WHERE name='S0'`);
  assert.equal((await addAccount('mastodon', 'S6')).status, 200);
});

test('Team allows 10 channels and unlimited people', async () => {
  process.env.POSTACROSS_PLAN = 'team';
  run(`DELETE FROM accounts`);
  for (let i = 0; i < 10; i++) assert.equal((await addAccount('mastodon', 'T' + i)).status, 200);
  assert.equal((await addAccount('mastodon', 'T10')).status, 403);
  for (let i = 0; i < 3; i++) assert.equal((await call('POST', '/members', { name: 'P' + i, role: 'editor' })).status, 200);
  assert.equal(PL.usage().members.limit, null);
});

test('the plan is shown to the app, and customers cannot change it through the API', async () => {
  process.env.POSTACROSS_PLAN = 'pro';
  const boot = await (await call('GET', '/boot')).json().catch(() => null);
  if (boot) assert.equal(boot.plan?.label, 'Pro');
  const r = await call('PUT', '/settings', { plan: 'ultimate' });
  assert.equal(PL.usage().label, 'Pro');
  assert.ok(r.status < 500);
});

test('an unknown plan name stops a hosted copy from starting instead of removing the limits', () => {
  const root = fileURLToPath(new URL('..', import.meta.url)), d = mkdtempSync(join(tmpdir(), 'pf-plan2-'));
  const r = spawnSync(process.execPath, ['server.js'], { cwd: root, env: { ...process.env, POSTACROSS_DATA: d, POSTACROSS_PLAN: 'platinum', POSTACROSS_PASSWORD: '', PORT: '0', POSTACROSS_PORT: '0' }, encoding: 'utf8', timeout: 15000 });
  assert.match(r.stderr, /POSTACROSS_PLAN must be one of/);
  try { rmSync(d, { recursive: true, force: true }); } catch { /* locked */ }
});

test('the sample workspace takes no places, and switching accounts on or making them real does', async () => {
  process.env.POSTACROSS_PLAN = 'standard';
  run(`DELETE FROM accounts`); run(`DELETE FROM members WHERE id<>1`);
  assert.equal((await call('POST', '/seed/sample')).status, 200);
  assert.deepEqual([PL.usage().channels.used, PL.usage().members.used], [0, 1]);
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push((await (await addAccount('mastodon', 'N' + i)).json()).id);
  assert.equal((await call('PUT', `/accounts/${ids[0]}`, { active: false })).status, 200);
  assert.equal((await addAccount('mastodon', 'N5')).status, 200); // the switched-off one freed its place
  assert.equal((await call('PUT', `/accounts/${ids[0]}`, { active: true })).status, 403);
  const sample = get('SELECT a.id, a.ws FROM accounts a JOIN workspaces w ON w.id=a.ws WHERE w.is_sample=1 LIMIT 1');
  const r = await fetch(`${base}/api/accounts/${sample.id}`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-postacross': '1', 'x-workspace': String(sample.ws), 'x-ws': String(sample.ws) }, body: JSON.stringify({ adapter: 'manual' }) });
  assert.equal(r.status, 403);
});
