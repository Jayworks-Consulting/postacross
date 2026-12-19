// WhatsApp (Cloud API) against a stand-in Graph server. Not tried against the real service.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pf-wa-'));
process.env.POSTACROSS_DATA = dir;
process.env.POSTACROSS_ALLOW_PRIVATE = '1';

const seen = []; let blocked = false;
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: Buffer.concat(chunks).toString() });
    if (req.url.startsWith('/123456/message_templates')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(req.method === 'POST' ? { id: 'T1', status: 'PENDING' } : { data: [
        { name: 'order_ready', language: 'en_US', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: 'Hi {{1}}, order {{2}} is ready.' }] },
        { name: 'promo', language: 'en_US', status: 'PENDING', category: 'MARKETING', components: [{ type: 'BODY', text: 'Sale!' }] },
        { name: 'with_photo', language: 'en_US', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Look' }] }] }));
    }
    res.writeHead(blocked ? 400 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(blocked ? { error: { code: 131047, message: 're-engagement' } } : req.method === 'GET' ? { verified_name: 'Acme Bakery', display_phone_number: '+234 1' } : { messages: [{ id: 'wamid.OUT' }] }));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
process.env.POSTACROSS_META_GRAPH = `http://127.0.0.1:${server.address().port}`;
after(() => { server.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* locked on Windows */ } });

const { run, get } = await import('../lib/db.js');
const { seal } = await import('../lib/secrets.js');
const WA = await import('../lib/whatsapp.js');
const I = await import('../lib/inbox.js');
const P = await import('../lib/posts.js');

run(`INSERT INTO workspaces(name,tz,created_at) VALUES('T','UTC',1)`);
run('INSERT INTO accounts(ws,network,name,adapter,secret,config_public) VALUES(1,?,?,?,?,?)', 'whatsapp', 'Shop', 'whatsapp',
  seal(JSON.stringify({ wa_token: 'TOK', app_secret: 'APPSEC', verify_token: 'VT' })), JSON.stringify({ phone_number_id: '555', waba_id: '123456' }));
const acc = get('SELECT * FROM accounts WHERE adapter=?', 'whatsapp');

const payload = (id, text = 'hello there') => Buffer.from(JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: '555' }, contacts: [{ wa_id: '2348012345678', profile: { name: 'Ada' } }], messages: [{ from: '2348012345678', id, timestamp: '1700000000', type: 'text', text: { body: text } }] } }] }] }));
const sign = (raw, key = 'APPSEC') => 'sha256=' + createHmac('sha256', key).update(raw).digest('hex');

test('Meta’s verification only succeeds with your verify token', () => {
  assert.equal(WA.verify({ 'hub.mode': 'subscribe', 'hub.verify_token': 'VT', 'hub.challenge': '1234' }), '1234');
  assert.equal(WA.verify({ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '1234' }), null);
  assert.equal(WA.verify({ 'hub.mode': 'subscribe', 'hub.challenge': '1234' }), null);
});

test('a message with a wrong or missing signature is refused and stored nowhere', async () => {
  const raw = payload('wamid.1');
  assert.equal((await WA.receive(raw, sign(raw, 'other'), I.addInboxItem)).status, 401);
  assert.equal((await WA.receive(raw, '', I.addInboxItem)).status, 401);
  assert.equal(get('SELECT COUNT(*) n FROM inbox_items').n, 0);
});

test('a signed message lands in the Inbox once, as a direct message from that number', async () => {
  const raw = payload('wamid.2');
  const r = await WA.receive(raw, sign(raw), I.addInboxItem);
  assert.deepEqual(r, { status: 200, added: 1 });
  await WA.receive(raw, sign(raw), I.addInboxItem);
  const rows = I.listInbox(1);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'dm');
  assert.equal(rows[0].author, 'Ada');
  assert.equal(rows[0].author_handle, '2348012345678');
  assert.equal(rows[0].received_at, 1700000000000);
});

test('replying sends through the Cloud API with the token, to digits only', async () => {
  const item = I.listInbox(1)[0];
  const r = await I.replyTo(1, null, item.id, 'Hi Ada', 'dm');
  assert.equal(r.status, 'sent');
  const call = seen.findLast((x) => x.method === 'POST');
  assert.equal(call.url, '/555/messages');
  assert.equal(call.auth, 'Bearer TOK');
  const b = JSON.parse(call.body);
  assert.equal(b.to, '2348012345678');
  assert.equal(b.text.body, 'Hi Ada');
});

test('outside the 24-hour window the person is told what to do', async () => {
  blocked = true;
  const r = await I.replyTo(1, null, I.listInbox(1)[0].id, 'Late reply', 'dm');
  blocked = false;
  assert.equal(r.status, 'failed');
  assert.match(r.error, /within 24 hours/);
});

test('WhatsApp can never be a post target', async () => {
  assert.throws(() => P.savePost(1, null, { body: 'x', mode: 'schedule', scheduled_at: Date.now() + 1e6, targets: [{ account_id: acc.id }] }), /conversations only/);
  await assert.rejects(WA.whatsapp.publish(), /no public feed/);
});

test('templates are listed with their status, and only approved plain ones are sendable', async () => {
  const list = await WA.listTemplates(acc, true);
  assert.deepEqual(list.map((t) => [t.name, t.status, t.params, t.sendable]), [['order_ready', 'APPROVED', 2, true], ['promo', 'PENDING', 0, false], ['with_photo', 'APPROVED', 0, false]]);
});

test('a template is sent with its blanks filled, and the Inbox records what the person saw', async () => {
  const item = I.listInbox(1)[0];
  const r = await I.replyTo(1, null, item.id, '', 'dm', { name: 'order_ready', language: 'en_US', params: ['Ada', 'A12'] });
  assert.equal(r.status, 'sent');
  const b = JSON.parse(seen.findLast((x) => x.url === '/555/messages').body);
  assert.equal(b.type, 'template');
  assert.deepEqual(b.template.components[0].parameters.map((p) => p.text), ['Ada', 'A12']);
  assert.equal(r.item.replies.at(-1).body, 'Hi Ada, order A12 is ready.');
});

test('unapproved templates and missing blanks are refused before anything is sent', async () => {
  const before = seen.length;
  const item = I.listInbox(1)[0];
  assert.equal((await I.replyTo(1, null, item.id, '', 'dm', { name: 'promo', language: 'en_US', params: [] })).status, 'failed');
  assert.match((await I.replyTo(1, null, item.id, '', 'dm', { name: 'order_ready', language: 'en_US', params: ['Ada'] })).error, /all 2 blanks/);
  assert.equal(seen.slice(before).filter((x) => x.url === '/555/messages').length, 0);
});

test('a broadcast of a template fills each person’s name', async () => {
  const before = seen.length;
  const r = await I.broadcast(1, null, { account_id: acc.id, template: { name: 'order_ready', language: 'en_US', params: ['{{first_name}}', 'A1'] } });
  assert.equal(r.sent, 1, JSON.stringify(r));
  const b = JSON.parse(seen.slice(before).findLast((x) => x.url === '/555/messages').body);
  assert.equal(b.template.components[0].parameters[0].text, 'Ada');
});

test('new templates are checked before Meta sees them', async () => {
  const bad = (d, re) => assert.rejects(WA.createTemplate(acc, { name: 'ok_name', category: 'UTILITY', body: 'Hi {{1}} there', examples: ['Ada'], ...d }), re);
  await bad({ name: 'Bad Name' }, /lowercase/);
  await bad({ body: 'Hi {{2}} there', examples: ['x'] }, /in order/);
  await bad({ body: '{{1}} first' }, /start or end/);
  await bad({ examples: [] }, /example/);
  assert.deepEqual(await WA.createTemplate(acc, { name: 'ok_name', category: 'UTILITY', body: 'Hi {{1}} there', examples: ['Ada'] }), { id: 'T1', status: 'PENDING' });
  const sent = JSON.parse(seen.findLast((x) => x.method === 'POST' && x.url === '/123456/message_templates').body);
  assert.deepEqual(sent.components[0].example, { body_text: [['Ada']] });
});
