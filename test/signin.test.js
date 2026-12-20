// Personal sign-in: off by default; once on, the session decides who you are.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pf-si-'));
process.env.POSTACROSS_DATA = dir;
delete process.env.POSTACROSS_PASSWORD;
delete process.env.POSTFORGE_PASSWORD;

const { run, get } = await import('../lib/db.js');
const { createServer } = await import('../server.js');
let app, base;
before(async () => {
  app = createServer();
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.address().port}`;
});
after(() => { app.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold the database */ } });

const call = async (method, path, body, headers = {}) => {
  const res = await fetch(base + path, { method, redirect: 'manual', headers: { 'x-postacross': '1', 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  return { status: res.status, cookie: (res.headers.get('set-cookie') || '').split(';')[0], setCookie: res.headers.get('set-cookie') || '', location: res.headers.get('location'), text: await res.text() };
};
const login = async (email, password, origin = base) => {
  const res = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin }, body: new URLSearchParams({ email, password }) });
  return { status: res.status, cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
};

test('sign-in switches on with an owner password, and the session decides the role', async () => {
  assert.equal((await call('GET', '/api/boot')).status, 200, 'off by default');
  assert.equal((await call('PUT', '/api/members/1/password', { password: 'long enough pass' })).status, 400, 'needs an email');
  run(`UPDATE members SET email='owner@example.com' WHERE id=1`);
  assert.equal((await call('PUT', '/api/members/1/password', { password: 'short' })).status, 400);
  const on = await call('PUT', '/api/members/1/password', { password: 'owner password 1' });
  assert.equal(on.status, 200);
  assert.match(on.setCookie, /HttpOnly; SameSite=Lax/);
  assert.ok(!get('SELECT pass_hash FROM members WHERE id=1').pass_hash.includes('owner password'), 'only a hash is kept');
  const owner = { cookie: on.cookie };

  assert.equal((await call('GET', '/api/boot')).status, 401);
  assert.equal((await call('GET', '/')).location, '/login');
  assert.equal((await call('GET', '/app.js')).location, '/login');
  assert.equal((await call('GET', '/sw.js')).status, 200, 'install files stay public');
  assert.match((await call('GET', '/login')).text, /Sign in to PostAcross/);
  assert.match((await call('GET', '/oauth/x/callback?state=made-up&code=c')).location, /oauth=fail/, 'refused by its state, not lost to the sign-in page');
  const boot = await call('GET', '/api/boot', null, owner);
  assert.equal(boot.status, 200);
  assert.ok(!boot.text.includes('pass_hash'));

  const ed = JSON.parse((await call('POST', '/api/members', { name: 'Ed', email: 'ed@example.com', role: 'viewer' }, owner)).text);
  assert.equal((await call('POST', '/api/members', { name: 'Copy', email: 'OWNER@example.com' }, owner)).status, 400);
  assert.equal((await call('PUT', `/api/members/${ed.id}/password`, { password: 'viewer password' }, owner)).status, 200);

  assert.equal((await login('ed@example.com', 'wrong')).status, 401);
  assert.equal((await login('ed@example.com', 'viewer password', 'http://evil.example')).status, 403);
  const signedIn = await login('ED@example.com', 'viewer password');
  assert.equal(signedIn.status, 303);
  const viewer = { cookie: signedIn.cookie, 'x-member': '1' };
  assert.equal((await call('POST', '/api/members', { name: 'X' }, viewer)).status, 403, 'claiming to be the owner does nothing');
  assert.equal((await call('PUT', '/api/members/1/password', { password: 'taken over now' }, viewer)).status, 403);
  assert.equal((await call('DELETE', '/api/signin', null, viewer)).status, 403);
  assert.equal((await call('PUT', '/api/me/password', { current: 'nope', password: 'another password' }, viewer)).status, 400);
  assert.equal((await call('PUT', '/api/me/password', { current: 'viewer password', password: 'another password' }, viewer)).status, 200);
  assert.equal((await call('GET', '/api/boot', null, viewer)).status, 401, 'changing the password ends old sessions');

  assert.equal((await call('DELETE', '/api/members/1', null, owner)).status, 400, 'the last owner who can sign in stays');
  assert.equal((await call('POST', '/api/logout', {}, owner)).status, 200);
  assert.equal((await call('GET', '/api/boot', null, owner)).status, 401);
});

test('ten wrong passwords lock that email for a while', async () => {
  for (let i = 0; i < 10; i++) await login('owner@example.com', 'guess');
  assert.equal((await login('owner@example.com', 'owner password 1')).status, 401);
  assert.equal((await login('ed@example.com', 'another password')).status, 303, 'others are not locked out');
});

test('it can be switched off by an owner, or bypassed to recover', async () => {
  process.env.POSTACROSS_SIGNIN = 'off';
  assert.equal((await call('GET', '/api/boot')).status, 200);
  delete process.env.POSTACROSS_SIGNIN;
  assert.equal((await call('GET', '/api/boot')).status, 401);
});

test('a person limited to one workspace cannot open another', async () => {
  run(`INSERT INTO workspaces(id,name,created_at) VALUES(1,'Bakery',1),(2,'Garage',2)`);
  run(`INSERT INTO posts(ws,body,status,created_at,updated_at) VALUES(2,'garage secret','draft',1,1)`);
  const owner = { cookie: (await login('owner@example.com', 'owner password 1')).cookie };
  // The owner was locked out by the test above from this address, so set the session up directly.
  const SI = await import('../lib/signin.js');
  owner.cookie = `pa_session=${SI.startSession(1)}`;
  const made = JSON.parse((await call('POST', '/api/members', { name: 'Kim', email: 'kim@example.com', role: 'editor', workspaces: [1] }, owner)).text);
  assert.equal((await call('POST', '/api/members', { name: 'No', role: 'editor', workspaces: [] }, owner)).status, 400);
  const kim = { cookie: `pa_session=${SI.startSession(made.id)}` };
  assert.equal((await call('PUT', `/api/members/${made.id}/password`, { password: 'kim password 12' }, owner)).status, 200);
  kim.cookie = `pa_session=${SI.startSession(made.id)}`;

  const boot = JSON.parse((await call('GET', '/api/boot', null, kim)).text);
  assert.deepEqual(boot.workspaces.map((w) => w.name), ['Bakery']);
  assert.equal((await call('GET', '/api/posts', null, { ...kim, 'x-ws': '2' })).status, 403);
  assert.equal((await call('GET', '/api/posts?ws=2', null, kim)).status, 403);
  assert.equal((await call('POST', '/api/posts/save', { body: 'x', mode: 'draft' }, { ...kim, 'x-ws': '2' })).status, 403);
  assert.equal((await call('GET', '/report?ws=2', null, kim)).status, 403);
  assert.ok(!(await call('GET', '/api/posts', null, kim)).text.includes('garage secret'));
  assert.equal((await call('GET', '/api/posts', null, { ...owner, 'x-ws': '2' })).status, 200);
});

test('uploads need access or the random name; a reused workspace number gives nobody access; nothing is borrowed across workspaces', async () => {
  const SI = await import('../lib/signin.js');
  const P = await import('../lib/posts.js');
  const { writeFileSync } = await import('node:fs');
  const { DATA } = await import('../lib/db.js');
  writeFileSync(join(DATA, 'media', 'randomname.png'), 'x');
  const mid = Number(run(`INSERT INTO media(ws,filename,mime,size,file,created_at) VALUES(2,'b.png','image/png',1,'randomname.png',1)`).lastInsertRowid);
  const owner = { cookie: `pa_session=${SI.startSession(1)}` };
  const kimId = get(`SELECT id FROM members WHERE name='Kim'`).id;
  const kim = () => ({ cookie: `pa_session=${SI.startSession(kimId)}` });
  assert.equal((await call('GET', `/media/${mid}/x`, null, {})).status, 404);
  assert.equal((await call('GET', `/media/${mid}/x`, null, kim())).status, 404);
  assert.equal((await call('GET', `/media/${mid}/x`, null, owner)).status, 200);
  assert.equal((await call('GET', `/media/${mid}/b.png?k=randomname`, null, {})).status, 200);
  const [mine] = P.savePost(1, { id: kimId, role: 'editor' }, { body: 'hi', media: [mid] });
  assert.equal(get('SELECT media FROM posts WHERE id=?', mine.id).media, '[]');

  run('UPDATE members SET workspaces=? WHERE id=?', '[2]', kimId);
  assert.equal((await call('DELETE', '/api/workspaces/2', { confirm: 'delete' }, owner)).status, 200);
  run(`INSERT INTO workspaces(id,name,created_at) VALUES(2,'New client',1)`);
  assert.equal((await call('GET', '/api/posts', null, { ...kim(), 'x-ws': '2' })).status, 403);
});

