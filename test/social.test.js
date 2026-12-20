// Threads, Pinterest, YouTube, Google Business and TikTok against a stand-in server. None is tried against the real service.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pf-social-'));
process.env.POSTACROSS_DATA = dir;
process.env.POSTACROSS_ALLOW_PRIVATE = '1';

const seen = [];
let renewals = 0, base = '';
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString();
    const u = new URL(req.url, 'http://x'), p = u.pathname;
    seen.push({ method: req.method, path: p, query: Object.fromEntries(u.searchParams), headers: req.headers, body });
    const send = (data, headers = {}) => { res.writeHead(200, { 'content-type': 'application/json', ...headers }); res.end(typeof data === 'string' ? data : JSON.stringify(data)); };
    if (p === '/oauth/access_token') return send('{"access_token":"short","user_id":17841400000000000001}');
    if (p === '/access_token') return send({ access_token: 'long', expires_in: 5184000 });
    if (p === '/v1.0/17841400000000000001') return send({ username: 'bakery' });
    if (p.endsWith('/threads')) return send({ id: 'c1' });
    if (p === '/v1.0/c1') return send({ status: 'FINISHED' });
    if (p.endsWith('/threads_publish')) return send({ id: '999' });
    if (p === '/v1.0/999') return send({ permalink: 'https://threads.com/p/abc' });
    if (p === '/v5/pins') return send({ id: '555' });
    if (p === '/v5/media') return send({ media_id: '77', upload_url: `${base}/pin-upload`, upload_parameters: { key: 'k1', policy: 'p' } });
    if (p === '/pin-upload') { res.writeHead(204); return res.end(); }
    if (p === '/v5/media/77') return send({ status: 'succeeded' });
    if (p === '/token') { renewals++; return send({ access_token: 'new-access', expires_in: 3600 }); }
    if (p === '/upload/youtube/v3/videos') return send({}, { location: `${base}/session/1` });
    if (p === '/session/1') return send({ id: 'vid123' });
    if (p.endsWith('/localPosts')) return send({ name: 'accounts/1/locations/2/localPosts/3', searchUrl: 'https://g.co/x' });
    if (p === '/v2/post/publish/inbox/video/init/') return send({ data: { publish_id: 'p1', upload_url: `${base}/tt-upload` }, error: { code: 'ok' } });
    if (p === '/tt-upload') return send('');
    res.writeHead(404); res.end('{}');
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
base = `http://127.0.0.1:${server.address().port}`;
process.env.POSTACROSS_SOCIAL_BASE = base;
// Windows keeps the database file locked until the process ends, so removal is best effort.
after(() => { server.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* locked */ } });

const SOC = await import('../lib/social.js');
const { ADAPTERS } = await import('../lib/adapters.js');
const { get, run } = await import('../lib/db.js');
const { seal, open } = await import('../lib/secrets.js');

const pic = join(dir, 'a.jpg'), clip = join(dir, 'v.mp4');
writeFileSync(pic, 'picture'); writeFileSync(clip, 'video-bytes');
const image = { path: pic, mime: 'image/jpeg', filename: 'a.jpg', alt: 'Bread', url: `${base}/media/1/a.jpg` };
const video = { path: clip, mime: 'video/mp4', filename: 'v.mp4', alt: '', url: `${base}/media/2/v.mp4` };
const account = { id: 1 };
const cfg = (extra) => ({ client_id: 'id', client_secret: 'sec', access_token: 'tok', ...extra });
const last = (path) => seen.findLast((r) => r.path === path);

test('sign-in links carry a single-use state and the right client parameter', () => {
  const url = new URL(SOC.startAuth({ provider: 'tiktok', accountId: 1, ws: 1, clientId: 'abc', redirect: 'https://x.example/oauth/tiktok/callback' }));
  assert.equal(url.searchParams.get('client_key'), 'abc');
  assert.equal(url.searchParams.get('scope'), 'user.info.basic,video.upload');
  const state = url.searchParams.get('state');
  assert.equal(SOC.takeState(state).provider, 'tiktok');
  assert.equal(SOC.takeState(state), null);
  const g = new URL(SOC.startAuth({ provider: 'youtube', accountId: 1, ws: 1, clientId: 'abc', redirect: 'http://localhost:3611/oauth/youtube/callback' }));
  assert.equal(g.searchParams.get('access_type'), 'offline');
  assert.throws(() => SOC.startAuth({ provider: 'pinterest', accountId: 1, ws: 1, clientId: '', redirect: 'x' }), /Save the ID/);
});

test('Threads sign-in keeps the long user id exact', async () => {
  const r = await SOC.exchangeCode('threads', cfg(), 'code', 'https://x.example/cb');
  assert.equal(r.user_id, '17841400000000000001');
  assert.equal(r.access_token, 'long');
  assert.equal(r.member_name, '@bakery');
});

test('Threads posts text through a container', async () => {
  const r = await ADAPTERS.threads.publish({ account, cfg: cfg({ user_id: '17841400000000000001' }), text: 'Hello', media: [] });
  assert.deepEqual(r, { id: '999', url: 'https://threads.com/p/abc' });
  assert.match(last('/v1.0/17841400000000000001/threads').body, /media_type=TEXT/);
});

test('Pinterest needs a board and a picture, and sends the picture itself', async () => {
  await assert.rejects(ADAPTERS.pinterest.publish({ account, cfg: cfg(), text: 'x', media: [image] }), /Choose a board/);
  await assert.rejects(ADAPTERS.pinterest.publish({ account, cfg: cfg({ choice: 'b1' }), text: 'x', media: [] }), /needs a picture/);
  const r = await ADAPTERS.pinterest.publish({ account, cfg: cfg({ choice: 'b1' }), text: 'Sourdough\nFresh today https://shop.example/s', media: [image] });
  assert.equal(r.url, 'https://www.pinterest.com/pin/555/');
  const sent = JSON.parse(last('/v5/pins').body);
  assert.equal(sent.title, 'Sourdough');
  assert.equal(sent.link, 'https://shop.example/s');
  assert.equal(sent.media_source.data, Buffer.from('picture').toString('base64'));
});

test('YouTube will not upload until the made-for-kids question is answered', async () => {
  await assert.rejects(ADAPTERS.youtube.publish({ account, cfg: cfg(), text: 'My video', media: [video] }), /made for kids/);
  const r = await ADAPTERS.youtube.publish({ account, cfg: cfg({ made_for_kids: 'no' }), text: 'My <video>', media: [video] });
  assert.equal(r.url, 'https://youtu.be/vid123');
  const meta = JSON.parse(last('/upload/youtube/v3/videos').body);
  assert.equal(meta.snippet.title, 'My video');
  assert.equal(meta.status.selfDeclaredMadeForKids, false);
  assert.equal(last('/session/1').body, 'video-bytes');
});

test('an expired Google token is renewed once and saved', async () => {
  run('INSERT INTO accounts(ws,network,name,adapter,secret,config_public) VALUES(1,?,?,?,?,?)', 'youtube', 'Channel', 'youtube', seal(JSON.stringify({ access_token: 'old', refresh_token: 'r1', expires_at: 1 })), JSON.stringify({ client_id: 'id' }));
  const row = get('SELECT * FROM accounts ORDER BY id DESC LIMIT 1');
  const both = await Promise.all([SOC.fresh('youtube', row, { access_token: 'old', refresh_token: 'r1', expires_at: 1 }), SOC.fresh('youtube', row, { access_token: 'old', refresh_token: 'r1', expires_at: 1 })]);
  assert.equal(renewals, 1);
  assert.equal(both[0].access_token, 'new-access');
  const saved = JSON.parse(open(get('SELECT secret FROM accounts WHERE id=?', row.id).secret));
  assert.equal(saved.refresh_token, 'r1');
  assert.equal(saved.access_token, 'new-access');
});

test('Google Business posts to the chosen location', async () => {
  const r = await ADAPTERS.google_business.publish({ account, cfg: cfg({ choice: 'accounts/1/locations/2' }), text: 'Open late', media: [image] });
  assert.equal(r.url, 'https://g.co/x');
  const sent = JSON.parse(last('/v4/accounts/1/locations/2/localPosts').body);
  assert.equal(sent.summary, 'Open late');
  assert.equal(sent.media[0].mediaFormat, 'PHOTO');
});

test('TikTok uploads a draft and is never reported as posted', async () => {
  await assert.rejects(ADAPTERS.tiktok.publish({ account, cfg: cfg(), text: 'Clip', media: [video] }), (e) => e.manual === true && /TikTok inbox/.test(e.note));
  assert.equal(last('/tt-upload').headers['content-range'], 'bytes 0-10/11');
  await assert.rejects(ADAPTERS.tiktok.publish({ account, cfg: cfg(), text: 'Clip', media: [image] }), /needs a video/);
});

test('per-post settings override the account, and unknown or invalid ones are dropped', async () => {
  const { cleanSettings, missing } = await import('../lib/settings.js');
  assert.deepEqual(cleanSettings('youtube', { privacy: 'private', made_for_kids: 'maybe', tags: 'a, b<x>', evil: 'y' }), { privacy: 'private', tags: 'a, bx' });
  assert.deepEqual(cleanSettings('pinterest', { board: 'b9', link: 'javascript:alert(1)' }, { choices: [{ id: 'b1', name: 'One' }] }), {});
  assert.deepEqual(cleanSettings('pinterest', { board: 'b1', link: 'https://shop.example/x' }, { choices: [{ id: 'b1', name: 'One' }] }), { board: 'b1', link: 'https://shop.example/x' });
  assert.match(missing('youtube', {}, {}), /made for kids/);
  assert.equal(missing('youtube', { made_for_kids: 'no' }, {}), '');
  assert.match(missing('pinterest', {}, {}), /board/);
  assert.match(missing('google_business', {}, { cta: 'BOOK' }), /needs a link/);

  await ADAPTERS.pinterest.publish({ account, cfg: cfg({ choice: 'acct-board' }), text: 'Plain first line\nrest', media: [image], settings: { board: 'other-board', title: 'Custom title', link: 'https://shop.example/p' } });
  const pin = JSON.parse(last('/v5/pins').body);
  assert.deepEqual([pin.board_id, pin.title, pin.link], ['other-board', 'Custom title', 'https://shop.example/p']);

  await ADAPTERS.youtube.publish({ account, cfg: cfg({ made_for_kids: 'no', privacy: 'public' }), text: 'Hello', media: [video], settings: { privacy: 'unlisted', made_for_kids: 'yes', title: 'Own title', tags: 'one, two' } });
  const meta = JSON.parse(last('/upload/youtube/v3/videos').body);
  assert.deepEqual([meta.snippet.title, meta.snippet.tags, meta.status.privacyStatus, meta.status.selfDeclaredMadeForKids], ['Own title', ['one', 'two'], 'unlisted', true]);

  await ADAPTERS.google_business.publish({ account, cfg: cfg({ choice: 'accounts/1/locations/2' }), text: 'Open', media: [], settings: { cta: 'BOOK', cta_url: 'https://book.example' } });
  assert.deepEqual(JSON.parse(last('/v4/accounts/1/locations/2/localPosts').body).callToAction, { actionType: 'BOOK', url: 'https://book.example' });

  await ADAPTERS.threads.publish({ account, cfg: cfg({ user_id: '17841400000000000001' }), text: 'Hi', media: [], settings: { reply_control: 'mentioned_only', topic_tag: 'bread' } });
  assert.match(last('/v1.0/17841400000000000001/threads').body, /reply_control=mentioned_only.*topic_tag=bread|topic_tag=bread.*reply_control=mentioned_only/);
});

test('a video pin is registered, uploaded without our token, then pinned with a cover', async () => {
  const r = await ADAPTERS.pinterest.publish({ account, cfg: cfg({ choice: 'b1' }), text: 'Bake', media: [video] });
  assert.equal(r.id, '555');
  const up = last('/pin-upload');
  assert.match(up.body, /name="key"[\s\S]*k1[\s\S]*name="file"[\s\S]*video-bytes/);
  assert.ok(!up.headers.authorization, 'the storage service never sees the token');
  assert.deepEqual(JSON.parse(last('/v5/pins').body).media_source, { source_type: 'video_id', media_id: '77', cover_image_key_frame_time: 1 });
  await ADAPTERS.pinterest.publish({ account, cfg: cfg({ choice: 'b1' }), text: 'Bake', media: [video, image] });
  assert.equal(JSON.parse(last('/v5/pins').body).media_source.cover_image_content_type, 'image/jpeg');
});

test('TikTok takes a video over 64 MB in pieces, the last one carrying the remainder', async () => {
  const big = join(dir, 'big.mp4'), size = 65 * 1024 * 1024;
  writeFileSync(big, Buffer.alloc(size));
  await assert.rejects(ADAPTERS.tiktok.publish({ account, cfg: cfg(), text: 'Clip', media: [{ ...video, path: big }] }), (e) => e.manual === true);
  const setup = JSON.parse(last('/v2/post/publish/inbox/video/init/').body).source_info;
  assert.deepEqual([setup.chunk_size, setup.total_chunk_count], [10485760, 6]);
  assert.equal(last('/tt-upload').headers['content-range'], `bytes ${5 * 10485760}-${size - 1}/${size}`);
});

