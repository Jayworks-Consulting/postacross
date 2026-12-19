// RSS to drafts: only new articles, only drafts, capped, and never the same article twice.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';

const dir = mkdtempSync(join(tmpdir(), 'pf-feed-'));
process.env.POSTACROSS_DATA = dir;
process.env.POSTACROSS_ALLOW_PRIVATE = '1';

const { db, get, all, run } = await import('../lib/db.js');
const L = await import('../lib/listen.js');

let srv, url, items = [];
const rss = () => `<rss><channel>${items.map((i) => `<item><title>${i.t}</title><link>https://example.com/${i.t.replace(/\W/g, '')}</link><guid>${i.t}</guid><pubDate>${new Date(i.at).toUTCString()}</pubDate><description>About ${i.t}</description></item>`).join('')}</channel></rss>`;
before(async () => {
  srv = http.createServer((q, r) => { r.setHeader('content-type', 'application/rss+xml'); r.end(rss()); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${srv.address().port}/feed`;
  run(`INSERT INTO workspaces(id,name,tz,created_at) VALUES(1,'A','UTC',?)`, Date.now());
  run(`INSERT INTO accounts(id,ws,network,name,adapter,created_at) VALUES(5,1,'instagram','Practice','sandbox',?)`, Date.now());
});
after(() => { srv.close(); db.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* locked */ } });

const drafts = () => all(`SELECT * FROM posts WHERE ws=1`);

test('drafts are made only for articles that arrive after the switch, and only as drafts', async () => {
  const now = Date.now();
  items = [{ t: 'Old one', at: now - 86400000 }];
  const id = Number(run(`INSERT INTO feeds(ws,name,url,active,auto_draft,draft_accounts,draft_template,created_at) VALUES(1,'News',?,1,1,'[5]','Read: {title}',?)`, url, now).lastInsertRowid);
  assert.equal((await L.refreshFeed(1, id)).drafted, 0); // first run only sets the starting point
  assert.equal(drafts().length, 0);
  items = [{ t: 'Fresh story', at: Date.now() }, { t: 'Old one', at: now - 86400000 }];
  const r = await L.refreshFeed(1, id);
  assert.equal(r.added, 1);
  assert.equal(r.drafted, 1);
  const [p] = drafts();
  assert.equal(p.status, 'draft');
  assert.equal(p.body, 'Read: Fresh story');
  assert.equal(p.link, 'https://example.com/Freshstory');
  assert.equal(get('SELECT COUNT(*) n FROM post_targets WHERE post_id=? AND account_id=5', p.id).n, 1);
  assert.equal((await L.refreshFeed(1, id)).drafted, 0); // not again
  assert.equal(drafts().length, 1);
});

test('at most five drafts per check, and an old article that just appeared is skipped', async () => {
  const id = get('SELECT id FROM feeds').id;
  const t = Date.now();
  items = [...Array.from({ length: 8 }, (_, k) => ({ t: 'Batch ' + k, at: t + k })), { t: 'Ancient', at: t - 30 * 86400000 }];
  const r = await L.refreshFeed(1, id);
  assert.equal(r.drafted, 5);
  assert.ok(!drafts().some((p) => /Ancient/.test(p.body)));
});

test('with auto-draft off nothing is drafted, and one article gets one manual draft', async () => {
  run('UPDATE feeds SET auto_draft=0');
  const before = drafts().length;
  items = [{ t: 'Manual one', at: Date.now() }];
  const id = get('SELECT id FROM feeds').id;
  assert.equal((await L.refreshFeed(1, id)).drafted, 0);
  assert.equal(drafts().length, before);
  const it = get(`SELECT id FROM feed_items WHERE title='Manual one'`);
  const feed = get('SELECT * FROM feeds');
  const p = L.draftFromItem(1, feed, it.id);
  assert.equal(p.status, 'draft');
  assert.throws(() => L.draftFromItem(1, feed, it.id), /already has a draft/);
});
