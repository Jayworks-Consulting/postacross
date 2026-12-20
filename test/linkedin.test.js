import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pf-li-'));
process.env.POSTACROSS_DATA = dir;
process.env.POSTACROSS_ALLOW_PRIVATE = '1';

const { db, get, run } = await import('../lib/db.js');
const { seal, open } = await import('../lib/secrets.js');
const LI = await import('../lib/linkedin.js');
const P = await import('../lib/posts.js');
const { createServer } = await import('../server.js');

const calls = [];
let mock, app, base, acc;
const owner = () => get('SELECT * FROM members WHERE id=1');

before(async () => {
  mock = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      calls.push({ m: req.method, u: req.url, h: req.headers, b: Buffer.concat(chunks).toString('utf8') });
      const j = (code, o, h = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(o)); };
      if (req.url === '/oauth/v2/accessToken') return j(200, { access_token: 'AT123', expires_in: 5184000 });
      if (req.url === '/v2/userinfo') return j(200, { sub: 'abc123', name: 'Test Person' });
      if (req.url.startsWith('/rest/images?action=initializeUpload')) return j(200, { value: { uploadUrl: `${base}/upload/1`, image: 'urn:li:image:XYZ' } });
      if (req.url === '/upload/1') { res.writeHead(201); return res.end(); }
      if (req.url === '/rest/videos?action=initializeUpload') return j(200, { value: { video: 'urn:li:video:V1', uploadToken: '', uploadInstructions: [{ uploadUrl: `${base}/part/1`, firstByte: 0, lastByte: 3 }, { uploadUrl: `${base}/part/2`, firstByte: 4, lastByte: 5 }] } });
      if (req.url.startsWith('/part/')) { res.writeHead(200, { etag: `"tag${req.url.slice(6)}"` }); return res.end(); }
      if (req.url === '/rest/videos?action=finalizeUpload') return j(200, {});
      if (req.url === '/rest/videos/urn%3Ali%3Avideo%3AV1') return j(200, { status: 'AVAILABLE' });
      if (req.url === '/rest/posts') return j(201, {}, { 'x-restli-id': 'urn:li:share:777' });
      j(404, {});
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${mock.address().port}`;
  process.env.POSTACROSS_LINKEDIN_BASE = base; process.env.POSTACROSS_LINKEDIN_API = base;
  app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  run(`INSERT INTO workspaces(id,name,tz,created_at) VALUES(1,'T','UTC',?)`, Date.now());
  run(`INSERT OR IGNORE INTO members(id,name,role,created_at) VALUES(1,'O','owner',?)`, Date.now());
  acc = Number(run(`INSERT INTO accounts(ws,network,name,adapter,config_public,secret,created_at) VALUES(1,'linkedin','LI','linkedin',?,?,?)`,
    JSON.stringify({ client_id: 'cid' }), seal(JSON.stringify({ client_secret: 'sec' })), Date.now()).lastInsertRowid);
});
after(() => { mock.close(); app.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });

test('default API version is two months back, YYYYMM', () => {
  assert.equal(LI.defaultVersion(new Date(Date.UTC(2026, 10, 28))), '202609');
  assert.equal(LI.defaultVersion(new Date(Date.UTC(2026, 0, 5))), '202511');
});

test('commentary escaping keeps hashtags and links, escapes markup characters', () => {
  assert.equal(LI.escapeCommentary('Hi (you) #tag_1 *x* https://a.com/b_c~d'), 'Hi \\(you\\) #tag\\_1 \\*x\\* https://a.com/b_c~d');
});

test('connecting needs keys first; sign-in state is single use', () => {
  assert.throws(() => LI.startAuth({ accountId: 1, ws: 1, clientId: '', redirect: 'x' }), /Client ID/);
  const url = new URL(LI.startAuth({ accountId: acc, ws: 1, clientId: 'cid', redirect: 'http://localhost:3611/oauth/linkedin/callback' }));
  assert.equal(url.searchParams.get('scope'), 'openid profile w_member_social');
  const st = url.searchParams.get('state');
  assert.ok(LI.takeState(st));
  assert.equal(LI.takeState(st), null);
  assert.equal(LI.takeState('nope'), null);
});

test('OAuth callback stores sealed tokens; forged state is refused', async () => {
  const url = new URL(LI.startAuth({ accountId: acc, ws: 1, clientId: 'cid', redirect: 'http://localhost:3611/oauth/linkedin/callback' }));
  const port = app.address().port;
  const r = await fetch(`http://127.0.0.1:${port}/oauth/linkedin/callback?code=thecode&state=${url.searchParams.get('state')}`, { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /oauth=ok/);
  const tok = calls.find((c) => c.u === '/oauth/v2/accessToken');
  assert.match(tok.b, /code=thecode/); assert.match(tok.b, /client_secret=sec/);
  const row = get('SELECT * FROM accounts WHERE id=?', acc);
  assert.ok(!row.secret.includes('AT123'), 'token is sealed at rest');
  const sec = JSON.parse(open(row.secret));
  assert.equal(sec.access_token, 'AT123'); assert.equal(sec.author_urn, 'urn:li:person:abc123'); assert.equal(sec.client_secret, 'sec');
  const bad = await fetch(`http://127.0.0.1:${port}/oauth/linkedin/callback?code=x&state=forged`, { redirect: 'manual' });
  assert.match(bad.headers.get('location'), /oauth=fail/);
});

test('publishes text with the right headers and body', async () => {
  const p = P.savePost(1, owner(), { body: 'Hello (world) #launch', targets: [{ account_id: acc }], mode: 'now' })[0];
  await P.publishPost(p.id);
  const t = P.getPost(p.id);
  assert.equal(t.status, 'published', t.targets[0].error);
  assert.equal(t.targets[0].external_url, 'https://www.linkedin.com/feed/update/urn:li:share:777/');
  const c = calls.filter((x) => x.u === '/rest/posts').pop();
  assert.equal(c.h.authorization, 'Bearer AT123'); assert.match(c.h['linkedin-version'], /^\d{6}$/); assert.equal(c.h['x-restli-protocol-version'], '2.0.0');
  const b = JSON.parse(c.b);
  assert.equal(b.author, 'urn:li:person:abc123'); assert.equal(b.commentary, 'Hello \\(world\\) #launch'); assert.equal(b.lifecycleState, 'PUBLISHED'); assert.equal(b.visibility, 'PUBLIC');
});

test('publishes an image through the upload steps', async () => {
  writeFileSync(join(dir, 'media', 'pic.png'), Buffer.from([137, 80, 78, 71]));
  const mid = Number(run(`INSERT INTO media(ws,filename,mime,size,file,alt,created_at) VALUES(1,'pic.png','image/png',4,'pic.png','a cat',?)`, Date.now()).lastInsertRowid);
  const p = P.savePost(1, owner(), { body: 'With picture', media: [mid], targets: [{ account_id: acc }], mode: 'now' })[0];
  await P.publishPost(p.id);
  assert.equal(P.getPost(p.id).status, 'published');
  assert.ok(calls.some((x) => x.u === '/upload/1' && x.m === 'PUT'));
  const b = JSON.parse(calls.filter((x) => x.u === '/rest/posts').pop().b);
  assert.deepEqual(b.content.media, { id: 'urn:li:image:XYZ', altText: 'a cat' });
});

test('expired connection fails clearly without calling LinkedIn', async () => {
  const sec = JSON.parse(open(get('SELECT secret FROM accounts WHERE id=?', acc).secret));
  run('UPDATE accounts SET secret=? WHERE id=?', seal(JSON.stringify({ ...sec, expires_at: Date.now() - 1000 })), acc);
  const n = calls.length;
  const p = P.savePost(1, owner(), { body: 'late', targets: [{ account_id: acc }], mode: 'now' })[0];
  await P.publishPost(p.id);
  assert.match(P.getPost(p.id).targets[0].error, /expired/);
  assert.equal(calls.length, n);
  await assert.rejects(LI.check({}), /Not connected/);
});

test('company Page: org scopes, numeric Page id required, signs in without profile lookup', async () => {
  assert.equal(LI.orgIdOk('12345678'), true); assert.equal(LI.orgIdOk('abc'), false); assert.equal(LI.orgIdOk(''), false);
  const u = new URL(LI.startAuth({ accountId: 1, ws: 1, clientId: 'cid', redirect: 'http://localhost:3611/oauth/linkedin/callback', scopes: LI.SCOPES_ORG }));
  assert.match(u.searchParams.get('scope'), /w_organization_social/); assert.doesNotMatch(u.searchParams.get('scope'), /openid/);
  const pg = Number(run(`INSERT INTO accounts(ws,network,name,adapter,config_public,secret,created_at) VALUES(1,'linkedin','Page','linkedin_page',?,?,?)`,
    JSON.stringify({ client_id: 'cid', organization_id: '987654' }), seal(JSON.stringify({ client_secret: 'sec' })), Date.now()).lastInsertRowid);
  const st = new URL(LI.startAuth({ accountId: pg, ws: 1, clientId: 'cid', redirect: 'http://localhost:3611/oauth/linkedin/callback', scopes: LI.SCOPES_ORG })).searchParams.get('state');
  const before = calls.filter((c) => c.u === '/v2/userinfo').length;
  const r = await fetch(`http://127.0.0.1:${app.address().port}/oauth/linkedin/callback?code=c&state=${st}`, { redirect: 'manual' });
  assert.match(r.headers.get('location'), /oauth=ok/);
  assert.equal(calls.filter((c) => c.u === '/v2/userinfo').length, before, 'no profile lookup for Pages');
  assert.equal(JSON.parse(open(get('SELECT secret FROM accounts WHERE id=?', pg).secret)).author_urn, 'urn:li:organization:987654');

  const p = P.savePost(1, owner(), { body: 'Company news', targets: [{ account_id: pg }], mode: 'now' })[0];
  await P.publishPost(p.id);
  assert.equal(P.getPost(p.id).status, 'published', P.getPost(p.id).targets[0].error);
  assert.equal(JSON.parse(calls.filter((x) => x.u === '/rest/posts').pop().b).author, 'urn:li:organization:987654');
  assert.match(await LI.check(JSON.parse(open(get('SELECT secret FROM accounts WHERE id=?', pg).secret))), /Page 987654/);
});

test('Page sign-in asks only for the posting scope by default, and a custom scope list is validated', () => {
  assert.equal(LI.SCOPES_ORG, 'w_organization_social');
  assert.equal(LI.cleanScopes(''), '');
  assert.equal(LI.cleanScopes('w_organization_social, rw_organization_admin'), 'w_organization_social rw_organization_admin');
  assert.throws(() => LI.cleanScopes('w_organization_social; drop'), /lowercase/);
  assert.throws(() => LI.cleanScopes('https://evil'), /lowercase/);
});

test('a video is sent in the parts LinkedIn asks for, finished with their receipts, then posted', async () => {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(dir, 'media', 'v.mp4'), 'abcdef');
  const before = calls.length;
  const r = await LI.publish({ cfg: { access_token: 'AT', author_urn: 'urn:li:person:abc123' }, text: 'Watch', title: 'Our roast', media: [{ path: join(dir, 'media', 'v.mp4'), mime: 'video/mp4', filename: 'v.mp4' }] });
  assert.equal(r.id, 'urn:li:share:777');
  const mine = calls.slice(before);
  assert.deepEqual(mine.filter((c) => c.u.startsWith('/part/')).map((c) => c.b), ['abcd', 'ef']);
  assert.deepEqual(JSON.parse(mine.find((c) => c.u.endsWith('finalizeUpload')).b).finalizeUploadRequest.uploadedPartIds, ['tag1', 'tag2']);
  assert.deepEqual(JSON.parse(mine.find((c) => c.u === '/rest/posts').b).content, { media: { id: 'urn:li:video:V1', title: 'Our roast' } });
  await assert.rejects(() => LI.publish({ cfg: { access_token: 'AT', author_urn: 'urn:li:person:a' }, text: 'x', media: [{ mime: 'video/webm' }] }), /MP4/);
});
