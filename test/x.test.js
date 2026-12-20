import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pf-x-'));
process.env.POSTACROSS_DATA = dir;
process.env.POSTACROSS_ALLOW_PRIVATE = '1';

const { db, get, run } = await import('../lib/db.js');
const { seal, open } = await import('../lib/secrets.js');
const XL = await import('../lib/x.js');
const P = await import('../lib/posts.js');
const { createServer } = await import('../server.js');

const calls = [];
let mock, app, acc, tweetStatus = 200, videoState = 'succeeded', refreshCount = 0;
const owner = () => get('SELECT * FROM members WHERE id=1');
const secOf = () => JSON.parse(open(get('SELECT secret FROM accounts WHERE id=?', acc).secret));
const setSec = (o) => run('UPDATE accounts SET secret=? WHERE id=?', seal(JSON.stringify(o)), acc);

before(async () => {
  mock = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const c = { m: req.method, u: req.url, h: req.headers, b: Buffer.concat(chunks).toString('latin1') };
      calls.push(c);
      const j = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/2/oauth2/token') {
        const f = new URLSearchParams(c.b);
        if (f.get('grant_type') === 'refresh_token') {
          refreshCount++;
          if (f.get('refresh_token') !== secOf().refresh_token) return j({ error: 'invalid_request', error_description: 'refresh token already used' }, 400);
          return j({ access_token: 'AT_NEW' + refreshCount, refresh_token: 'RT_NEW' + refreshCount, expires_in: 7200 });
        }
        return j({ access_token: 'AT1', refresh_token: 'RT1', expires_in: 7200 });
      }
      if (req.url === '/2/users/me') return j({ data: { id: '42', username: 'coffee' } });
      if (req.url === '/2/media/upload') return j({ data: { id: 'MEDIA1' } });
      if (req.url === '/2/media/metadata') return j({});
      if (req.url === '/2/media/upload/initialize') return j({ data: { id: 'VID1' } });
      if (req.url === '/2/media/upload/VID1/append') return j({});
      if (req.url === '/2/media/upload/VID1/finalize') return j({ data: { id: 'VID1', processing_info: { state: 'pending', check_after_secs: 0 } } });
      if (req.url.startsWith('/2/media/upload?command=STATUS')) return j({ data: { processing_info: { state: videoState } } });
      if (req.url === '/2/tweets') return tweetStatus === 200 ? j({ data: { id: 'T' + calls.length } }, 201) : j({ title: 'CreditsDepleted', detail: 'Your enrolled account does not have any credits' }, tweetStatus);
      j({}, 404);
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${mock.address().port}`;
  process.env.POSTACROSS_X_API = base; process.env.POSTACROSS_X_WWW = base;
  app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  run(`INSERT INTO workspaces(id,name,tz,created_at) VALUES(1,'T','UTC',?)`, Date.now());
  run(`INSERT OR IGNORE INTO members(id,name,role,created_at) VALUES(1,'O','owner',?)`, Date.now());
  acc = Number(run(`INSERT INTO accounts(ws,network,name,handle,adapter,config_public,secret,created_at) VALUES(1,'x','X','','x',?,?,?)`, JSON.stringify({ client_id: 'CID' }), seal(JSON.stringify({ client_secret: 'CSEC' })), Date.now()).lastInsertRowid);
  writeFileSync(join(dir, 'media', 'a.png'), Buffer.from([137, 80]));
});
after(() => { mock.close(); app.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
const post = async (text, extra = {}) => { const p = P.savePost(1, owner(), { body: text, targets: [{ account_id: acc }], mode: 'now', ...extra })[0]; await P.publishPost(p.id); return P.getPost(p.id); };

test('sign-in uses PKCE (S256) and needs the client id', () => {
  assert.throws(() => XL.startAuth({ accountId: 1, ws: 1, clientId: '', redirect: 'x' }), /Client ID/);
  const u = new URL(XL.startAuth({ accountId: acc, ws: 1, clientId: 'CID', redirect: 'http://localhost:3611/oauth/x/callback' }));
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.match(u.searchParams.get('scope'), /offline\.access/); assert.match(u.searchParams.get('scope'), /tweet\.write/);
  const st = XL.takeState(u.searchParams.get('state'));
  assert.equal(createHash('sha256').update(st.verifier).digest('base64url'), u.searchParams.get('code_challenge'));
  assert.equal(XL.takeState(u.searchParams.get('state')), null);
});

test('callback exchanges the code with the verifier and Basic auth, and stores sealed tokens', async () => {
  const u = new URL(XL.startAuth({ accountId: acc, ws: 1, clientId: 'CID', redirect: 'http://localhost:3611/oauth/x/callback' }));
  const challenge = u.searchParams.get('code_challenge');
  const r = await fetch(`http://127.0.0.1:${app.address().port}/oauth/x/callback?code=CODE&state=${u.searchParams.get('state')}`, { redirect: 'manual' });
  assert.match(r.headers.get('location'), /oauth=ok/);
  const tok = calls.find((c) => c.u === '/2/oauth2/token');
  const f = new URLSearchParams(tok.b);
  assert.equal(f.get('code'), 'CODE'); assert.equal(createHash('sha256').update(f.get('code_verifier')).digest('base64url'), challenge);
  assert.equal(tok.h.authorization, 'Basic ' + Buffer.from('CID:CSEC').toString('base64'));
  const row = get('SELECT * FROM accounts WHERE id=?', acc);
  assert.ok(!row.secret.includes('AT1') && !row.secret.includes('RT1'));
  assert.equal(row.handle, 'coffee');
  assert.equal(secOf().refresh_token, 'RT1'); assert.equal(secOf().client_secret, 'CSEC');
  const bad = await fetch(`http://127.0.0.1:${app.address().port}/oauth/x/callback?code=C&state=forged`, { redirect: 'manual' });
  assert.match(bad.headers.get('location'), /oauth=fail/);
});

test('text post sends bearer token and builds the link', async () => {
  const t = await post('Hello from PostAcross');
  assert.equal(t.status, 'published', t.targets[0].error);
  assert.match(t.targets[0].external_url, /^https:\/\/x\.com\/coffee\/status\/T\d+$/);
  const c = calls.filter((x) => x.u === '/2/tweets').pop();
  assert.equal(c.h.authorization, 'Bearer AT1'); assert.deepEqual(JSON.parse(c.b), { text: 'Hello from PostAcross' });
});

test('image post uploads first, attaches media ids; first comment is a reply', async () => {
  const mid = Number(run(`INSERT INTO media(ws,filename,mime,size,file,alt,created_at) VALUES(1,'a.png','image/png',2,'a.png','a mug',?)`, Date.now()).lastInsertRowid);
  const t = await post('With picture', { media: [mid], first_comment: 'more here' });
  assert.equal(t.status, 'published', t.targets[0].error);
  const tweets = calls.filter((x) => x.u === '/2/tweets').slice(-2).map((x) => JSON.parse(x.b));
  assert.deepEqual(tweets[0].media, { media_ids: ['MEDIA1'] });
  assert.equal(tweets[1].reply.in_reply_to_tweet_id, t.targets[0].external_id); assert.equal(tweets[1].text, 'more here');
  assert.ok(calls.some((x) => x.u === '/2/media/metadata'));
});

test('a video goes up in pieces, is processed, then attached; failures post nothing', async () => {
  writeFileSync(join(dir, 'media', 'v.mp4'), Buffer.alloc(5 * 1024 * 1024));
  const mid = Number(run(`INSERT INTO media(ws,filename,mime,size,file,created_at) VALUES(1,'v.mp4','video/mp4',?,'v.mp4',?)`, 5 * 1024 * 1024, Date.now()).lastInsertRowid);
  calls.length = 0;
  assert.equal((await post('video', { media: [mid] })).targets[0].status, 'published');
  assert.deepEqual(JSON.parse(calls.find((c) => c.u === '/2/media/upload/initialize').b), { media_type: 'video/mp4', total_bytes: 5242880, media_category: 'tweet_video' });
  assert.equal(calls.filter((c) => c.u === '/2/media/upload/VID1/append').length, 2);
  assert.deepEqual(JSON.parse(calls.find((c) => c.u === '/2/tweets').b).media, { media_ids: ['VID1'] });
  videoState = 'failed'; calls.length = 0;
  const bad = await post('broken video', { media: [mid] });
  assert.match(bad.targets[0].error, /could not process/);
  assert.ok(!calls.some((c) => c.u === '/2/tweets'));
  videoState = 'succeeded';
});
test('an expired access token refreshes once, saves the rotated pair, even with two posts at once', async () => {
  setSec({ ...secOf(), expires_at: Date.now() - 1000 });
  refreshCount = 0;
  const a = P.savePost(1, owner(), { body: 'one', targets: [{ account_id: acc }], mode: 'now' })[0];
  const b = P.savePost(1, owner(), { body: 'two', targets: [{ account_id: acc }], mode: 'now' })[0];
  await Promise.all([P.publishPost(a.id), P.publishPost(b.id)]);
  assert.equal(P.getPost(a.id).status, 'published', P.getPost(a.id).targets[0].error);
  assert.equal(P.getPost(b.id).status, 'published', P.getPost(b.id).targets[0].error);
  assert.equal(refreshCount, 1, 'single-use refresh token is spent exactly once');
  assert.equal(secOf().refresh_token, 'RT_NEW1'); assert.equal(secOf().access_token, 'AT_NEW1');
  assert.equal(calls.filter((x) => x.u === '/2/tweets').pop().h.authorization, 'Bearer AT_NEW1');
});

test('plan or credit problems show X\'s own reason; expiry without a refresh token asks to reconnect', async () => {
  tweetStatus = 402;
  assert.match((await post('no credits')).targets[0].error, /credit/i);
  tweetStatus = 429;
  assert.match((await post('too many')).targets[0].error, /rate limit|cap/i);
  tweetStatus = 200;
  const { refresh_token, ...rest } = secOf();
  setSec({ ...rest, expires_at: Date.now() - 1000 });
  const n = calls.length;
  assert.match((await post('late')).targets[0].error, /expired/);
  assert.equal(calls.length, n, 'nothing sent to X');
});
