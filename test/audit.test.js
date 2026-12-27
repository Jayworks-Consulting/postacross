// Faults found by the audit, each kept from coming back.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pf-audit-'));
process.env.POSTACROSS_DATA = dir;
process.env.POSTACROSS_ALLOW_PRIVATE = '1';
delete process.env.POSTACROSS_PASSWORD;

const { db, get, all, run } = await import('../lib/db.js');
const P = await import('../lib/posts.js');
const RV = await import('../lib/reviewlinks.js');
const { ADAPTERS, mediaProblem } = await import('../lib/adapters.js');
const { isPrivateIp } = await import('../lib/fetcher.js');
const { zonedToEpoch, zonedParts } = await import('../lib/util.js');
const { createServer } = await import('../server.js');

const owner = { id: 1, role: 'owner' };
let app, base, hook, hookUrl;
const received = [];
const api = async (method, path, body, ws = 1) => {
  const r = await fetch(`${base}/api${path}`, { method, headers: { 'x-postacross': '1', 'x-ws': String(ws), 'x-member': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const insert = (sql, ...v) => Number(run(sql, ...v).lastInsertRowid);
const account = (ws, adapter, network, extra = '') => insert('INSERT INTO accounts(ws,network,name,handle,adapter,created_at) VALUES(?,?,?,?,?,?)', ws, network, `${network}${extra}`, '', adapter, Date.now());

before(async () => {
  app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.address().port}`;
  hook = http.createServer((req, res) => { req.resume(); req.on('end', () => { received.push(req.url); res.writeHead(req.url === '/fail' ? 500 : 200); res.end('{}'); }); });
  await new Promise((r) => hook.listen(0, '127.0.0.1', r));
  hookUrl = `http://127.0.0.1:${hook.address().port}`;
  run(`INSERT INTO workspaces(id,name,tz,created_at) VALUES(1,'A','UTC',?),(2,'B','UTC',?)`, Date.now(), Date.now());
  run(`INSERT OR REPLACE INTO members(id,name,role,created_at) VALUES(1,'Owner','owner',?)`, Date.now());
});
after(() => { app.close(); hook.close(); db.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* locked */ } });

test('a deleted contact takes its link to messages with it', async () => {
  const a = await api('POST', '/inbox', { author: 'Ann', author_handle: 'ann', body: 'hello', kind: 'dm' });
  const first = get('SELECT contact_id c FROM inbox_items WHERE id=?', a.data.id).c;
  assert.ok(first);
  await api('DELETE', `/r/contacts/${first}`);
  await api('POST', '/inbox', { author: 'Bob', author_handle: 'bob', body: 'secret of B', kind: 'dm' }, 2);
  const seen = await api('GET', `/inbox/${a.data.id}`);
  assert.equal(seen.data.contact, null);
  assert.deepEqual(seen.data.history, []);
});

test('a removed person’s comments are not handed to the next person', async () => {
  const nina = (await api('POST', '/members', { name: 'Old Person', role: 'editor' })).data;
  const post = insert('INSERT INTO posts(ws,body,created_at) VALUES(1,?,?)', 'x', Date.now());
  run(`INSERT INTO post_comments(post_id,member_id,kind,body,created_at) VALUES(?,?,'comment','mine',?)`, post, nina.id, Date.now());
  await api('DELETE', `/members/${nina.id}`);
  await api('POST', '/members', { name: 'New Person', role: 'editor' });
  assert.equal(P.comments(post)[0].member_name, 'Old Person (removed)');
});

test('a new client link does not inherit a deleted one’s decisions, and only speaks on posts it shows', () => {
  const draft = insert(`INSERT INTO posts(ws,body,status,created_at) VALUES(1,'private draft','draft',?)`, Date.now());
  const waiting = insert(`INSERT INTO posts(ws,title,body,status,created_at) VALUES(1,'FIRST CLIENT','x','pending_approval',?)`, Date.now());
  const one = RV.createLink(1, { name: 'One' });
  const link = () => get('SELECT * FROM review_links WHERE ws=1 ORDER BY id DESC');
  assert.throws(() => RV.decide(link(), draft, { name: 'c', decision: 'comment', text: 'hi' }), /not on this page/);
  RV.decide(link(), waiting, { name: 'c', decision: 'changes', text: 'redo' });
  RV.deleteLink(1, one);
  RV.createLink(1, { name: 'Two' });
  const url = RV.listLinks(1)[0].url;
  assert.doesNotMatch(RV.reviewPage(url.split('/review/')[1]), /Your decisions/);
});

test('a part-sent post cannot be edited into being sent twice', async () => {
  const ok = account(1, 'webhook', 'other', 'ok'), bad = account(1, 'webhook', 'other', 'bad');
  const { seal } = await import('../lib/secrets.js');
  run('UPDATE accounts SET secret=? WHERE id=?', seal(JSON.stringify({ url: `${hookUrl}/ok` })), ok);
  run('UPDATE accounts SET secret=? WHERE id=?', seal(JSON.stringify({ url: `${hookUrl}/fail` })), bad);
  const [post] = P.savePost(1, owner, { body: 'hello', mode: 'now', targets: [{ account_id: ok }, { account_id: bad }] });
  await P.publishPost(post.id);
  assert.equal(get('SELECT status FROM posts WHERE id=?', post.id).status, 'scheduled', 'waiting for its retry');
  assert.throws(() => P.savePost(1, owner, { id: post.id, body: 'changed', mode: 'draft', targets: [{ account_id: ok }] }), /already gone out/);
});

test('a send cut off by a stop is held for a person to check, not sent again', async () => {
  const acc = account(1, 'sandbox', 'x');
  const [post] = P.savePost(1, owner, { body: 'hi', mode: 'now', targets: [{ account_id: acc }] });
  run(`UPDATE post_targets SET status='sending' WHERE post_id=?`, post.id);
  assert.equal(P.recoverInterrupted(), 1);
  assert.equal(P.getPost(post.id).status, 'failed');
  await P.tick();
  assert.equal(P.getPost(post.id).targets[0].status, 'interrupted');
  assert.equal((await P.retryPost(1, post.id)).status, 'published');
});

test('attachments and links that would be cut off are refused when saving', async () => {
  const pic = { mime: 'image/png' }, film = { mime: 'video/mp4' };
  assert.match(mediaProblem('bluesky', [film]), /video/);
  assert.match(mediaProblem('telegram', [pic, pic]), /one file/);
  assert.match(mediaProblem('x', [pic, film]), /on its own/);
  assert.equal(mediaProblem('x', [pic, pic]), '');
  const bs = account(1, 'bluesky', 'bluesky');
  assert.throws(() => P.savePost(1, owner, { body: 'a'.repeat(290), link: 'https://example.com/a-page', mode: 'approval', targets: [{ account_id: bs }] }), /over the Bluesky limit/);
  await assert.rejects(() => ADAPTERS.telegram.sendDm({ cfg: { chat_id: '@public' }, text: 'private code', to: {}, media: [] }), /no Telegram address/);
});

test('approving long after the planned time does not send at once', () => {
  assert.equal(P.approvedStatus({ scheduled_at: Date.now() - 30 * 86400000 }), 'approved');
  assert.equal(P.approvedStatus({ scheduled_at: Date.now() + 1000 }), 'scheduled');
});

test('imports report unreadable numbers and never guess a post or account', async () => {
  const acc = account(1, 'sandbox', 'linkedin');
  const [post] = P.savePost(1, owner, { body: 'Get 50% off today', mode: 'now', targets: [{ account_id: acc }] });
  await P.publishPost(post.id);
  const r = await api('POST', '/metrics/import', { csv: 'post_id,impressions,likes\n' + `${post.id},"12,345",abc` });
  assert.equal(r.data.updated, 0);
  assert.match(r.data.errors[0].error, /likes/);
  const t = await api('POST', '/metrics/import', { csv: 'text,impressions\nGet 50% off today,"12,345"\n%,9' });
  assert.equal(t.data.updated, 1);
  assert.equal(get('SELECT impressions i FROM post_metrics ORDER BY id DESC').i, 12345);
  const f = await api('POST', '/followers', { csv: 'day,followers\n2026-12-01,5\n' });
  assert.equal(f.data.updated, 0);
  assert.equal((await api('POST', '/followers', { account_id: acc, day: '2026-99-99', followers: 1 })).data.updated, 0);
});

test('odd input is a plain refusal, never a crash', async () => {
  for (const [method, path, body] of [['POST', '/posts/save', { scheduled_at: 1e20, body: 'x' }], ['POST', '/r/campaigns', { name: { a: 1 } }],
    ['POST', '/r/automations', { name: 'n', keywords: 'price' }], ['POST', '/inbox/bulk', { ids: [1], status: {} }], ['POST', '/posts/save', null]]) {
    assert.equal((await api(method, path, body)).status, 400, path);
  }
  for (const [method, path, body] of [['POST', '/posts/save', { body: 'x', targets: [null], media: '1' }], ['PUT', '/accounts/1/slots', { slots: [null] }]]) {
    assert.notEqual((await api(method, path, body)).status, 500, path);
  }
  assert.equal((await fetch(`${base}/%`)).status, 404);
});

test('search finds text with _ and %, and a bio link may use any alphabet', async () => {
  await api('POST', '/inbox', { author: 'M', author_handle: 'maya_c', body: 'hi', kind: 'dm' });
  assert.equal((await api('GET', '/inbox?q=maya_c')).data.length, 1);
  run(`INSERT INTO bio_pages(ws,slug,title,links,active,created_at) VALUES(1,'tee','Tee',?,1,?)`, JSON.stringify([{ label: 'Wiki', url: 'https://ja.wikipedia.org/wiki/日本' }]), Date.now());
  const r = await fetch(`${base}/b/tee/go/0`, { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /%E6%97%A5/);
});

test('a skipped hour moves forward everywhere, and more private ranges are blocked', () => {
  for (const [tz, mo, d, h] of [['Europe/London', 3, 29, 1], ['America/New_York', 3, 8, 2]]) assert.equal(zonedParts(zonedToEpoch(2026, mo, d, h, 30, tz), tz).h, h + 1, tz);
  for (const ip of ['64:ff9b::7f00:1', '2002:7f00:1::1', '198.18.0.1', '192.0.0.8']) assert.ok(isPrivateIp(ip), ip);
  assert.ok(!isPrivateIp('93.184.216.34'));
});
void all;
