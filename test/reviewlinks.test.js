// Client review links: no login, only what the owner chose, and safe to render.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pf-rv-'));
process.env.POSTACROSS_DATA = dir;
process.env.POSTACROSS_ALLOW_PRIVATE = '1';
delete process.env.POSTACROSS_PASSWORD;

const { db, get, run } = await import('../lib/db.js');
const RV = await import('../lib/reviewlinks.js');
const P = await import('../lib/posts.js');
const { createServer } = await import('../server.js');

let app, base, acc, link, view, camp;
const make = (o) => { const id = RV.createLink(1, o); return RV.listLinks(1).find((l) => l.id === id); };
const tokenOf = (l) => /\/review\/(rv_[\w-]+)/.exec(l.url)[1];
before(async () => {
  app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.address().port}`;
  run(`INSERT INTO workspaces(id,name,tz,require_approval,created_at) VALUES(1,'Acme','UTC',1,?),(2,'Other','UTC',0,?)`, Date.now(), Date.now());
  acc = Number(run(`INSERT INTO accounts(ws,network,name,adapter,created_at) VALUES(1,'instagram','Shop','sandbox',?)`, Date.now()).lastInsertRowid);
  camp = Number(run(`INSERT INTO campaigns(ws,name,created_at) VALUES(1,'Spring',?)`, Date.now()).lastInsertRowid);
  link = make({ name: 'Client Co' });
  view = (t = tokenOf(link)) => fetch(`${base}/review/${t}`);
});
after(() => { app.close(); db.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* locked */ } });

const waiting = (body, extra = {}) => P.savePost(1, { id: 1, role: 'editor' }, { mode: 'approval', body, targets: [{ account_id: acc }], scheduled_at: Date.now() + 86400000, ...extra })[0];
const act = (id, fields, t = tokenOf(link)) => fetch(`${base}/review/${t}/${id}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });

test('a bad or made-up address shows nothing, with no password', async () => {
  assert.equal((await view('rv_' + 'a'.repeat(32))).status, 404);
  assert.equal((await view('nope')).status, 404);
  assert.equal((await view()).status, 200);
});

test('the page shows waiting posts, escapes text, and sends safe headers', async () => {
  waiting('Launch <script>alert(1)</script> day');
  const r = await view(), t = await r.text();
  assert.ok(t.includes('Launch &lt;script&gt;alert(1)&lt;/script&gt; day'));
  assert.ok(!t.includes('<script>'));
  assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
});

test('approving needs a name, then schedules the post and records who did it', async () => {
  const p = waiting('Approve me');
  assert.equal((await act(p.id, { decision: 'approve', name: '' })).status, 400);
  assert.equal(get('SELECT status FROM posts WHERE id=?', p.id).status, 'pending_approval');
  const r = await act(p.id, { decision: 'approve', name: 'Dana', text: 'Looks great' });
  assert.equal(r.status, 200);
  assert.equal(get('SELECT status FROM posts WHERE id=?', p.id).status, 'scheduled');
  assert.ok(P.comments(p.id).some((c) => c.kind === 'approve' && c.member_name === 'Dana (client)'));
  assert.match(r.headers.get('set-cookie'), /pf_rv_name=Dana/);
});

test('asking for changes needs a note and sends the post back', async () => {
  const p = waiting('Change me');
  assert.equal((await act(p.id, { decision: 'changes', name: 'Dana' })).status, 400);
  assert.equal((await act(p.id, { decision: 'changes', name: 'Dana', text: 'Shorter please' })).status, 200);
  assert.equal(get('SELECT status FROM posts WHERE id=?', p.id).status, 'rejected');
});

test('a comments-only link cannot approve', async () => {
  const l2 = make({ name: 'Viewer', can_approve: false });
  const p = waiting('Hands off');
  assert.equal((await act(p.id, { decision: 'approve', name: 'X' }, tokenOf(l2))).status, 400);
  assert.equal(get('SELECT status FROM posts WHERE id=?', p.id).status, 'pending_approval');
  assert.equal((await act(p.id, { decision: 'comment', name: 'X', text: 'Nice' }, tokenOf(l2))).status, 200);
});

test('a link cannot touch posts outside its workspace or campaign, or drafts', async () => {
  const d = P.savePost(1, { id: 1, role: 'editor' }, { mode: 'draft', body: 'Secret draft', targets: [{ account_id: acc }] })[0];
  assert.equal((await act(d.id, { decision: 'approve', name: 'X' })).status, 400);
  assert.ok(!(await (await view()).text()).includes('Secret draft'));
  run(`INSERT INTO posts(id,ws,body,status,created_at,updated_at) VALUES(9000,2,'Elsewhere','pending_approval',?,?)`, Date.now(), Date.now());
  assert.equal((await act(9000, { decision: 'approve', name: 'X' })).status, 400);
  assert.equal(get('SELECT status FROM posts WHERE id=9000').status, 'pending_approval');
  const lc = make({ name: 'Campaign only', campaign_id: camp });
  const p = waiting('Not in campaign');
  assert.equal((await act(p.id, { decision: 'approve', name: 'X' }, tokenOf(lc))).status, 400);
});

test('expired and deleted links stop working, and the token is not stored in the clear', async () => {
  const l = make({ name: 'Short' });
  const t = tokenOf(l);
  assert.ok(!db.prepare('SELECT token, hash FROM review_links').all().some((r) => r.token.includes(t) || r.hash.includes(t)));
  run('UPDATE review_links SET expires_at=? WHERE id=?', Date.now() - 1000, l.id);
  assert.equal((await view(t)).status, 404);
  const l2 = make({ name: 'Gone' });
  RV.deleteLink(1, l2.id);
  assert.equal((await view(tokenOf(l2))).status, 404);
});

test('owner routes are closed to editors', async () => {
  const { allowed } = await import('../lib/api.js');
  const editor = { id: 1, role: 'editor' }, owner = { id: 2, role: 'owner' };
  for (const [m, path] of [['GET', '/review-links'], ['POST', '/review-links'], ['DELETE', '/review-links/3']]) {
    assert.equal(allowed(editor, m, path), false, `${m} ${path}`);
    assert.equal(allowed(owner, m, path), true);
    assert.equal(allowed(null, m, path), false);
  }
});

test('a client sees client comments but never the team’s', async () => {
  const p = waiting('Private notes');
  run(`INSERT INTO post_comments(post_id,member_id,kind,body,created_at) VALUES(?,1,'comment','margin is thin, do not tell them',?)`, p.id, Date.now());
  await act(p.id, { decision: 'comment', name: 'Dana', text: 'Can we add the price?' });
  const html = await (await fetch(`${base}/review/${tokenOf(link)}`)).text();
  assert.match(html, /Can we add the price/);
  assert.doesNotMatch(html, /margin is thin/);
});

