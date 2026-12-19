// Alerts against stand-in Telegram, ntfy and mail servers. Nothing leaves this computer.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pf-al-'));
process.env.POSTACROSS_DATA = dir;
process.env.POSTACROSS_ALLOW_PRIVATE = '1';

const posts = [];
let fail = false;
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  posts.push({ url: req.url, body });
  res.writeHead(fail ? 500 : 200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: !fail }));
});
const mails = [];
const smtp = net.createServer((s) => {
  let data = false, buf = '';
  s.write('220 hi\r\n');
  s.on('data', (d) => {
    buf += d;
    if (data) { if (buf.includes('\r\n.\r\n')) { mails.push(buf); buf = ''; data = false; s.write('250 ok\r\n'); } return; }
    const line = buf; buf = '';
    if (line.startsWith('EHLO')) s.write('250-test\r\n250 AUTH PLAIN\r\n');
    else if (line.startsWith('AUTH')) s.write('235 ok\r\n');
    else if (line.startsWith('DATA')) { data = true; s.write('354 go\r\n'); }
    else if (!line.startsWith('QUIT')) s.write('250 ok\r\n');
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
Object.assign(process.env, { POSTACROSS_TELEGRAM_API: base, POSTACROSS_NTFY: base });

const { run, setting } = await import('../lib/db.js');
const AL = await import('../lib/alerts.js');
const { allowed } = await import('../lib/api.js');
after(() => { server.close(); smtp.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold the database */ } });

const newWs = () => Number(run(`INSERT INTO workspaces(name,created_at) VALUES('Shop',?)`, Date.now()).lastInsertRowid);
const failedPost = (ws) => run(`INSERT INTO posts(ws,body,status,created_at,updated_at) VALUES(?,'Secret launch text','failed',?,?)`, ws, Date.now(), Date.now() + 5);
const message = (ws) => run(`INSERT INTO inbox_items(ws,kind,author,body,source,received_at) VALUES(?,'dm','Ada','private words','collected',?)`, ws, Date.now());

test('only new things are reported, once; message text is left out and push carries counts only', async () => {
  const ws = newWs();
  message(ws); // before alerts were on
  AL.save(ws, { telegram: { on: true, bot_token: '1:abc', chat_id: '55' }, push: { on: true } });
  assert.equal(await AL.scan(ws), null);
  failedPost(ws); message(ws);
  const r = await AL.scan(ws);
  assert.deepEqual([r.found, r.sent, r.error], [2, 2, '']);
  const tg = JSON.parse(posts.find((p) => p.url.includes('sendMessage')).body);
  assert.equal(tg.chat_id, '55');
  assert.match(tg.text, /Post failed/);
  assert.match(tg.text, /New message from Ada/);
  assert.ok(!tg.text.includes('private words'));
  const push = posts.find((p) => p.url.startsWith('/postacross-')).body;
  assert.equal(push, '1 post needs attention, 1 new message.');
  message(ws);
  assert.equal(await AL.scan(ws), null, 'not again within five minutes');
});

test('an alert that could not be sent is tried again', async () => {
  const ws = newWs();
  AL.save(ws, { telegram: { on: true, bot_token: '1:abc', chat_id: '55' } });
  failedPost(ws);
  fail = true;
  const r = await AL.scan(ws);
  assert.equal(r.sent, 0);
  assert.match(AL.view(ws).error, /telegram/);
  fail = false;
  const s = JSON.parse(setting(`alerts_state_${ws}`));
  run('UPDATE settings SET value=? WHERE key=?', JSON.stringify({ ...s, tried_at: 0 }), `alerts_state_${ws}`);
  assert.equal((await AL.scan(ws)).sent, 1);
});

test('email goes out, passwords are never returned or reused on another server, and only owners get in', async () => {
  const ws = newWs();
  const email = { on: true, host: '127.0.0.1', port: smtp.address().port, user: 'me@example.com', pass: 'hunter2', to: 'me@example.com' };
  const v = AL.save(ws, { email });
  assert.ok(!JSON.stringify(v).includes('hunter2'));
  assert.ok(!setting(`alerts_${ws}`).includes('hunter2'), 'stored sealed');
  await AL.sendTest(ws, 'email');
  assert.match(mails[0], /Subject: =\?UTF-8\?B\?/);
  assert.throws(() => AL.save(ws, { email: { ...email, host: 'evil.example.com', pass: '' } }), /password/);
  assert.throws(() => AL.save(ws, { email: { ...email, to: 'a@b.co>\r\nRCPT TO:<x@y.zz' } }), /email address/);
  assert.equal(allowed({ role: 'editor' }, 'PUT', '/alerts'), false);
  assert.equal(allowed({ role: 'owner' }, 'PUT', '/alerts'), true);
});
