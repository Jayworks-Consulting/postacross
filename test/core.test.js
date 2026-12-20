import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pf-test-'));
process.env.POSTACROSS_DATA = dir;
process.env.POSTACROSS_ALLOW_PRIVATE = '1';

const { db, get, all, run } = await import('../lib/db.js');
const U = await import('../lib/util.js');
const T = await import('../lib/text.js');
const P = await import('../lib/posts.js');
const I = await import('../lib/inbox.js');
const { seal } = await import('../lib/secrets.js');
const { safeFetch } = await import('../lib/fetcher.js');
const { parseFeed } = await import('../lib/listen.js');
const { allowed } = await import('../lib/api.js');
const A = await import('../lib/analytics.js');

let ws, owner, editor;
before(() => {
  run(`INSERT INTO workspaces(id,name,tz,created_at) VALUES(1,'T','America/New_York',?)`, Date.now());
  ws = 1;
  run(`INSERT INTO members(id,name,role,created_at) VALUES(1,'O','owner',?),(2,'E','editor',?),(3,'A','approver',?)`, Date.now(), Date.now(), Date.now());
  owner = get('SELECT * FROM members WHERE id=1'); editor = get('SELECT * FROM members WHERE id=2');
});
after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const addAcc = (network, adapter = 'sandbox', cfgPublic = {}, secretObj = null) =>
  Number(run('INSERT INTO accounts(ws,network,name,handle,adapter,config_public,secret,created_at) VALUES(?,?,?,?,?,?,?,?)', ws, network, network + Math.random(), 'h', adapter, JSON.stringify(cfgPublic), secretObj ? seal(JSON.stringify(secretObj)) : '', Date.now()).lastInsertRowid);

test('time zones follow DST', () => {
  // 2026-03-08 is the US spring-forward day. 09:00 New York is 13:00 UTC (EDT), the day before it is 14:00 UTC (EST).
  assert.equal(new Date(U.zonedToEpoch(2026, 3, 8, 9, 0, 'America/New_York')).toISOString(), '2026-03-08T13:00:00.000Z');
  assert.equal(new Date(U.zonedToEpoch(2026, 3, 7, 9, 0, 'America/New_York')).toISOString(), '2026-03-07T14:00:00.000Z');
  assert.equal(U.zonedParts(Date.UTC(2026, 0, 5, 14, 30), 'America/New_York').h, 9);
});

test('CSV parsing handles quotes and the export guards formulas', () => {
  const rows = U.csvObjects('text,accounts\n"Hello, ""world""",instagram\nplain,x');
  assert.equal(rows[0].text, 'Hello, "world"');
  assert.equal(rows.length, 2);
  assert.match(U.toCsv([{ a: '=SUM(1)' }, { a: 'ok' }, { a: '-5' }], ['a']), /'=SUM\(1\)/);
  assert.ok(!U.toCsv([{ a: '-5' }], ['a']).includes("'-5"));
});

test('lengths, checks, threads and sentiment', () => {
  assert.equal(T.lengthFor('x', 'hi https://example.com/very/long/path/that/is/long'), 3 + 23);
  assert.ok(T.checkPost({ network: 'x', text: 'a'.repeat(300) }).some((c) => c.level === 'error'));
  assert.ok(T.checkPost({ network: 'instagram', text: 'hello', mediaCount: 0 }).some((c) => /image or video/.test(c.msg)));
  const parts = T.splitThread('Sentence one is here. '.repeat(40), 280);
  assert.ok(parts.length > 2 && parts.every((p) => T.graphemes(p) <= 280));
  assert.equal(T.sentiment('I love this, amazing'), 'positive');
  assert.equal(T.sentiment('this is not good'), 'negative');
  assert.equal(T.sentiment('the shop opens at nine'), 'neutral');
});

test('queue picks the next free slot and does not double-book', () => {
  const a = addAcc('instagram');
  for (const dow of [1, 3, 5]) run('INSERT INTO slots(ws,account_id,dow,minute,created_at) VALUES(?,?,?,?,?)', ws, a, dow, 9 * 60, Date.now());
  const p1 = P.savePost(ws, owner, { body: 'one', targets: [{ account_id: a }], mode: 'queue' })[0];
  const p2 = P.savePost(ws, owner, { body: 'two', targets: [{ account_id: a }], mode: 'queue' })[0];
  assert.ok(p2.scheduled_at > p1.scheduled_at);
  const parts = U.zonedParts(p1.scheduled_at, 'America/New_York');
  assert.deepEqual([parts.h, parts.mi], [9, 0]);
  assert.ok([1, 3, 5].includes(parts.dow));
  assert.throws(() => P.savePost(ws, owner, { body: 'x', targets: [{ account_id: addAcc('x') }], mode: 'queue' }), /no posting times/);
});

test('over-limit posts are refused; approval workflow gates editors', () => {
  const a = addAcc('x');
  assert.throws(() => P.savePost(ws, owner, { body: 'a'.repeat(300), targets: [{ account_id: a }], mode: 'schedule', scheduled_at: Date.now() + 3600000 }), /limit/);
  run('UPDATE workspaces SET require_approval=1 WHERE id=1');
  const p = P.savePost(ws, editor, { body: 'needs review', targets: [{ account_id: a }], mode: 'schedule', scheduled_at: Date.now() + 3600000 })[0];
  assert.equal(p.status, 'pending_approval');
  assert.throws(() => P.review(ws, editor, p.id, 'approve'), /owner or approver/);
  assert.throws(() => P.review(ws, owner, p.id, 'reject', ''), /what needs to change/);
  assert.equal(P.review(ws, owner, p.id, 'approve').status, 'scheduled');
  run('UPDATE workspaces SET require_approval=0 WHERE id=1');
});

test('sandbox publish marks posts published; evergreen recycling schedules the next copy', async () => {
  const a = addAcc('facebook');
  const p = P.savePost(ws, owner, { body: 'evergreen', recycle_days: 30, targets: [{ account_id: a }], mode: 'now' })[0];
  await P.publishPost(p.id);
  const done = P.getPost(p.id);
  assert.equal(done.status, 'published');
  assert.equal(done.targets[0].status, 'published');
  const copy = get('SELECT * FROM posts WHERE parent_id=?', p.id);
  assert.equal(copy.status, 'scheduled');
  assert.ok(copy.scheduled_at > Date.now() + 29 * U.DAY);
  assert.equal(get('SELECT recycle_days FROM posts WHERE id=?', p.id).recycle_days, 0);
});

test('webhook adapter posts signed JSON, adds UTM and short links', async () => {
  const seen = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { seen.push({ h: req.headers, b: JSON.parse(b) }); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ id: 'ext1', url: 'https://x.test/1' })); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/hook`;
  const a = addAcc('linkedin', 'webhook', {}, { url, signing_secret: 's3cret' });
  const camp = Number(run(`INSERT INTO campaigns(ws,name,created_at) VALUES(?,?,?)`, ws, 'Spring Sale', Date.now()).lastInsertRowid);
  const p = P.savePost(ws, owner, { body: 'Read this https://example.com/page?a=1.', campaign_id: camp, targets: [{ account_id: a }], mode: 'now' })[0];
  await P.publishPost(p.id);
  assert.equal(seen.length, 1);
  assert.match(seen[0].b.text, /utm_source=linkedin/);
  assert.match(seen[0].b.text, /utm_campaign=spring-sale/);
  assert.match(seen[0].b.text, /utm_content=post-\d+/);
  assert.match(seen[0].b.text, /\.$/, 'trailing full stop stays outside the link');
  assert.match(seen[0].h['x-postacross-signature'], /^sha256=[0-9a-f]{64}$/);
  assert.equal(P.getPost(p.id).targets[0].external_url, 'https://x.test/1');

  run('UPDATE workspaces SET link_mode=? WHERE id=1', 'short');
  const p2 = P.savePost(ws, owner, { body: 'Short https://example.com/x', targets: [{ account_id: a }], mode: 'now' })[0];
  await P.publishPost(p2.id);
  const short = seen[1].b.text.match(/\/s\/([A-Za-z0-9]+)/);
  assert.ok(short, 'text carries a short link');
  assert.match(get('SELECT url FROM links WHERE code=?', short[1]).url, /utm_source=linkedin/);
  run('UPDATE workspaces SET link_mode=? WHERE id=1', 'utm');
  srv.close();
});

test('failed publish retries once, then fails with the reason', async () => {
  const a = addAcc('mastodon', 'webhook', {}, { url: 'http://127.0.0.1:1/nothing' });
  const p = P.savePost(ws, owner, { body: 'will fail', targets: [{ account_id: a }], mode: 'now' })[0];
  await P.publishPost(p.id);
  assert.equal(P.getPost(p.id).status, 'scheduled', 'first failure queues a retry');
  run('UPDATE posts SET scheduled_at=? WHERE id=?', Date.now() - 1, p.id);
  await P.publishPost(p.id);
  const f = P.getPost(p.id);
  assert.equal(f.status, 'failed');
  assert.ok(f.targets[0].error.length > 3);
});

test('manual accounts wait for a human and can be marked posted', async () => {
  const a = addAcc('tiktok', 'manual');
  const p = P.savePost(ws, owner, { body: 'do by hand', targets: [{ account_id: a }], mode: 'now' })[0];
  await P.publishPost(p.id);
  const m = P.getPost(p.id);
  assert.equal(m.status, 'manual_due');
  P.markManualPosted(ws, m.targets[0].id, 'https://tiktok.test/1');
  assert.equal(P.getPost(p.id).status, 'published');
});

test('bulk import creates posts, queues rows without a date, and reports bad rows', () => {
  const a = addAcc('threads'); run('INSERT INTO slots(ws,account_id,dow,minute,created_at) VALUES(?,?,?,?,?)', ws, a, 2, 600, Date.now());
  const name = get('SELECT name FROM accounts WHERE id=?', a).name;
  const r = P.bulkImport(ws, owner, [
    { text: 'one', accounts: name, datetime: '2099-01-05 10:00' },
    { text: 'two', accounts: name },
    { text: 'bad', accounts: 'nobody' },
    { text: 'bad date', accounts: name, datetime: 'tomorrow' },
  ]);
  assert.equal(r.created, 2);
  assert.equal(r.errors.length, 2);
});

test('automation: keyword comment -> reply + DM + ask email -> capture lead', async () => {
  const a = addAcc('instagram');
  run(`INSERT INTO automations(ws,name,trigger,keywords,match_mode,steps,created_at) VALUES(1,'price','comment','["price"]','any',?,?)`,
    JSON.stringify([{ type: 'reply_comment', text: 'Hi {{first_name}}!' }, { type: 'send_dm', text: 'Details here' }, { type: 'ask', field: 'email', text: 'Your email?' }, { type: 'tag', tag: 'hot' }, { type: 'lead' }]), Date.now());
  const r = await I.addInboxItem(ws, { account_id: a, kind: 'comment', author: 'Maya Chen', author_handle: 'maya', body: 'PRICE please!' });
  assert.equal(r.automation.waiting.field, 'email');
  assert.equal(all('SELECT * FROM inbox_replies WHERE item_id=?', r.id).length, 3, 'reply, dm and the question are sent');
  const none = await I.addInboxItem(ws, { account_id: a, kind: 'comment', author: 'Other', author_handle: 'o2', body: 'priceless photo? no wait' });
  assert.ok(!none.automation, '"priceless" is not the word "price"');
  const bad = await I.addInboxItem(ws, { account_id: a, kind: 'dm', author: 'Maya Chen', author_handle: 'maya', body: 'not an email' });
  assert.match(bad.automation.log[0].status, /asked again/);
  const ok = await I.addInboxItem(ws, { account_id: a, kind: 'dm', author: 'Maya Chen', author_handle: 'maya', body: 'sure, maya@example.com' });
  assert.equal(ok.automation.captured.value, 'maya@example.com');
  const c = get(`SELECT * FROM contacts WHERE ws=1 AND handle='maya'`);
  assert.equal(c.email, 'maya@example.com');
  assert.equal(c.lead, 1);
  assert.ok(JSON.parse(c.tags).includes('hot'));
  const again = await I.addInboxItem(ws, { account_id: a, kind: 'comment', author: 'Maya Chen', author_handle: 'maya', body: 'price?' });
  assert.ok(!again.automation, 'once per contact');
});

test('automation tester never sends or saves', async () => {
  const before = get('SELECT COUNT(*) n FROM inbox_replies').n;
  const r = await I.testAutomation(ws, { trigger: 'comment', keywords: ['link'], match_mode: 'any', steps: [{ type: 'send_dm', text: 'Hi {{first_name}}' }] }, { body: 'send me the LINK', author: 'Jo Lee' });
  assert.equal(r.matched, true);
  assert.equal(r.log[0].text, 'Hi Jo');
  assert.equal(get('SELECT COUNT(*) n FROM inbox_replies').n, before);
});

test('inbox ingest de-duplicates by external id', async () => {
  const a = addAcc('x');
  const one = await I.addInboxItem(ws, { account_id: a, body: 'hello', external_id: 'abc', author: 'A' });
  const two = await I.addInboxItem(ws, { account_id: a, body: 'hello', external_id: 'abc', author: 'A' });
  assert.equal(two.duplicate, true);
  assert.equal(one.id, two.id);
});

test('SSRF guard blocks private addresses unless tests allow them', async () => {
  process.env.POSTACROSS_ALLOW_PRIVATE = '0';
  await assert.rejects(safeFetch('http://127.0.0.1:9/'), /Private/);
  await assert.rejects(safeFetch('http://localhost/'), /Private/);
  await assert.rejects(safeFetch('http://169.254.169.254/latest'), /Private/);
  await assert.rejects(safeFetch('ftp://example.com/'), /http/);
  process.env.POSTACROSS_ALLOW_PRIVATE = '1';
});

test('RSS and Atom parsing', () => {
  const rss = `<rss><channel><item><title><![CDATA[Hello &amp; welcome]]></title><link>https://a.test/1</link><pubDate>Mon, 05 Jan 2026 10:00:00 GMT</pubDate><description>&lt;p&gt;Body&lt;/p&gt;</description></item></channel></rss>`;
  const atom = `<feed><entry><title>Atom one</title><link href="https://a.test/2"/><updated>2026-01-05T10:00:00Z</updated><summary>Sum</summary></entry></feed>`;
  assert.equal(parseFeed(rss)[0].title, 'Hello & welcome');
  assert.equal(parseFeed(rss)[0].summary, 'Body');
  assert.equal(parseFeed(atom)[0].link, 'https://a.test/2');
  assert.equal(parseFeed('<item><title>No link</title></item>').length, 0);
});

test('roles: viewers read, approvers only review, editors cannot touch accounts or settings', () => {
  const v = { role: 'viewer' }, ap = { role: 'approver' }, ed = { role: 'editor' };
  assert.equal(allowed(v, 'POST', '/posts/save'), false);
  assert.equal(allowed(v, 'GET', '/posts'), true);
  assert.equal(allowed(ap, 'POST', '/posts/5/review'), true);
  assert.equal(allowed(ap, 'POST', '/posts/save'), false);
  assert.equal(allowed(ed, 'POST', '/posts/save'), true);
  assert.equal(allowed(ed, 'PUT', '/accounts/3'), false);
  assert.equal(allowed(ed, 'PUT', '/accounts/3/slots'), true);
  assert.equal(allowed(ed, 'PUT', '/settings'), false);
});

test('analytics only count posts that have results and label rates as calculated', async () => {
  const a = addAcc('pinterest');
  const p = P.savePost(ws, owner, { body: 'metrics #alpha #beta', targets: [{ account_id: a }], mode: 'now' })[0];
  await P.publishPost(p.id);
  const o1 = A.overview(ws, { from: 0 });
  const before = o1.postsWithMetrics;
  const tid = P.getPost(p.id).targets[0].id;
  run(`INSERT INTO post_metrics(ws,target_id,captured_at,impressions,likes,comments,shares,saves,clicks,source) VALUES(1,?,?,1000,50,10,5,5,3,'manual')`, tid, Date.now());
  const o2 = A.overview(ws, { from: 0 });
  assert.equal(o2.postsWithMetrics, before + 1);
  const row = A.targetRows(ws, { from: 0 }).find((r) => r.target_id === tid);
  assert.equal(row.eng, 70);
  assert.ok(Math.abs(row.rate - 0.07) < 1e-9);
  assert.ok(A.hashtagStats(ws, { from: 0 }).tags.some((t) => t.tag === 'alpha'));
});

test('only owners are told the ingest token', async () => {
  const { routes } = await import('../lib/api.js');
  const r = routes.find((x) => x.method === 'GET' && x.re.test('/settings'));
  for (const role of ['editor', 'approver', 'viewer']) assert.equal(r.fn({ member: { role } }).ingest_token, '');
  run(`INSERT OR REPLACE INTO settings(key,value) VALUES('ingest_token','tok123')`);
  assert.equal(r.fn({ member: { role: 'owner' } }).ingest_token, 'tok123');
});

test('link-in-bio clicks stay with their link when links are reordered', async () => {
  const { bioGo, bioStats } = await import('../lib/pages.js');
  const links = [{ k: 1000, label: 'A', url: 'https://a.example' }, { k: 1001, label: 'B', url: 'https://b.example' }];
  const id = Number(run(`INSERT INTO bio_pages(ws,slug,title,links,created_at) VALUES(1,'order-test','T',?,?)`, JSON.stringify(links), Date.now()).lastInsertRowid);
  assert.equal(bioGo('order-test', 0), 'https://a.example');
  run('UPDATE bio_pages SET links=? WHERE id=?', JSON.stringify([links[1], links[0]]), id);
  assert.equal(bioGo('order-test', 0), 'https://b.example');
  bioGo('order-test', 1);
  assert.deepEqual(bioStats(id).byIndex, { 1000: 2, 1001: 1 });
});

test('posts move in and out of campaigns only within their workspace; clicks count every link', async () => {
  const { routes } = await import('../lib/api.js');
  const find = (m, path) => routes.find((x) => x.method === m && x.re.test(path));
  const set = find('PUT', '/posts/1/campaign'), sum = find('GET', '/campaigns/summary');
  const camp = Number(run(`INSERT INTO campaigns(ws,name,created_at) VALUES(1,'Sum',?)`, Date.now()).lastInsertRowid);
  const other = Number(run(`INSERT INTO campaigns(ws,name,created_at) VALUES(99,'Other',?)`, Date.now()).lastInsertRowid);
  const pid = get('SELECT id FROM posts WHERE ws=1 LIMIT 1').id;
  const call = (campaign_id, ws = 1) => set.fn({ ws, params: { id: String(pid) }, body: { campaign_id } });
  call(camp);
  assert.equal(get('SELECT campaign_id c FROM posts WHERE id=?', pid).c, camp);
  assert.throws(() => call(other), /Unknown campaign/);
  assert.throws(() => call(camp, 99), /Not found/);
  call(null);
  assert.equal(get('SELECT campaign_id c FROM posts WHERE id=?', pid).c, null);
  for (let i = 0; i < 205; i++) {
    const l = Number(run(`INSERT INTO links(ws,code,url,campaign_id,created_at) VALUES(1,?,?,?,?)`, 'sum' + i, 'https://x.example', camp, Date.now()).lastInsertRowid);
    run('INSERT INTO link_clicks(link_id,at) VALUES(?,?)', l, Date.now());
  }
  assert.equal(sum.fn({ ws: 1 })[camp], 205);
});

test('hidden mentions leave the counts, can be filtered by monitor, and only known values are saved', async () => {
  const { listeningSummary } = await import('../lib/listen.js');
  const C = await import('../lib/crud.js');
  const mon = (n) => Number(run(`INSERT INTO monitors(ws,name,query,created_at) VALUES(1,?,?,?)`, n, n, Date.now()).lastInsertRowid);
  const a = mon('ma'), b = mon('mb');
  const add = (m, u, at) => Number(run(`INSERT INTO mentions(ws,monitor_id,title,url,source,snippet,published_at,sentiment) VALUES(1,?,?,?,?,?,?,'neutral')`, m, 't', u, 's', '', at).lastInsertRowid);
  const x = add(a, 'u1', Date.now()); add(a, 'u2', Date.now()); add(b, 'u3', Date.now()); add(a, 'u4', Date.now() - 40 * U.DAY);
  C.update('mentions', 1, x, { status: 'hidden' });
  const s = listeningSummary(1, 30, a);
  assert.equal(s.total, 1);
  assert.equal(s.previous, 1);
  assert.equal(s.mentions.length, 2, 'the hidden one is still listed so it can be restored');
  assert.throws(() => C.update('mentions', 1, x, { status: 'nonsense' }), /Unknown status/);
  assert.throws(() => C.update('mentions', 1, x, { sentiment: 'angry' }), /Unknown tone/);
});

test('competitor numbers: a blank follower count is refused, and a saved date can be deleted only in its workspace', async () => {
  const { routes } = await import('../lib/api.js');
  const find = (m, path) => routes.find((x) => x.method === m && x.re.test(path));
  const add = find('POST', '/competitors/1/stats'), rm = find('DELETE', '/competitors/1/stats/2026-01-01');
  const id = String(run(`INSERT INTO competitors(ws,name,network,created_at) VALUES(1,'R','x',?)`, Date.now()).lastInsertRowid);
  const res = add.fn({ ws: 1, params: { id }, body: { day: '2026-01-01', followers: '' } });
  assert.equal(res.updated, 0);
  assert.equal(add.fn({ ws: 1, params: { id }, body: { day: '2026-01-01', followers: '50' } }).updated, 1);
  assert.throws(() => rm.fn({ ws: 99, params: { id, day: '2026-01-01' } }), /Not found/);
  rm.fn({ ws: 1, params: { id, day: '2026-01-01' } });
  assert.equal(get('SELECT COUNT(*) n FROM competitor_stats WHERE competitor_id=?', +id).n, 0);
});

test('the report shows only the chosen sections and dates in the workspace time zone', async () => {
  const { reportHtml } = await import('../lib/pages.js');
  const ws = Number(run(`INSERT INTO workspaces(name,tz,created_at) VALUES('R','Pacific/Auckland',?)`, Date.now()).lastInsertRowid);
  const from = Date.parse('2026-02-28T11:00:00Z'), to = Date.parse('2026-03-31T11:00:00Z'); // 1 to 31 March in Auckland
  const all = reportHtml(ws, from, to, null);
  assert.match(all, /2026-03-01 to 2026-03-31/);
  assert.match(all, /Best performing posts/);
  const some = reportHtml(ws, from, to, null, ['networks']);
  assert.match(some, /By network/);
  assert.doesNotMatch(some, /Best performing posts|Posts published/);
});

test('bulk rows: a check creates nothing, drafts stay drafts, past dates and mistyped accounts are refused', () => {
  const w = Number(run(`INSERT INTO workspaces(name,tz,created_at) VALUES('B','UTC',?)`, Date.now()).lastInsertRowid);
  run(`INSERT INTO accounts(ws,network,name,adapter,created_at) VALUES(?,'linkedin','Ln','manual',?)`, w, Date.now());
  const count = () => get('SELECT COUNT(*) n FROM posts WHERE ws=?', w).n;
  const rows = [
    { text: 'keep as draft', accounts: 'Ln', datetime: '2099-01-05 10:00', status: 'Draft' },
    { text: 'late', accounts: 'Ln', datetime: '2020-01-05 10:00' },
    { text: 'typo', accounts: 'Ln|Lnn', datetime: '2099-01-05 10:00' },
    { text: 'no such day', accounts: 'Ln', datetime: '2099-02-31 10:00' },
  ];
  const dry = P.bulkImport(w, owner, rows, true);
  assert.equal(dry.errors.length, 3);
  assert.equal(count(), 0);
  assert.equal(P.bulkImport(w, owner, rows).created, 1);
  assert.equal(get('SELECT status s FROM posts WHERE ws=?', w).s, 'draft');
  assert.equal(count(), 1);
});

test('uploads are written as they arrive, videos may be large, and an oversized file leaves nothing behind', async () => {
  const { Readable } = await import('node:stream');
  const { readdirSync } = await import('node:fs');
  const { storeMedia, MAX_BYTES } = await import('../lib/media.js');
  const { DATA, get } = await import('../lib/db.js');
  const send = (size, headers = {}) => Object.assign(Readable.from((function* () { for (let left = size; left > 0; left -= 1 << 20) yield Buffer.alloc(Math.min(left, 1 << 20)); })()), { headers });
  const id = await storeMedia(1, 'clip.mp4', send(MAX_BYTES + 5));
  assert.equal(get('SELECT size FROM media WHERE id=?', id).size, MAX_BYTES + 5);
  const before = readdirSync(join(DATA, 'media')).length;
  await assert.rejects(storeMedia(1, 'photo.jpg', send(MAX_BYTES + 5)), /limited to 30 MB/);
  await assert.rejects(storeMedia(1, 'photo.jpg', send(10, { 'content-length': String(MAX_BYTES + 1) })), /limited/);
  await assert.rejects(storeMedia(1, 'photo.jpg', send(0)), /empty/);
  assert.equal(readdirSync(join(DATA, 'media')).length, before);
});

test('a post moved later while an earlier one is still uploading does not go out early', async () => {
  const { ADAPTERS } = await import('../lib/adapters.js');
  const real = ADAPTERS.sandbox.publish;
  run(`INSERT OR IGNORE INTO workspaces(id,name,tz,created_at) VALUES(91,'Slow','UTC',1)`);
  const acc = Number(run(`INSERT INTO accounts(ws,network,name,adapter,config_public,secret,created_at) VALUES(91,'x','S','sandbox','{}','',1)`).lastInsertRowid);
  const make = (body, at) => Number(run(`INSERT INTO posts(ws,body,status,scheduled_at,created_at,updated_at) VALUES(91,?,'scheduled',?,1,1)`, body, at).lastInsertRowid);
  const first = make('first', 1), second = make('second', 2);
  for (const id of [first, second]) run('INSERT INTO post_targets(post_id,account_id) VALUES(?,?)', id, acc);
  ADAPTERS.sandbox.publish = async (ctx) => { run('UPDATE posts SET scheduled_at=? WHERE id=?', Date.now() + 3600000, second); return real.call(ADAPTERS.sandbox, ctx); };
  try { await P.tick(); } finally { ADAPTERS.sandbox.publish = real; }
  assert.equal(get('SELECT status FROM posts WHERE id=?', first).status, 'published');
  assert.equal(get('SELECT status FROM posts WHERE id=?', second).status, 'scheduled');
});

test('a post cannot be changed or deleted while it is being sent', async () => {
  const { ADAPTERS } = await import('../lib/adapters.js');
  const real = ADAPTERS.sandbox.publish;
  const acc = get('SELECT id FROM accounts WHERE ws=91').id;
  const [p] = P.savePost(91, { id: null, role: 'owner' }, { body: 'slow one', targets: [{ account_id: acc }], mode: 'now' });
  let sends = 0;
  ADAPTERS.sandbox.publish = async (ctx) => {
    sends++;
    assert.throws(() => P.savePost(91, { id: null, role: 'owner' }, { id: p.id, body: 'changed' }), /being sent/);
    assert.throws(() => P.deletePost(91, p.id), /being sent/);
    return real.call(ADAPTERS.sandbox, ctx);
  };
  try { await P.publishPost(p.id); await P.tick(); } finally { ADAPTERS.sandbox.publish = real; }
  assert.equal(sends, 1);
  assert.equal(get('SELECT status FROM posts WHERE id=?', p.id).status, 'published');
});


test('nothing waiting for approval can be marked posted by hand, and deleted things are forgotten', async () => {
  const C = await import('../lib/crud.js');
  run(`INSERT OR IGNORE INTO workspaces(id,name,tz,created_at) VALUES(92,'Forget','UTC',1)`);
  const add = (sql, ...p) => Number(run(sql, ...p).lastInsertRowid);
  const acc = add(`INSERT INTO accounts(ws,network,name,adapter,config_public,secret,created_at) VALUES(92,'x','F','sandbox','{}','',1)`);
  const post = add(`INSERT INTO posts(ws,body,status,media,created_at,updated_at) VALUES(92,'p','pending_approval','[]',1,1)`);
  const target = add('INSERT INTO post_targets(post_id,account_id) VALUES(?,?)', post, acc);
  assert.throws(() => P.markManualPosted(92, target), /not waiting/);

  const file = add(`INSERT INTO media(ws,filename,mime,size,file,created_at) VALUES(92,'a.png','image/png',1,'gone.png',1)`);
  run('UPDATE posts SET media=? WHERE id=?', JSON.stringify([file]), post);
  assert.throws(() => C.remove('media', 92, file), /waiting to go out/);
  run(`UPDATE posts SET status='draft' WHERE id=?`, post);
  C.remove('media', 92, file);
  assert.equal(get('SELECT media FROM posts WHERE id=?', post).media, '[]');

  const camp = add(`INSERT INTO campaigns(ws,name,created_at) VALUES(92,'C',1)`);
  run(`INSERT INTO review_links(ws,name,token,hash,campaign_id,expires_at,created_at) VALUES(92,'client','t','h',?,9e15,1)`, camp);
  C.remove('campaigns', 92, camp);
  assert.equal(get('SELECT COUNT(*) n FROM review_links WHERE ws=92').n, 0);
});

test('messages arriving together start a once-per-person flow once', async () => {
  const acc = get('SELECT id FROM accounts WHERE ws=92').id;
  const contact = Number(run(`INSERT INTO contacts(ws,name,handle,network,created_at) VALUES(92,'Sam','sam','x',1)`).lastInsertRowid);
  run(`INSERT INTO automations(ws,name,account_id,trigger,keywords,match_mode,steps,active,once_per_contact,created_at) VALUES(92,'hi',?,'comment','["price"]','any',?,1,1,1)`, acc, JSON.stringify([{ type: 'reply_comment', text: 'Hello' }]));
  const item = () => ({ id: Number(run(`INSERT INTO inbox_items(ws,account_id,kind,author,author_handle,body,contact_id,received_at) VALUES(92,?,'comment','Sam','sam','price?',?,?)`, acc, contact, Date.now()).lastInsertRowid), ws: 92, account_id: acc, kind: 'comment', author: 'Sam', author_handle: 'sam', body: 'price?', contact_id: contact });
  await Promise.all([I.runAutomations(92, item()), I.runAutomations(92, item()), I.runAutomations(92, item())]);
  assert.equal(get('SELECT COUNT(*) n FROM automation_runs WHERE ws=92').n, 1);
});

test('a hostile feed is read quickly, and export is for owners', () => {
  const started = Date.now();
  assert.equal(parseFeed('<item '.repeat(100000)).length, 0);
  assert.ok(Date.now() - started < 2000);
  assert.equal(parseFeed('<rss><item><title>&amp;#99999999; ok</title><link>https://a.example/1</link></item></rss>').length, 1);
  for (const path of ['/export', '/api-keys']) assert.equal(allowed({ role: 'viewer' }, 'GET', path), false);
  assert.equal(allowed({ role: 'owner' }, 'GET', '/export'), true);
});

test('requests go to the checked address only, unzip replies and keep tokens on their own site', async () => {
  const http = await import('node:http');
  const zlib = await import('node:zlib');
  const { safeFetch: fetchIt } = await import('../lib/fetcher.js');
  const seen = [];
  const serve = (handler) => new Promise((r) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => r(s)); });
  const other = await serve((req, res) => { seen.push(req.headers); res.writeHead(200, { 'content-encoding': 'gzip' }); res.end(zlib.gzipSync('hello')); });
  const first = await serve((req, res) => { seen.push(req.headers); res.writeHead(302, { location: `http://localhost:${other.address().port}/` }); res.end(); });
  const before = process.env.POSTACROSS_ALLOW_PRIVATE;
  try {
    process.env.POSTACROSS_ALLOW_PRIVATE = '1';
    // A name that does not exist anywhere: only the looked-up address can have carried the request.
    const res = await fetchIt(`http://made-up.invalid:${first.address().port}/`, { headers: { authorization: 'Bearer secret' } }, { lookup: async () => [{ address: '127.0.0.1', family: 4 }] });
    assert.equal(await res.text(), 'hello');
    assert.equal(seen[0].host, `made-up.invalid:${first.address().port}`);
    assert.equal(seen[0].authorization, 'Bearer secret');
    assert.equal(seen[1].authorization, undefined);
    delete process.env.POSTACROSS_ALLOW_PRIVATE;
    await assert.rejects(fetchIt('http://rebind.example/', {}, { lookup: async () => [{ address: '93.184.216.34', family: 4 }, { address: '192.168.1.1', family: 4 }] }), /Private/);
  } finally {
    if (before !== undefined) process.env.POSTACROSS_ALLOW_PRIVATE = before; else delete process.env.POSTACROSS_ALLOW_PRIVATE;
    first.close(); other.close();
  }
});

