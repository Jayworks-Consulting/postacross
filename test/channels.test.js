// Auto-reply channels against stand-in network servers. Nothing leaves this computer.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pf-ch-'));
process.env.POSTACROSS_DATA = dir;
process.env.POSTACROSS_ALLOW_PRIVATE = '1';

const calls = [];
let replies = {};
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  const url = new URL(req.url, 'http://x');
  calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body });
  const hit = Object.entries(replies).find(([k]) => `${req.method} ${url.pathname}${url.search}`.includes(k));
  res.writeHead(hit ? 200 : 404, { 'content-type': 'application/json' });
  res.end(JSON.stringify(hit ? (typeof hit[1] === 'function' ? hit[1]() : hit[1]) : { error: 'no stand-in' }));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
Object.assign(process.env, { POSTACROSS_META_GRAPH: base, POSTACROSS_TELEGRAM_API: base, POSTACROSS_X_API: base, POSTACROSS_LINKEDIN_API: base });

const { get, run } = await import('../lib/db.js');
const CH = await import('../lib/channels.js');
const I = await import('../lib/inbox.js');
const P = await import('../lib/posts.js');
const { seal } = await import('../lib/secrets.js');
after(() => { server.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold the database */ } });

const ws = Number(run(`INSERT INTO workspaces(name,created_at) VALUES('C',?)`, Date.now()).lastInsertRowid);
const account = (network, adapter, pub, sec) => Number(run('INSERT INTO accounts(ws,network,name,adapter,config_public,secret,created_at) VALUES(?,?,?,?,?,?,?)', ws, network, adapter, adapter, JSON.stringify(pub), seal(JSON.stringify(sec)), Date.now()).lastInsertRowid);
const flow = (trigger, id, steps, keywords = ['price']) => run('INSERT INTO automations(ws,name,account_id,trigger,keywords,match_mode,steps,once_per_contact,created_at) VALUES(?,?,?,?,?,?,?,0,?)', ws, trigger + id, id, trigger, JSON.stringify(keywords), 'any', JSON.stringify(steps), Date.now());
const collect = (id) => CH.collectAccount(id, I.addInboxItem, P.accountConfig);
const sent = (path) => calls.filter((c) => c.method === 'POST' && c.path === path);
const soon = () => new Date(Date.now() + 2000).toISOString();

test('Instagram: a new comment gets one combined private message; old and own comments are ignored; the answer is captured', async () => {
  const id = account('instagram', 'instagram', {}, { page_token: 't', page_id: 'PAGE', ig_id: 'IG', ig_username: 'me' });
  flow('comment', id, [{ type: 'reply_comment', text: 'Sent!' }, { type: 'send_dm', text: 'Here it is.' }, { type: 'ask', field: 'email', text: 'Your email?' }]);
  CH.setCollect(ws, id, true);
  replies = {
    'GET /IG/media': { data: [{ id: 'm1', comments: { data: [
      { id: 'c1', text: 'price please', username: 'sam', timestamp: soon(), from: { id: 'u1' } },
      { id: 'c0', text: 'price?', username: 'old', timestamp: '2020-01-01T00:00:00+0000' },
      { id: 'c2', text: 'price is in bio', username: 'me', timestamp: soon() }] } }] },
    'GET /PAGE/conversations': { data: [] }, 'POST /c1/replies': { id: 'r1' }, 'POST /PAGE/messages': { recipient_id: 'IGSID9' },
  };
  assert.equal((await collect(id)).added, 1);
  assert.equal(sent('/c1/replies').length, 1);
  assert.equal(sent('/PAGE/messages').length, 1, 'one private message only');
  const form = new URLSearchParams(sent('/PAGE/messages')[0].body);
  assert.deepEqual(JSON.parse(form.get('recipient')), { comment_id: 'c1' });
  assert.match(JSON.parse(form.get('message')).text, /Here it is\.\n\nYour email\?/);
  assert.equal((await collect(id)).added, 0, 'the same comment is not handled twice');
  replies['GET /PAGE/conversations'] = () => ({ data: [{ messages: { data: [{ id: 'd1', message: 'sam@example.com', created_time: soon(), from: { id: 'IGSID9', username: 'sam' } }] } }] });
  await collect(id);
  assert.equal(get('SELECT email FROM contacts WHERE ws=? AND handle=?', ws, 'sam').email, 'sam@example.com');
});

test('a missing permission for messages still lets comments through, and says so', async () => {
  const id = account('facebook', 'facebook_page', {}, { page_token: 't', page_id: 'FB' });
  CH.setCollect(ws, id, true);
  replies = { 'GET /FB/posts': { data: [] } };
  const r = await collect(id);
  assert.match(r.error, /Messages/);
  assert.match(get('SELECT collect_error e FROM accounts WHERE id=?', id).e, /Messages/);
});

test('Telegram: a private message is answered in the right chat and the read position is remembered', async () => {
  const id = account('telegram', 'telegram', { chat_id: '@chan' }, { bot_token: 'B' });
  flow('dm', id, [{ type: 'send_dm', text: 'Hi {{first_name}}' }]);
  CH.setCollect(ws, id, true);
  replies = { 'GET /botB/getUpdates': { ok: true, result: [{ update_id: 7, message: { message_id: 1, date: Math.floor(Date.now() / 1000) + 2, text: 'price', from: { id: 42, first_name: 'Ada' }, chat: { id: 42, type: 'private' } } }] }, 'POST /botB/sendMessage': { ok: true, result: {} } };
  await collect(id);
  assert.deepEqual(JSON.parse(sent('/botB/sendMessage')[0].body), { chat_id: 42, text: 'Hi Ada' });
  calls.length = 0;
  await collect(id);
  assert.equal(calls[0].query.offset, '8');
});

test('X and LinkedIn Page: mentions and comments are collected and answered', async () => {
  const xid = account('x', 'x', {}, { access_token: 'a', user_id: '1', username: 'me', expires_at: Date.now() + 3600000 });
  const li = account('linkedin', 'linkedin_page', {}, { access_token: 'a', author_urn: 'urn:li:organization:5' });
  flow('mention', xid, [{ type: 'reply_comment', text: 'Thanks' }], []);
  flow('comment', li, [{ type: 'reply_comment', text: 'Thanks' }, { type: 'send_dm', text: 'private' }], []);
  CH.setCollect(ws, xid, true); CH.setCollect(ws, li, true);
  replies = {
    'GET /2/users/1/mentions': { data: [{ id: '900', author_id: '2', text: '@me love it', created_at: soon() }], includes: { users: [{ id: '2', username: 'bo', name: 'Bo' }] } },
    'GET /2/dm_events': { data: [] }, 'POST /2/tweets': { data: { id: '901' } },
    'GET /rest/posts': { elements: [{ id: 'urn:li:share:1' }] },
    'GET /rest/socialActions/urn%3Ali%3Ashare%3A1/comments': { elements: [{ id: '3', commentUrn: 'urn:li:comment:3', actor: 'urn:li:person:z', message: { text: 'nice' }, created: { time: Date.now() + 2000 } }] },
    'POST /rest/socialActions/urn%3Ali%3Acomment%3A3/comments': { id: '4' },
  };
  await collect(xid);
  assert.equal(JSON.parse(sent('/2/tweets')[0].body).reply.in_reply_to_tweet_id, '900');
  await collect(li);
  assert.equal(sent('/rest/socialActions/urn%3Ali%3Acomment%3A3/comments').length, 1);
  assert.equal(get(`SELECT status s FROM inbox_replies WHERE body='private'`).s, 'manual', 'LinkedIn has no private messages for apps');
});

test('automatic messages stop at the hourly limit, and nothing is collected once switched off', async () => {
  const id = account('telegram', 'telegram', { chat_id: '@c' }, { bot_token: 'L' });
  flow('dm', id, [{ type: 'send_dm', text: 'auto' }], []);
  CH.setCollect(ws, id, true);
  const result = Array.from({ length: 65 }, (_, i) => ({ update_id: i + 1, message: { message_id: i + 1, date: Math.floor(Date.now() / 1000) + 2, text: 'x', from: { id: 100 + i, first_name: 'P' }, chat: { id: 100 + i, type: 'private' } } }));
  replies = { 'GET /botL/getUpdates': { ok: true, result }, 'POST /botL/sendMessage': { ok: true } };
  await collect(id);
  assert.equal(sent('/botL/sendMessage').length, 60);
  CH.setCollect(ws, id, false);
  calls.length = 0;
  await collect(id);
  assert.equal(calls.length, 0);
});

test('Mastodon and Bluesky: replies are collected, own posts skipped, answers go back to the right place', async () => {
  const ma = account('mastodon', 'mastodon', { instance: base }, { token: 't' });
  const bs = account('bluesky', 'bluesky', { identifier: 'me.test', service: base }, { app_password: 'p' });
  flow('comment', ma, [{ type: 'reply_comment', text: 'Thanks' }], []);
  flow('comment', bs, [{ type: 'reply_comment', text: 'Thanks' }], []);
  flow('dm', bs, [{ type: 'send_dm', text: 'Hello' }], []);
  CH.setCollect(ws, ma, true); CH.setCollect(ws, bs, true);
  const status = (id, who) => ({ account: { id: who, acct: 'u' + who }, status: { id, in_reply_to_account_id: 'ME', visibility: 'public', content: '<p>@me nice</p>' }, created_at: soon() });
  replies = {
    'GET /api/v1/accounts/verify_credentials': { id: 'ME' }, 'GET /api/v1/notifications': [status('s1', '2'), status('s2', 'ME')], 'POST /api/v1/statuses': { id: 's3' },
    'com.atproto.server.createSession': { accessJwt: 'j', did: 'did:me', handle: 'me.test' },
    'app.bsky.notification.listNotifications': { notifications: [{ reason: 'reply', uri: 'at://p/1', cid: 'c1', indexedAt: soon(), author: { did: 'did:bo', handle: 'bo.test' }, record: { text: 'nice' } }] },
    'chat.bsky.convo.listConvos': { convos: [{ id: 'v1', members: [{ did: 'did:bo', handle: 'bo.test' }], lastMessage: { sender: { did: 'did:bo' } } }] },
    'chat.bsky.convo.getMessages': { messages: [{ id: 'dm1', text: 'hi', sentAt: soon(), sender: { did: 'did:bo' } }, { id: 'dm2', text: 'mine', sentAt: soon(), sender: { did: 'did:me' } }] },
    'com.atproto.repo.createRecord': { uri: 'at://me/2' }, 'chat.bsky.convo.sendMessage': { id: 'x' },
  };
  calls.length = 0;
  assert.equal((await collect(ma)).added, 1);
  assert.deepEqual(JSON.parse(sent('/api/v1/statuses')[0].body), { status: '@u2 Thanks', in_reply_to_id: 's1', visibility: 'public' });
  assert.equal((await collect(bs)).added, 2);
  assert.equal(JSON.parse(sent('/xrpc/com.atproto.repo.createRecord')[0].body).record.reply.parent.uri, 'at://p/1');
  const dm = sent('/xrpc/chat.bsky.convo.sendMessage')[0];
  assert.deepEqual(JSON.parse(dm.body), { convoId: 'v1', message: { text: 'Hello' } });
  assert.equal(dm.headers['atproto-proxy'], 'did:web:api.bsky.chat#bsky_chat');
});
