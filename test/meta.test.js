import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pf-meta-'));
process.env.POSTACROSS_DATA = dir;
process.env.POSTACROSS_ALLOW_PRIVATE = '1';
process.env.POSTACROSS_META_POLL_MS = '5';

const { db, get, run } = await import('../lib/db.js');
const { seal, open } = await import('../lib/secrets.js');
const META = await import('../lib/meta.js');
const P = await import('../lib/posts.js');
const { createServer } = await import('../server.js');

const calls = [];
let mock, app, fb, ig, videoPolls = 0, twoPages = false;
const owner = () => get('SELECT * FROM members WHERE id=1');
const body = (c) => Object.fromEntries(new URLSearchParams(c.b));

before(async () => {
  mock = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const c = { m: req.method, u: req.url, h: req.headers, b: Buffer.concat(chunks).toString('latin1') };
      calls.push(c);
      const j = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      const path = req.url.split('?')[0];
      if (path === '/oauth/access_token') return j(req.url.includes('fb_exchange_token') ? { access_token: 'LONG' } : { access_token: 'SHORT' });
      if (path === '/me') return j({ name: 'Test Person' });
      if (path === '/me/accounts') return j({ data: [{ id: 'P1', name: 'Coffee Page', access_token: 'PTOKEN1', instagram_business_account: { id: 'IG1', username: 'coffee_ig' } }, ...(twoPages ? [{ id: 'P2', name: 'Other Page', access_token: 'PTOKEN2' }] : [])] });
      if (path === '/P1/feed') return j({ id: 'P1_100' });
      if (path === '/P1/photos') return j({ id: 'ph' + calls.length, post_id: 'P1_200' });
      if (path === '/P1/photo_stories') return j({ success: true, post_id: 'STORY1' });
      if (path === '/P1/video_stories') return j(c.b.includes('upload_phase=start') ? { video_id: 'VID7', upload_url: `http://127.0.0.1:${mock.address().port}/upload/VID7` } : { success: true, post_id: 'STORY2' });
      if (path === '/upload/VID7') return j({ success: true });
      if (path === '/P1_100/comments') return j({ id: 'c1' });
      if (path === '/P1') return j({ name: 'Coffee Page' });
      if (path === '/IG1') return j({ username: 'coffee_ig' });
      if (path === '/IG1/media') return j({ id: 'cont' + calls.length });
      if (path.startsWith('/cont') && req.url.includes('status_code')) return j({ status_code: ++videoPolls < 3 ? 'IN_PROGRESS' : 'FINISHED' });
      if (path === '/IG1/media_publish') return j({ id: 'MEDIA9' });
      if (path === '/MEDIA9') return j({ permalink: 'https://www.instagram.com/p/XYZ/' });
      if (path === '/MEDIA9/comments') return j({ id: 'ic1' });
      if (path === '/P1/bad') return j({}, 404);
      j({ error: { message: 'Invalid OAuth access token.', code: 190 } }, 400);
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${mock.address().port}`;
  process.env.POSTACROSS_META_GRAPH = base; process.env.POSTACROSS_META_DIALOG = base;
  app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  run(`INSERT INTO workspaces(id,name,tz,created_at) VALUES(1,'T','UTC',?)`, Date.now());
  run(`INSERT OR IGNORE INTO members(id,name,role,created_at) VALUES(1,'O','owner',?)`, Date.now());
  const mk = (net, adapter) => Number(run(`INSERT INTO accounts(ws,network,name,adapter,config_public,secret,created_at) VALUES(1,?,?,?,?,?,?)`, net, net, adapter, JSON.stringify({ app_id: 'APP' }), seal(JSON.stringify({ app_secret: 'SEC' })), Date.now()).lastInsertRowid);
  fb = mk('facebook', 'facebook_page'); ig = mk('instagram', 'instagram');
  writeFileSync(join(dir, 'media', 'a.jpg'), Buffer.from([255, 216, 255]));
  writeFileSync(join(dir, 'media', 'v.mp4'), Buffer.from([0, 0, 0, 24]));
});
after(() => { mock.close(); app.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });

const media = (file, mime, alt = '') => Number(run(`INSERT INTO media(ws,filename,mime,size,file,alt,created_at) VALUES(1,?,?,3,?,?,?)`, file, mime, file, alt, Date.now()).lastInsertRowid);
async function connect(id) {
  const url = new URL(META.startAuth({ accountId: id, ws: 1, appId: 'APP', redirect: 'http://localhost:3611/oauth/meta/callback' }));
  assert.equal(url.searchParams.get('scope').includes('instagram_content_publish'), true);
  return fetch(`http://127.0.0.1:${app.address().port}/oauth/meta/callback?code=C&state=${url.searchParams.get('state')}`, { redirect: 'manual' });
}

test('sign-in needs the app id; state is single use; version is optional', () => {
  assert.throws(() => META.startAuth({ accountId: 1, ws: 1, appId: '', redirect: 'x' }), /App ID/);
  assert.match(META.startAuth({ accountId: 1, ws: 1, appId: 'A', redirect: 'http://x/cb', version: '23.0' }), /\/v23\.0\/dialog\/oauth/);
  assert.doesNotMatch(META.startAuth({ accountId: 1, ws: 1, appId: 'A', redirect: 'http://x/cb' }), /\/v\d/);
  const st = new URL(META.startAuth({ accountId: 1, ws: 1, appId: 'A', redirect: 'http://x/cb' })).searchParams.get('state');
  assert.ok(META.takeState(st)); assert.equal(META.takeState(st), null);
});

test('callback with one Page connects directly and keeps tokens sealed', async () => {
  const r = await connect(fb);
  assert.match(r.headers.get('location'), /oauth=ok/);
  assert.doesNotMatch(r.headers.get('location'), /pick=/);
  assert.match(calls.find((c) => c.u.includes('fb_exchange_token')).u, /fb_exchange_token=SHORT/);
  const row = get('SELECT * FROM accounts WHERE id=?', fb);
  assert.ok(!row.secret.includes('PTOKEN1'));
  const sec = JSON.parse(open(row.secret));
  assert.equal(sec.page_id, 'P1'); assert.equal(sec.page_token, 'PTOKEN1'); assert.equal(sec.ig_id, 'IG1'); assert.equal(sec.app_secret, 'SEC');
  assert.ok(!('access_token' in sec) || sec.access_token !== 'LONG', 'long-lived user token is not kept');
});

test('several Pages ask the user to choose; choosing swaps the token', async () => {
  twoPages = true;
  const r = await connect(ig);
  assert.match(r.headers.get('location'), new RegExp(`pick=${ig}`));
  assert.equal(JSON.parse(open(get('SELECT secret FROM accounts WHERE id=?', ig).secret)).page_token, undefined);
  const sec = JSON.parse(open(get('SELECT secret FROM accounts WHERE id=?', ig).secret));
  assert.throws(() => META.needPage(sec), /Pick which Page/);
  const chosen = META.selectPage(sec, 'P1');
  assert.equal(chosen.page_token, 'PTOKEN1'); assert.equal(chosen.pages.length, 2);
  assert.throws(() => META.selectPage(sec, 'NOPE'), /not in the list/);
  run('UPDATE accounts SET secret=? WHERE id=?', seal(JSON.stringify(chosen)), ig);
  twoPages = false;
});

test('Facebook text post with first comment', async () => {
  const p = P.savePost(1, owner(), { body: 'Hello page', first_comment: 'link in comments', targets: [{ account_id: fb }], mode: 'now' })[0];
  await P.publishPost(p.id);
  const t = P.getPost(p.id);
  assert.equal(t.status, 'published', t.targets[0].error);
  assert.equal(t.targets[0].external_url, 'https://www.facebook.com/P1_100');
  const feed = calls.filter((c) => c.u.startsWith('/P1/feed')).pop();
  assert.equal(body(feed).message, 'Hello page'); assert.equal(body(feed).access_token, 'PTOKEN1');
  assert.equal(body(calls.filter((c) => c.u.startsWith('/P1_100/comments')).pop()).message, 'link in comments');
});

test('Facebook photo post uploads the file', async () => {
  const mid = media('a.jpg', 'image/jpeg', 'a cup');
  const p = P.savePost(1, owner(), { body: 'Pic', media: [mid], targets: [{ account_id: fb }], mode: 'now' })[0];
  await P.publishPost(p.id);
  const t = P.getPost(p.id);
  assert.equal(t.status, 'published', t.targets[0].error);
  assert.equal(t.targets[0].external_url, 'https://www.facebook.com/P1_200');
  const c = calls.filter((x) => x.u.startsWith('/P1/photos')).pop();
  assert.match(c.h['content-type'], /multipart/); assert.match(c.b, /name="alt_text_custom"[\s\S]*a cup/); assert.match(c.b, /name="source"; filename="a.jpg"/);
});

test('Instagram refuses private image addresses and posts without media', async () => {
  const real = process.env.POSTACROSS_ALLOW_PRIVATE;
  const mid = media('a.jpg', 'image/jpeg');
  process.env.POSTACROSS_ALLOW_PRIVATE = '0';
  await assert.rejects(() => META.publishInstagram({ cfg: { page_token: 'x', ig_id: 'IG1' }, text: 't', media: [{ url: 'http://localhost:3611/media/1/a.jpg', mime: 'image/jpeg' }] }), /public/);
  process.env.POSTACROSS_ALLOW_PRIVATE = real;
  const p = P.savePost(1, owner(), { body: 'no media', targets: [{ account_id: ig }], mode: 'now' })[0];
  await P.publishPost(p.id);
  assert.match(P.getPost(p.id).targets[0].error, /image or video/);
  void mid;
});

test('Instagram image: create container, publish, fetch permalink, first comment', async () => {
  const mid = media('a.jpg', 'image/jpeg', 'alt');
  const p = P.savePost(1, owner(), { body: 'IG caption #x', first_comment: 'first!', media: [mid], targets: [{ account_id: ig }], mode: 'now' })[0];
  await P.publishPost(p.id);
  const t = P.getPost(p.id);
  assert.equal(t.status, 'published', t.targets[0].error);
  assert.equal(t.targets[0].external_url, 'https://www.instagram.com/p/XYZ/');
  const c = body(calls.filter((x) => x.u.startsWith('/IG1/media') && !x.u.includes('publish')).pop());
  assert.match(c.image_url, /\/media\/\d+\/a\.jpg\?k=a$/); assert.equal(c.caption, 'IG caption #x'); assert.equal(c.alt_text, 'alt');
  assert.equal(body(calls.filter((x) => x.u.startsWith('/IG1/media_publish')).pop()).creation_id.startsWith('cont'), true);
  assert.equal(body(calls.filter((x) => x.u.startsWith('/MEDIA9/comments')).pop()).message, 'first!');
});

test('Instagram carousel and reel (waits until processing finishes)', async () => {
  const a = media('a.jpg', 'image/jpeg'), b = media('a.jpg', 'image/jpeg');
  let p = P.savePost(1, owner(), { body: 'two', media: [a, b], targets: [{ account_id: ig }], mode: 'now' })[0];
  await P.publishPost(p.id);
  assert.equal(P.getPost(p.id).status, 'published');
  const parent = body(calls.filter((x) => x.u.startsWith('/IG1/media') && !x.u.includes('publish')).pop());
  assert.equal(parent.media_type, 'CAROUSEL'); assert.equal(parent.children.split(',').length, 2);
  const v = media('v.mp4', 'video/mp4'); videoPolls = 0;
  p = P.savePost(1, owner(), { body: 'reel', media: [v], targets: [{ account_id: ig }], mode: 'now' })[0];
  await P.publishPost(p.id);
  assert.equal(P.getPost(p.id).status, 'published', P.getPost(p.id).targets[0].error);
  assert.ok(videoPolls >= 3);
  assert.equal(body(calls.filter((x) => x.u.startsWith('/IG1/media') && !x.u.includes('publish')).pop()).media_type, 'REELS');
});

test('a rejected token gives a Reconnect message', async () => {
  const sec = JSON.parse(open(get('SELECT secret FROM accounts WHERE id=?', fb).secret));
  run('UPDATE accounts SET secret=? WHERE id=?', seal(JSON.stringify({ ...sec, page_token: 'BAD', page_id: 'PX' })), fb);
  const p = P.savePost(1, owner(), { body: 'will fail', targets: [{ account_id: fb }], mode: 'now' })[0];
  await P.publishPost(p.id);
  assert.match(P.getPost(p.id).targets[0].error, /Reconnect/);
});

test('each account type asks only for its own permissions; a Configuration ID replaces the list', () => {
  const q = (o) => new URL(META.startAuth({ accountId: 1, ws: 1, appId: 'A', redirect: 'http://x/cb', ...o })).searchParams;
  assert.doesNotMatch(q({ kind: 'facebook' }).get('scope'), /instagram/);
  assert.match(q({ kind: 'instagram' }).get('scope'), /instagram_content_publish/);
  assert.doesNotMatch(q({ kind: 'instagram' }).get('scope'), /pages_manage_posts/);
  assert.equal(q({ scopes: 'pages_show_list business_management' }).get('scope'), 'pages_show_list,business_management');
  assert.equal(q({ configId: '123456789' }).get('config_id'), '123456789');
  assert.equal(q({ configId: '123456789' }).has('scope'), false);
  assert.throws(() => q({ configId: 'abc' }), /digits/);
  assert.throws(() => q({ scopes: 'x&y=1' }), /lowercase/);
});

test('a pasted token is exchanged for Page tokens, never stored, and only owners may do it', async () => {
  const id = Number(run(`INSERT INTO accounts(ws,network,name,adapter,config_public,secret,created_at) VALUES(1,'facebook','Paste','facebook_page',?,?,?)`, JSON.stringify({ app_id: 'APP' }), seal(JSON.stringify({ app_secret: 'SEC' })), Date.now()).lastInsertRowid);
  run(`INSERT OR IGNORE INTO members(id,name,role,created_at) VALUES(2,'E','editor',?)`, Date.now());
  const send = (token, member = 1) => fetch(`http://127.0.0.1:${app.address().port}/api/accounts/${id}/meta/token`, { method: 'POST', headers: { 'x-postacross': '1', 'x-ws': '1', 'x-member': String(member), 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
  const pasted = 'EAAexplorerTOKEN1234567890abcdef';
  assert.equal((await send(pasted, 2)).status, 403);
  assert.equal((await send('two words')).status, 400);
  const r = await send(pasted);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).pick, false);
  assert.ok(calls.some((c) => c.u.includes(`fb_exchange_token=${pasted}`)));
  const me = calls.filter((c) => c.u.startsWith('/me/accounts')).pop();
  assert.doesNotMatch(me.u, /instagram_business_account/, 'a Facebook account asks for no Instagram fields');
  const sec = JSON.parse(open(get('SELECT secret FROM accounts WHERE id=?', id).secret));
  assert.equal(sec.page_token, 'PTOKEN1');
  assert.doesNotMatch(JSON.stringify(sec), new RegExp(pasted));
});

test('stories: one picture or video, no caption or first comment', async () => {
  const story = { format: 'story' };
  // Earlier tests move these accounts between Pages, so pin them to the stand-in's Page.
  for (const id of [fb, ig]) run('UPDATE accounts SET secret=? WHERE id=?', seal(JSON.stringify({ page_token: 'PTOKEN1', page_id: 'P1', ig_id: 'IG1' })), id);
  for (const f of ['s.jpg', 's.mp4']) writeFileSync(join(dir, 'media', f), 'bytes');
  const pic = media('s.jpg', 'image/jpeg'), vid = media('s.mp4', 'video/mp4');
  const save = (ids, account) => P.savePost(1, owner(), { body: 'hidden words', first_comment: 'nope', media: ids, targets: [{ account_id: account, settings: story }], mode: 'now' })[0];
  assert.throws(() => save([pic, vid], fb), /exactly one/);
  assert.throws(() => save([], ig), /exactly one/);
  const publish = async (ids, account) => { calls.length = 0; const p = save(ids, account); await P.publishPost(p.id); const t = P.getPost(p.id); assert.equal(t.status, 'published', t.targets[0].error); return t.targets[0]; };

  assert.equal((await publish([pic], fb)).external_id, 'STORY1');
  assert.ok(!calls.some((c) => c.u.includes('comments') || c.b.includes('hidden words')));

  assert.equal((await publish([vid], fb)).external_id, 'STORY2');
  const up = calls.find((c) => c.u === '/upload/VID7');
  assert.equal(up.h.authorization, 'OAuth PTOKEN1');
  assert.equal(+up.h.file_size, up.b.length);

  videoPolls = 5;
  await publish([pic], ig);
  const made = body(calls.find((c) => c.u.startsWith('/IG1/media')));
  assert.equal(made.media_type, 'STORIES');
  assert.equal(made.caption, undefined);
  assert.ok(!calls.some((c) => c.u.includes('comments')));
});

