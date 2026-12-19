// Collecting comments and messages from each network, and answering them, for automations and the Inbox.
// Only what each network's official API allows is listed here. Networks are checked on a timer (no public address needed).
// Every send goes through safeFetch. Nothing older than the moment collecting was switched on is ever acted on.
import './env.js';
import { get, all, run } from './db.js';
import { ADAPTERS } from './adapters.js';
import { safeFetch } from './fetcher.js';
import * as META from './meta.js';
import * as X from './x.js';
import * as LI from './linkedin.js';
import { now, jparse, bad } from './util.js';

const T = () => process.env.POSTACROSS_ALLOW_PRIVATE === '1';
export const https = (u) => { if (!/^https:\/\//i.test(u || '') && !(T() && /^http:\/\//i.test(u || ''))) throw new Error('The server address must start with https://'); return u.replace(/\/+$/, ''); };
export const call = async (url, opts, what) => {
  const res = await safeFetch(url, opts);
  let b = {};
  try { b = await res.json(); } catch { /* not json */ }
  if (!res.ok || b.ok === false) throw new Error(`${what} failed (${res.status}) ${b.description || b.detail || b.message || b.error || ''}`.trim());
  return b;
};
const jpost = (url, headers, body, what) => call(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }, what);
const when = (v) => (typeof v === 'number' ? v : Date.parse(v)) || now();
const noLead = (t) => String(t || '').replace(/^(\s*@[\w.@-]+)+\s*/, '').trim() || String(t || '').trim();
const plain = (html) => String(html || '').replace(/<\/p>\s*<p>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&').trim();
// Fetch each source on its own, so one missing permission does not stop the others.
async function sources(list) {
  const items = [], warnings = [];
  for (const [label, fn] of list) { try { items.push(...await fn()); } catch (e) { warnings.push(`${label}: ${String(e.message).slice(0, 200)}`); } }
  if (warnings.length === list.length) throw new Error(warnings.join(' '));
  return { items, warnings };
}

// ---------- Meta: Facebook Pages and Instagram ----------
function meta(which) {
  const ig = which === 'instagram';
  const ready = (cfg) => { META.needPage(cfg); if (ig && !cfg.ig_id) throw new Error('The chosen Page has no linked Instagram professional account.'); };
  const send = async (cfg, recipient, text, extra = {}) => META.postForm(cfg, `/${cfg.page_id}/messages`, { recipient: JSON.stringify(recipient), message: JSON.stringify({ text }), ...extra }, 'Message');
  async function comments(cfg) {
    const r = await META.getJson(cfg, ig ? `/${cfg.ig_id}/media` : `/${cfg.page_id}/posts`, { limit: 15, fields: ig ? 'id,comments.limit(25){id,text,username,timestamp,from}' : 'id,comments.order(reverse_chronological).limit(25){id,message,from,created_time}' }, 'Comments');
    return (r.data || []).flatMap((p) => p.comments?.data || []).filter((c) => (ig ? c.username !== cfg.ig_username && c.from?.id !== cfg.ig_id : c.from?.id !== cfg.page_id))
      .map((c) => ({ external_id: c.id, kind: 'comment', author: (ig ? c.username || c.from?.username : c.from?.name) || (ig ? 'Instagram user' : 'Facebook user'), author_handle: (ig ? c.username || c.from?.username : c.from?.id) || '', body: ig ? c.text : c.message, received_at: when(ig ? c.timestamp : c.created_time), meta: {} }));
  }
  async function messages(cfg) {
    const r = await META.getJson(cfg, `/${cfg.page_id}/conversations`, { platform: ig ? 'instagram' : 'messenger', limit: 20, fields: 'messages.limit(10){id,message,from,created_time}' }, 'Messages');
    return (r.data || []).flatMap((c) => c.messages?.data || []).filter((m) => m.from?.id && m.from.id !== (ig ? cfg.ig_id : cfg.page_id))
      .map((m) => ({ external_id: m.id, kind: 'dm', author: m.from.name || m.from.username || 'Someone', author_handle: m.from.username || m.from.id, body: m.message, received_at: when(m.created_time), meta: { recipient_id: m.from.id } }));
  }
  return {
    can: ['comment', 'dm'], every: 60000, oneMessagePerComment: true,
    scopes: ig ? ['instagram_manage_comments', 'instagram_manage_messages', 'pages_manage_metadata'] : ['pages_read_user_content', 'pages_manage_engagement', 'pages_messaging', 'pages_manage_metadata'],
    note: `${ig ? 'Instagram' : 'Facebook'} allows one private message per comment (within 7 days) until the person answers, then 24 hours to reply.`,
    async collect({ cfg }) { ready(cfg); return sources([['Comments', () => comments(cfg)], ['Messages', () => messages(cfg)]]); },
    async reply({ cfg, text, item }) { ready(cfg); await META.postForm(cfg, `/${item.external_id}/${ig ? 'replies' : 'comments'}`, { message: text }, 'Reply'); },
    async privateReply({ cfg, text, item }) {
      ready(cfg);
      const r = await send(cfg, { comment_id: item.external_id }, text);
      // Facebook gives the commenter a different id in Messenger; remember it so their answer is recognised.
      return { recipient_id: r.recipient_id, handle: ig ? '' : r.recipient_id };
    },
    async sendDm({ cfg, text, meta: m, item }) { ready(cfg); if (!m.recipient_id) throw new Error('No message address for this person yet.'); await send(cfg, { id: m.recipient_id || item.author_handle }, text, { messaging_type: 'RESPONSE' }); },
  };
}

// ---------- X ----------
const xAuth = (cfg) => ({ authorization: `Bearer ${cfg.access_token}` });
const x = {
  can: ['mention', 'dm'], every: 300000, scopes: ['dm.read', 'dm.write'],
  note: 'X charges for reading and sending through its API, and may refuse on some plans. Checked every 5 minutes.',
  async collect({ account, cfg }) {
    const c = await X.fresh(account, cfg);
    const users = (r) => new Map((r.includes?.users || []).map((u) => [u.id, u]));
    const person = (u, id) => ({ author: u?.name || u?.username || 'X user', author_handle: u?.username || id });
    return sources([
      ['Mentions', async () => {
        const r = await call(`${X.API()}/2/users/${c.user_id}/mentions?max_results=20&tweet.fields=created_at,author_id&expansions=author_id&user.fields=username,name`, { headers: xAuth(c) }, 'X mentions');
        const by = users(r);
        return (r.data || []).filter((t) => t.author_id !== c.user_id).map((t) => ({ external_id: t.id, kind: 'mention', ...person(by.get(t.author_id), t.author_id), body: noLead(t.text), received_at: when(t.created_at), meta: { user_id: t.author_id } }));
      }],
      ['Messages', async () => {
        const r = await call(`${X.API()}/2/dm_events?event_types=MessageCreate&dm_event.fields=created_at,sender_id&expansions=sender_id&user.fields=username,name&max_results=20`, { headers: xAuth(c) }, 'X messages');
        const by = users(r);
        return (r.data || []).filter((m) => m.sender_id !== c.user_id).map((m) => ({ external_id: m.id, kind: 'dm', ...person(by.get(m.sender_id), m.sender_id), body: m.text, received_at: when(m.created_at), meta: { user_id: m.sender_id } }));
      }],
    ]);
  },
  async reply({ account, cfg, text, item }) { await X.reply({ account, cfg, text, to: { external_id: item.external_id } }); },
  async sendDm({ account, cfg, text, meta: m }) { const c = await X.fresh(account, cfg); await jpost(`${X.API()}/2/dm_conversations/with/${encodeURIComponent(m.user_id)}/messages`, xAuth(c), { text }, 'X message'); },
};

// ---------- Mastodon ----------
const masto = {
  can: ['comment', 'mention', 'dm'], every: 60000,
  note: 'Your access token also needs read:notifications and read:accounts.',
  async collect({ cfg }) {
    const base = https(cfg.instance), headers = { authorization: `Bearer ${cfg.token}` };
    const me = await call(`${base}/api/v1/accounts/verify_credentials`, { headers }, 'Mastodon check');
    const list = await call(`${base}/api/v1/notifications?types[]=mention&limit=30`, { headers }, 'Mastodon notifications');
    return { items: (Array.isArray(list) ? list : []).filter((n) => n.status && n.account.id !== me.id).map((n) => ({
      external_id: n.status.id, kind: n.status.visibility === 'direct' ? 'dm' : n.status.in_reply_to_account_id === me.id ? 'comment' : 'mention',
      author: n.account.display_name || n.account.acct, author_handle: n.account.acct, body: noLead(plain(n.status.content)), received_at: when(n.created_at), meta: { visibility: n.status.visibility },
    })) };
  },
  async say({ cfg, text, item }, visibility) {
    await jpost(`${https(cfg.instance)}/api/v1/statuses`, { authorization: `Bearer ${cfg.token}` }, { status: `@${item.author_handle} ${text}`, in_reply_to_id: item.external_id, visibility }, 'Mastodon reply');
  },
  reply(c) { return this.say(c, c.meta.visibility || 'public'); },
  sendDm(c) { return this.say(c, 'direct'); },
};

// ---------- Bluesky ----------
const CHAT = { 'atproto-proxy': 'did:web:api.bsky.chat#bsky_chat' };
const bsky = {
  can: ['comment', 'mention', 'dm'], every: 60000,
  note: 'For messages, create the app password with "Allow access to your direct messages" ticked.',
  async session(cfg) { const s = await ADAPTERS.bluesky.session(cfg); return { ...s, auth: { authorization: `Bearer ${s.jwt}` } }; },
  async collect({ cfg }) {
    const s = await this.session(cfg);
    return sources([
      ['Replies and mentions', async () => {
        const r = await call(`${s.svc}/xrpc/app.bsky.notification.listNotifications?limit=30`, { headers: s.auth }, 'Bluesky notifications');
        return (r.notifications || []).filter((n) => ['reply', 'mention'].includes(n.reason) && n.author.did !== s.did).map((n) => ({
          external_id: n.uri, kind: n.reason === 'reply' ? 'comment' : 'mention', author: n.author.displayName || n.author.handle, author_handle: n.author.handle,
          body: noLead(n.record?.text), received_at: when(n.indexedAt), meta: { did: n.author.did, uri: n.uri, cid: n.cid, root: n.record?.reply?.root || { uri: n.uri, cid: n.cid } } }));
      }],
      ['Messages', async () => {
        const headers = { ...s.auth, ...CHAT };
        const r = await call(`${s.svc}/xrpc/chat.bsky.convo.listConvos?limit=20`, { headers }, 'Bluesky messages');
        const out = [];
        for (const c of (r.convos || []).filter((c) => c.lastMessage && c.lastMessage.sender?.did !== s.did)) {
          const other = c.members.find((m) => m.did === c.lastMessage.sender.did);
          const msgs = await call(`${s.svc}/xrpc/chat.bsky.convo.getMessages?convoId=${encodeURIComponent(c.id)}&limit=10`, { headers }, 'Bluesky conversation');
          for (const m of msgs.messages || []) if (m.sender?.did !== s.did && m.text) out.push({ external_id: m.id, kind: 'dm', author: other?.displayName || other?.handle || 'Someone', author_handle: other?.handle || m.sender.did, body: m.text, received_at: when(m.sentAt), meta: { did: m.sender.did, convo: c.id } });
        }
        return out;
      }],
    ]);
  },
  async reply({ cfg, text, meta: m }) {
    const s = await this.session(cfg);
    await jpost(`${s.svc}/xrpc/com.atproto.repo.createRecord`, s.auth, { repo: s.did, collection: 'app.bsky.feed.post', record: { $type: 'app.bsky.feed.post', text, createdAt: new Date().toISOString(), reply: { root: m.root, parent: { uri: m.uri, cid: m.cid } } } }, 'Bluesky reply');
  },
  async sendDm({ cfg, text, meta: m }) {
    const s = await this.session(cfg), headers = { ...s.auth, ...CHAT };
    const convo = m.convo || (await call(`${s.svc}/xrpc/chat.bsky.convo.getConvoForMembers?members=${encodeURIComponent(m.did)}`, { headers }, 'Bluesky conversation')).convo.id;
    await jpost(`${s.svc}/xrpc/chat.bsky.convo.sendMessage`, headers, { convoId: convo, message: { text } }, 'Bluesky message');
  },
};

// ---------- Telegram ----------
const tg = (cfg, m) => `${(T() && process.env.POSTACROSS_TELEGRAM_API) || 'https://api.telegram.org'}/bot${cfg.bot_token}/${m}`;
const telegram = {
  can: ['comment', 'dm'], every: 20000,
  note: 'A bot can only message people who have messaged it first. It must not have a webhook set elsewhere.',
  async collect({ cfg, state }) {
    const r = await call(tg(cfg, `getUpdates?timeout=0&limit=100${state.offset ? '&offset=' + state.offset : ''}`), {}, 'Telegram updates');
    const items = (r.result || []).map((u) => u.message).filter((m) => m?.text && !m.from?.is_bot).map((m) => ({
      external_id: `${m.chat.id}:${m.message_id}`, kind: m.chat.type === 'private' ? 'dm' : 'comment', author: [m.from.first_name, m.from.last_name].filter(Boolean).join(' ') || m.from.username || 'Someone',
      author_handle: m.from.username || String(m.from.id), body: m.text, received_at: m.date * 1000, meta: { chat_id: m.chat.id, message_id: m.message_id, user_id: m.from.id } }));
    const last = (r.result || []).at(-1);
    return { items, state: last ? { offset: last.update_id + 1 } : state };
  },
  async reply({ cfg, text, meta: m }) { await jpost(tg(cfg, 'sendMessage'), {}, { chat_id: m.chat_id, text, reply_to_message_id: m.message_id }, 'Telegram reply'); },
  async sendDm({ cfg, text, meta: m }) { await jpost(tg(cfg, 'sendMessage'), {}, { chat_id: m.user_id, text }, 'Telegram message'); },
};

// ---------- LinkedIn company Page (comments only: LinkedIn gives apps no access to private messages) ----------
const linkedinPage = {
  can: ['comment'], every: 300000, scopes: ['r_organization_social'],
  note: 'Comments on your Page only. LinkedIn does not let apps read or send private messages.',
  async collect({ cfg }) {
    LI.needConnected(cfg);
    const me = cfg.author_urn;
    const posts = await call(`${LI.API()}/rest/posts?author=${encodeURIComponent(me)}&q=author&count=10`, { headers: LI.headers(cfg) }, 'LinkedIn posts');
    const items = [];
    for (const p of posts.elements || []) {
      const r = await call(`${LI.API()}/rest/socialActions/${encodeURIComponent(p.id)}/comments?count=25`, { headers: LI.headers(cfg) }, 'LinkedIn comments');
      for (const c of r.elements || []) if (c.actor !== me) items.push({ external_id: c.commentUrn || String(c.id), kind: 'comment', author: 'LinkedIn member', author_handle: c.actor, body: c.message?.text, received_at: when(c.created?.time), meta: { object: c.object || p.id } });
    }
    return { items };
  },
  async reply({ cfg, text, item, meta: m }) {
    LI.needConnected(cfg);
    await jpost(`${LI.API()}/rest/socialActions/${encodeURIComponent(item.external_id)}/comments`, LI.headers(cfg), { actor: cfg.author_urn, object: m.object, parentComment: item.external_id, message: { text } }, 'LinkedIn reply');
  },
};

export const CHANNELS = { facebook_page: meta('facebook'), instagram: meta('instagram'), x, mastodon: masto, bluesky: bsky, telegram, linkedin_page: linkedinPage };

// Why an account cannot collect directly, in plain words.
const WHY = {
  linkedin: 'LinkedIn does not let apps read comments or messages on personal profiles. A company Page account can answer comments.',
  discord: 'A Discord webhook can only post. It cannot read messages.',
  sandbox: 'Test account. Add messages in the Inbox to try your flows.',
};
export function channelList(ws) {
  return all('SELECT * FROM accounts WHERE ws=? ORDER BY id', ws).map((a) => {
    const c = CHANNELS[a.adapter];
    return { id: a.id, name: a.name, network: a.network, adapter: a.adapter, mode: c ? 'direct' : a.adapter === 'webhook' ? 'webhook' : 'none', can: c?.can || [], scopes: c?.scopes || [],
      note: c?.note || WHY[a.adapter] || (a.adapter === 'webhook' ? 'Send messages in through your Zapier, Make or n8n flow (address under Settings); replies go back out through this webhook.' : 'PostAcross has no direct connection for this. Use a Webhook account to connect it through Zapier, Make or n8n.'),
      on: !!a.collect, active: !!a.active, checked_at: a.collect_at, error: a.collect_error || '' };
  });
}

export function setCollect(ws, id, on) {
  const a = get('SELECT * FROM accounts WHERE id=? AND ws=?', id, ws);
  if (!a) throw bad('Unknown account.');
  if (on && !CHANNELS[a.adapter]) throw bad('This connection cannot collect comments or messages.');
  // Start from now: earlier comments and messages are left alone.
  run(`UPDATE accounts SET collect=?,collect_since=?,collect_state='{}',collect_error='',collect_at=NULL WHERE id=?`, on ? 1 : 0, on ? now() : null, a.id);
}

const busy = new Set();
export async function collectAccount(id, addItem, config) {
  if (busy.has(id)) return { added: 0, busy: true };
  busy.add(id);
  try {
    const a = get('SELECT * FROM accounts WHERE id=?', id);
    const c = a && CHANNELS[a.adapter];
    if (!c || !a.collect || !a.active) return { added: 0 };
    try {
      const r = await c.collect({ account: a, cfg: config(a), state: jparse(a.collect_state, {}) });
      let added = 0;
      for (const m of r.items.filter((m) => m.external_id && String(m.body || '').trim() && m.received_at >= a.collect_since).sort((p, q) => p.received_at - q.received_at)) {
        const out = await addItem(a.ws, { ...m, account_id: a.id }, { source: 'collected' });
        if (!out.duplicate) added++;
      }
      run('UPDATE accounts SET collect_at=?,collect_state=?,collect_error=? WHERE id=?', now(), JSON.stringify(r.state || {}), (r.warnings || []).join(' ').slice(0, 500), a.id);
      return { added, error: (r.warnings || []).join(' ') };
    } catch (e) {
      const error = String(e.message).slice(0, 300);
      run('UPDATE accounts SET collect_at=?,collect_error=? WHERE id=?', now(), error, a.id);
      return { added: 0, error };
    }
  } finally { busy.delete(id); }
}

// Accounts due for a check. A failing account waits five times as long before trying again.
export const due = () => all('SELECT id, adapter, collect_at, collect_error FROM accounts WHERE collect=1 AND active=1')
  .filter((a) => CHANNELS[a.adapter] && (!a.collect_at || now() - a.collect_at >= CHANNELS[a.adapter].every * (a.collect_error ? 5 : 1))).map((a) => a.id);
