import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pf-comp-'));
process.env.POSTACROSS_DATA = dir;
process.env.POSTACROSS_ALLOW_PRIVATE = '1';

const { db, get, all, run } = await import('../lib/db.js');
const { seal } = await import('../lib/secrets.js');
const CP = await import('../lib/competitors.js');
const C = await import('../lib/crud.js');

let mock;
const asked = [];
const when = new Date(Date.now() - 3600000).toISOString();

before(async () => {
  mock = http.createServer((req, res) => {
    asked.push(req.url);
    const path = req.url.split('?')[0];
    const j = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (path.endsWith('getProfile')) return j({ displayName: 'Bean', followersCount: 900 });
    if (path.endsWith('getAuthorFeed')) return j({ feed: [
      { post: { uri: 'at://x/post/1', record: { text: 'Hello #coffee', createdAt: when }, likeCount: 10, replyCount: 2, repostCount: 1 } },
      { reason: { by: 'someone' }, post: { uri: 'at://y/post/2', record: { text: 'Not theirs', createdAt: when }, likeCount: 999 } }] });
    if (path === '/api/v1/accounts/lookup') return j({ id: '7', followers_count: 50, display_name: 'M' });
    if (path === '/api/v1/accounts/7/statuses') return j([{ id: 's1', created_at: when, url: 'https://m.social/@a/1', content: '<p>Toot &amp; more</p>', favourites_count: 3, replies_count: 0, reblogs_count: 1, media_attachments: [] }]);
    if (path === '/IG1') return j({ business_discovery: { followers_count: 1200, media: { data: [{ id: 'm1', caption: 'Reel', like_count: 40, comments_count: 5, media_type: 'VIDEO', media_product_type: 'REELS', timestamp: when, permalink: 'https://www.instagram.com/p/a/' }] } } });
    j({ error: 'no' }, 404);
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${mock.address().port}`;
  process.env.POSTACROSS_BSKY_API = base; process.env.POSTACROSS_MASTODON_API = base; process.env.POSTACROSS_META_GRAPH = base;
  for (const id of [1, 2]) run("INSERT INTO workspaces(id,name,tz,created_at) VALUES(?,'T','UTC',?)", id, Date.now());
});
after(() => { mock.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });

test('a pasted address says which network and account it is', () => {
  assert.deepEqual(CP.parseLink('https://www.instagram.com/bean.there/?hl=en'), { network: 'instagram', handle: 'bean.there', name: 'bean.there' });
  assert.equal(CP.parseLink('bsky.app/profile/bean.bsky.social').handle, 'bean.bsky.social');
  assert.equal(CP.parseLink('https://mastodon.social/@bean').handle, 'bean@mastodon.social');
  assert.equal(CP.parseLink('https://linkedin.com/company/bean-co').network, 'linkedin');
  assert.throws(() => CP.parseLink('https://example.com/page/two'));
  assert.throws(() => CP.parseLink('https://instagram.com/a)%7Bid%7D'));
});

test('Bluesky and Mastodon posts are read, without posts passed on from others', async () => {
  const b = await CP.addByLink(1, 'https://bsky.app/profile/bean.bsky.social');
  assert.equal(b.found, 1);
  const m = await CP.addByLink(1, 'https://m.social/@a');
  assert.equal(m.found, 1);
  assert.equal(get('SELECT text FROM competitor_posts WHERE competitor_id=?', m.competitor.id).text, 'Toot & more');
  assert.equal(get('SELECT followers FROM competitor_stats WHERE competitor_id=?', b.competitor.id).followers, 900);
  await assert.rejects(CP.refresh(1, b.competitor.id), /few minutes/);
  await assert.rejects(CP.refresh(2, b.competitor.id), /Unknown/); // another workspace cannot reach it
});

test('Instagram needs your own connected account', async () => {
  const r = await CP.addByLink(1, 'https://instagram.com/bean');
  assert.match(r.error, /Connect your own Instagram/);
  run("INSERT INTO accounts(ws,network,name,adapter,secret,created_at) VALUES(1,'instagram','me','instagram',?,?)", seal(JSON.stringify({ page_token: 'PT', ig_id: 'IG1' })), Date.now());
  assert.equal((await CP.refresh(1, r.competitor.id)).found, 1);
  assert.equal(get('SELECT format FROM competitor_posts WHERE competitor_id=?', r.competitor.id).format, 'video');
});

test('networks without an official way are never fetched; posts are typed in, and bad rows reported', async () => {
  const before = asked.length;
  const r = await CP.addByLink(1, 'https://www.youtube.com/@bean');
  assert.equal(r.automatic, false);
  assert.equal(asked.length, before);
  const out = CP.addPosts(1, r.competitor.id, { csv: 'day,url,text,format,likes,comments,shares\n2026-01-05,,One,video,10,1,0\nyesterday,,Two,image,1,1,1\n2026-01-06,javascript:alert(1),Three,image,1,1,1' }, 'UTC');
  assert.equal(out.updated, 1);
  assert.equal(out.errors.length, 2);
});

test('the month report compares each post with what its own account usually gets', () => {
  const id = Number(run("INSERT INTO competitors(ws,name,network,handle,created_at) VALUES(2,'S','linkedin','s',?)", Date.now()).lastInsertRowid);
  const rows = [1, 2, 3, 4, 5, 6].map((d) => `2026-02-0${d},,Post ${d} #tip,${d > 3 ? 'video' : 'image'},${d > 3 ? 300 : 100},0,0`);
  CP.addPosts(2, id, { csv: `day,url,text,format,likes,comments,shares\n${rows.join('\n')}` }, 'UTC');
  const r = CP.report(2, { month: '2026-02', tz: 'UTC' });
  assert.equal(r.posts, 6);
  assert.equal(r.formats[0].key, 'video');
  assert.equal(r.formats[0].lift, 1.5);
  assert.match(r.directions[0].text, /videos/);
  assert.equal(CP.report(2, { month: '2026-03', tz: 'UTC' }).posts, 0);
  assert.doesNotMatch(CP.topicFor(r, 'Brand'), /Post \d/);
});

test('removing or repointing a competitor removes its posts', () => {
  const id = get('SELECT id FROM competitors WHERE ws=2').id;
  run("INSERT INTO competitor_posts(ws,competitor_id,ext_id,published_at,source) VALUES(2,?,'read',1,'api')", id);
  C.update('competitors', 2, id, { handle: '@S' }); // the same account written differently
  assert.equal(all("SELECT * FROM competitor_posts WHERE competitor_id=? AND source='api'", id).length, 1);
  C.update('competitors', 2, id, { handle: 'other' });
  assert.equal(all("SELECT * FROM competitor_posts WHERE competitor_id=? AND source='api'", id).length, 0);
  assert.equal(all('SELECT * FROM competitor_posts WHERE competitor_id=?', id).length, 6); // typed ones stay
  CP.addPosts(2, id, { day: '2026-02-01', text: 'x' }, 'UTC');
  C.remove('competitors', 2, id);
  assert.equal(all('SELECT * FROM competitor_posts WHERE competitor_id=?', id).length, 0);
});

test('post links are not mistaken for profiles, and bad or repeated rows are not saved quietly', () => {
  for (const u of ['https://instagram.com/p/abc', 'https://instagram.com/reel/abc', 'https://youtube.com/watch?v=1', 'https://x.com/i/status/1']) assert.throws(() => CP.parseLink(u), u);
  assert.equal(CP.parseLink('https://youtube.com/channel/UCabc').handle, 'UCabc');
  assert.equal(CP.parseLink('https://facebook.com/profile.php?id=123').handle, '123');
  const id = get("SELECT id FROM competitors WHERE ws=1 AND network='instagram'").id;
  const out = CP.addPosts(1, id, { csv: 'day,url,text\n2026-02-31,,x\n2026-02-01,https://www.instagram.com/p/a/?igsh=1,again' }, 'UTC');
  assert.equal(out.updated, 0);
  assert.match(out.errors[0].error, /real day/);
  assert.match(out.errors[1].error, /already read/);
  assert.throws(() => CP.addPosts(1, id, { csv: 'day,text\n' + '2026-02-01,x\n'.repeat(501) }, 'UTC'), /500 rows/);
});
