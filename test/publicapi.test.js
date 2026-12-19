// The public API and the MCP connection: key levels, safety defaults, workspace isolation.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pf-pub-'));
process.env.POSTACROSS_DATA = dir;
process.env.POSTACROSS_ALLOW_PRIVATE = '1';
delete process.env.POSTACROSS_PASSWORD;

const { db, get, run } = await import('../lib/db.js');
const KEYS = await import('../lib/apikeys.js');
const { createServer } = await import('../server.js');

let app, base, acc1, other;
const keys = {};
before(async () => {
  app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.address().port}`;
  run(`INSERT INTO workspaces(id,name,tz,created_at) VALUES(1,'A','Africa/Lagos',?),(2,'B','UTC',?)`, Date.now(), Date.now());
  acc1 = Number(run(`INSERT INTO accounts(ws,network,name,adapter,created_at) VALUES(1,'instagram','Practice','sandbox',?)`, Date.now()).lastInsertRowid);
  other = Number(run(`INSERT INTO accounts(ws,network,name,adapter,created_at) VALUES(2,'instagram','Other','sandbox',?)`, Date.now()).lastInsertRowid);
  for (const s of ['read', 'draft', 'write']) keys[s] = KEYS.createKey(1, s + ' key', s).key;
  keys.other = KEYS.createKey(2, 'b', 'write').key;
});
after(() => { app.close(); db.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* locked on Windows */ } });

const call = (path, { key, method = 'GET', body, headers = {} } = {}) => fetch(base + path, { method, headers: { ...(key ? { authorization: 'Bearer ' + key } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
const mcp = (key, msg, headers = {}) => call('/mcp', { key, method: 'POST', body: msg, headers });

test('keys are stored as a hash, and a missing or wrong key is refused', async () => {
  assert.ok(!db.prepare('SELECT hash FROM api_keys').all().some((r) => Object.values(keys).includes(r.hash)));
  assert.equal((await call('/public/v1/accounts')).status, 401);
  assert.equal((await call('/public/v1/accounts', { key: 'pf_' + 'x'.repeat(32) })).status, 401);
  assert.equal((await mcp(undefined, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401);
});

test('a read-only key can look but not write', async () => {
  const list = await call('/public/v1/accounts', { key: keys.read });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.map((a) => a.id), [acc1]);
  assert.equal((await call('/public/v1/posts', { key: keys.read, method: 'POST', body: { body: 'x', accounts: [acc1] } })).status, 403);
});

test('a drafts-only key saves drafts, and cannot schedule or delete anything else', async () => {
  const d = await call('/public/v1/posts', { key: keys.draft, method: 'POST', body: { body: 'Hello', accounts: [acc1] } });
  assert.equal(d.status, 200);
  assert.equal(d.body[0].status, 'draft');
  assert.equal((await call('/public/v1/posts', { key: keys.draft, method: 'POST', body: { body: 'Hello', accounts: [acc1], mode: 'schedule', scheduled_at: '2099-01-01T09:00' } })).status, 403);
  const s = await call('/public/v1/posts', { key: keys.write, method: 'POST', body: { body: 'Later', accounts: [acc1], mode: 'schedule', scheduled_at: '2099-01-01T09:00' } });
  assert.equal(s.body[0].status, 'scheduled');
  assert.equal((await call(`/public/v1/posts/${s.body[0].id}`, { key: keys.draft, method: 'DELETE' })).status, 403);
  assert.equal((await call(`/public/v1/posts/${d.body[0].id}`, { key: keys.draft, method: 'DELETE' })).status, 200);
});

test('times without an offset use the workspace time zone, and posting immediately is not offered', async () => {
  const r = await call('/public/v1/posts', { key: keys.write, method: 'POST', body: { body: 'Timed', accounts: [acc1], mode: 'schedule', scheduled_at: '2099-06-01T09:00' } });
  assert.equal(r.body[0].scheduled_at, '2099-06-01T08:00:00.000Z'); // Lagos is UTC+1
  assert.equal((await call('/public/v1/posts', { key: keys.write, method: 'POST', body: { body: 'x', accounts: [acc1], mode: 'now' } })).status, 400);
  assert.equal((await call('/public/v1/posts', { key: keys.write, method: 'POST', body: { body: 'x', accounts: [acc1], media: [999] } })).status, 400);
});

test('one workspace can never see or use another’s accounts and posts', async () => {
  assert.equal((await call('/public/v1/posts', { key: keys.other, method: 'POST', body: { body: 'x', accounts: [acc1] } })).status, 400);
  const mine = await call('/public/v1/posts', { key: keys.write, method: 'POST', body: { body: 'Mine', accounts: [acc1] } });
  assert.equal((await call(`/public/v1/posts/${mine.body[0].id}`, { key: keys.other })).status, 404);
  assert.deepEqual((await call('/public/v1/posts', { key: keys.other })).body, []);
});

test('published posts cannot be deleted through the API', async () => {
  const mine = await call('/public/v1/posts', { key: keys.write, method: 'POST', body: { body: 'Out', accounts: [acc1] } });
  run(`UPDATE posts SET status='published' WHERE id=?`, mine.body[0].id);
  assert.equal((await call(`/public/v1/posts/${mine.body[0].id}`, { key: keys.write, method: 'DELETE' })).status, 400);
});

test('MCP: handshake, tool list, a draft, and an assistant held to its key', async () => {
  const init = await mcp(keys.draft, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.equal(init.body.result.serverInfo.name, 'postacross');
  assert.equal((await mcp(keys.draft, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  const tools = (await mcp(keys.draft, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).body.result.tools;
  assert.deepEqual(tools.map((t) => t.name), ['list_accounts', 'list_posts', 'get_post', 'list_media', 'create_post', 'reschedule_post', 'delete_post']);
  assert.ok(tools.every((t) => !('scope' in t)));
  const ok = await mcp(keys.draft, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'create_post', arguments: { body: 'From an assistant', accounts: [acc1] } } });
  assert.equal(JSON.parse(ok.body.result.content[0].text)[0].status, 'draft');
  const no = await mcp(keys.draft, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'create_post', arguments: { body: 'x', accounts: [acc1], mode: 'schedule', scheduled_at: '2099-01-01T09:00' } } });
  assert.equal(no.body.result.isError, true);
  assert.match(no.body.result.content[0].text, /only save drafts/);
  assert.equal((await mcp(keys.draft, { jsonrpc: '2.0', id: 5, method: 'nope' })).body.error.code, -32601);
  assert.equal((await call('/mcp', { key: keys.draft })).status, 405);
});

test('MCP refuses pages from other sites', async () => {
  const r = await mcp(keys.draft, { jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://evil.example' });
  assert.equal(r.status, 403);
});

test('deleting a key stops it working at once', async () => {
  const k = KEYS.createKey(1, 'temp', 'read');
  assert.equal((await call('/public/v1/accounts', { key: k.key })).status, 200);
  KEYS.deleteKey(1, k.id);
  assert.equal((await call('/public/v1/accounts', { key: k.key })).status, 401);
  assert.ok(get('SELECT COUNT(*) n FROM api_keys').n >= 4);
});
