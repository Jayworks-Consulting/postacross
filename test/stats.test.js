// Automatic figures against stand-in network servers. Nothing leaves this computer.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pf-st-'));
process.env.POSTACROSS_DATA = dir;
process.env.POSTACROSS_ALLOW_PRIVATE = '1';

const calls = [];
let replies = {};
const server = http.createServer((req, res) => {
  calls.push(req.url);
  const hit = Object.entries(replies).find(([k]) => req.url.includes(k));
  res.writeHead(hit ? 200 : 400, { 'content-type': 'application/json' });
  res.end(JSON.stringify(hit ? hit[1] : { error: { message: 'no permission' } }));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
Object.assign(process.env, { POSTACROSS_META_GRAPH: base, POSTACROSS_X_API: base, POSTACROSS_LINKEDIN_API: base });

const { get, run } = await import('../lib/db.js');
const ST = await import('../lib/stats.js');
const P = await import('../lib/posts.js');
const { seal } = await import('../lib/secrets.js');
after(() => { server.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold the database */ } });

const ws = Number(run(`INSERT INTO workspaces(name,created_at) VALUES('S',?)`, Date.now()).lastInsertRowid);
const account = (adapter, sec, pub = {}) => Number(run('INSERT INTO accounts(ws,network,name,adapter,config_public,secret,created_at) VALUES(?,?,?,?,?,?,?)', ws, adapter, adapter, adapter, JSON.stringify(pub), seal(JSON.stringify(sec)), Date.now()).lastInsertRowid);
const published = (acc, ext, ago = 1000) => {
  const post = Number(run(`INSERT INTO posts(ws,body,status,created_at) VALUES(?,'b','published',?)`, ws, Date.now()).lastInsertRowid);
  return Number(run(`INSERT INTO post_targets(post_id,account_id,status,external_id,published_at) VALUES(?,?,'published',?,?)`, post, acc, ext, Date.now() - ago).lastInsertRowid);
};
const latest = (t) => get('SELECT * FROM post_metrics WHERE target_id=? ORDER BY id DESC LIMIT 1', t);
const count = (t) => get('SELECT COUNT(*) n FROM post_metrics WHERE target_id=?', t).n;
const fetchIt = (id) => ST.fetchAccount(id, P.accountConfig);

test('figures are stored once, typed figures the network does not give are kept, and old posts are left alone', async () => {
  const id = account('instagram', { page_token: 't', page_id: 'P', ig_id: 'IG' });
  const t = published(id, 'M1');
  published(id, 'OLD', 90 * 86400000);
  run(`INSERT INTO post_metrics(ws,target_id,captured_at,reach,likes,clicks,source) VALUES(?,?,1,500,1,7,'manual')`, ws, t);
  replies = { '/M1?': { like_count: 12, comments_count: 3 }, '/IG?': { followers_count: 250 } };
  const r = await fetchIt(id);
  assert.equal(r.updated, 1);
  assert.equal(r.error, '');
  const m = latest(t);
  assert.deepEqual([m.likes, m.comments, m.reach, m.clicks, m.source], [12, 3, 500, 7, 'network + entered']);
  assert.ok(!calls.some((u) => u.includes('OLD') || u.includes('insights')), 'no insights call without the extra permission');
  assert.equal((await fetchIt(id)).updated, 0);
  assert.equal(count(t), 2, 'unchanged figures are not stored again');
  assert.equal(get('SELECT followers f FROM account_stats WHERE account_id=?', id).f, 250);
});

test('a missing insights permission still gets likes and comments, and says so', async () => {
  const id = account('instagram', { page_token: 't', page_id: 'P', ig_id: 'IG2' });
  const t = published(id, 'M2');
  ST.setStats(ws, id, { detail: true });
  replies = { '/M2?': { like_count: 4, comments_count: 0 }, '/IG2?': { followers_count: 9 } };
  const r = await fetchIt(id);
  assert.match(r.error, /views and reach/);
  assert.deepEqual([latest(t).likes, latest(t).impressions, latest(t).source], [4, null, 'network']);
});

test('X is off until switched on, and a typed follower count is not overwritten', async () => {
  const id = account('x', { access_token: 'a', expires_at: Date.now() + 3600000 });
  const t = published(id, '900');
  assert.ok(!ST.due().includes(id));
  calls.length = 0;
  await fetchIt(id);
  assert.equal(calls.length, 0);
  ST.setStats(ws, id, { on: true });
  run(`INSERT INTO account_stats(ws,account_id,day,followers,source) VALUES(?,?,?,77,'manual')`, ws, id, new Date().toISOString().slice(0, 10));
  replies = { '/2/tweets/900': { data: { public_metrics: { impression_count: 100, like_count: 5, reply_count: 1, retweet_count: 2, quote_count: 1, bookmark_count: 0 } } }, '/2/users/me': { data: { public_metrics: { followers_count: 80 } } } };
  await fetchIt(id);
  assert.deepEqual([latest(t).impressions, latest(t).shares], [100, 3]);
  assert.equal(get('SELECT followers f FROM account_stats WHERE account_id=?', id).f, 77);
});

test('a broken connection stops after three posts', async () => {
  const id = account('facebook_page', { page_token: 't', page_id: 'FB' });
  for (let i = 0; i < 8; i++) published(id, 'F' + i);
  replies = {};
  calls.length = 0;
  const r = await fetchIt(id);
  assert.equal(r.updated, 0);
  assert.ok(r.error);
  assert.ok(calls.length <= 7, `${calls.length} calls`);
  assert.ok(!ST.due().includes(id), 'waits before trying again');
});

test('whole Page and account figures are kept by day, only with the extra permission, and never made up', async () => {
  const A = await import('../lib/analytics.js');
  const fb = account('facebook_page', { page_token: 't', page_id: 'PG' });
  const at = (ago) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10) + 'T08:00:00+0000';
  const metric = (name, value) => ({ name, period: 'day', values: [{ value, end_time: at(1) }] });
  replies = { '/PG/insights': { data: [metric('page_media_view', 40), metric('page_total_media_view_unique', 25)] }, '/PG?': { followers_count: 5 } };
  calls.length = 0;
  await fetchIt(fb);
  assert.ok(!calls.some((u) => u.includes('insights')), 'no insights call without the permission');
  ST.setStats(ws, fb, { detail: true });
  assert.equal((await fetchIt(fb)).error, '');
  const row = () => get('SELECT * FROM account_insights WHERE account_id=?', fb);
  assert.deepEqual([row().day, row().views, row().reach, row().engagements], [at(2).slice(0, 10), 40, 25, null]);
  replies['/PG/insights'] = { data: [] };
  await fetchIt(fb);
  assert.equal(row().views, 40, 'an empty answer does not wipe what was there');

  const ig = account('instagram', { page_token: 't', page_id: 'P', ig_id: 'IG9' });
  ST.setStats(ws, ig, { detail: true });
  replies = { '/IG9/insights': { data: [{ name: 'views', total_value: { value: 10 } }, { name: 'reach', total_value: { value: 8 } }] }, '/IG9?': { followers_count: 3 } };
  await fetchIt(ig);
  const shown = A.pageFigures(ws).find((a) => a.account_id === ig);
  assert.deepEqual([shown.days.length, shown.views, shown.avgReach, shown.engagements], [2, 20, 8, null]);
});

test('LinkedIn Page figures need their own switch and permission', async () => {
  const id = account('linkedin_page', { access_token: 'a', author_urn: 'urn:li:organization:5', expires_at: Date.now() + 3600000 });
  ST.setStats(ws, id, { detail: true });
  const start = Math.floor(Date.now() / 86400000 - 1) * 86400000;
  replies = { '/rest/organizationalEntityShareStatistics': { elements: [{ timeRange: { start }, totalShareStatistics: { impressionCount: 300, uniqueImpressionsCount: 200, likeCount: 4, commentCount: 1, shareCount: 2, clickCount: 3 } }] }, '/rest/networkSizes': { firstDegreeSize: 11 } };
  const row = () => get('SELECT * FROM account_insights WHERE account_id=?', id);
  const scopes = () => ST.extraScopes(get('SELECT * FROM accounts WHERE id=?', id));
  calls.length = 0;
  await fetchIt(id);
  assert.ok(!calls.some((u) => u.includes('organizationalEntity')) && !row());
  assert.deepEqual(scopes(), ['r_organization_social']);
  ST.setStats(ws, id, { page: true });
  assert.ok(scopes().includes('rw_organization_admin'));
  assert.equal((await fetchIt(id)).error, '');
  assert.deepEqual([row().day, row().views, row().reach, row().engagements], [new Date(start).toISOString().slice(0, 10), 300, 200, 10]);
});

