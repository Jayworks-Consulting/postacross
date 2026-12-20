// The public API (/public/v1) and the AI-assistant connection (/mcp, the Model Context Protocol over HTTP).
// Both call the same few operations, so a scripted call and an assistant behave identically.
// Safety: a key has one of three access levels (see apikeys.js); an assistant should default to drafts; posting "now"
// is not offered here; a workspace that needs approval still routes scheduled posts through approval.
import { get, all, run, audit } from './db.js';
import { adapterInfo } from './adapters.js';
import { NETWORKS } from './networks.js';
import * as P from './posts.js';
import { publicAccount } from './api.js';
import { authenticate, limit, canDraft, canWrite } from './apikeys.js';
import { storeMedia, readBody } from './media.js';
import { HttpError, bad, notFound, now, zonedToEpoch } from './util.js';

const EDITABLE = ['draft', 'scheduled', 'pending_approval', 'approved', 'rejected', 'failed'];
const MODES = ['draft', 'queue', 'schedule', 'approval'];

// "2026-12-25T09:00" is read in the workspace's time zone; with a Z or an offset it is exact; a number is epoch ms.
export function parseWhen(v, tz) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'number' || /^\d{12,14}$/.test(String(v))) return +v;
  const s = String(v).trim();
  const local = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?$/.exec(s);
  if (local) return zonedToEpoch(+local[1], +local[2], +local[3], +local[4], +local[5], tz);
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw bad('The time could not be read. Use 2026-12-25T09:00 (your workspace time zone) or add Z or an offset.');
  return t;
}
const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

const slimPost = (p) => ({
  id: p.id, status: p.status, title: p.title, body: p.body, media: p.media, first_comment: p.first_comment, link: p.link,
  scheduled_at: iso(p.scheduled_at), published_at: iso(p.published_at),
  targets: p.targets.map((t) => ({ account_id: t.account_id, account: t.account_name, network: t.network, status: t.status, text: t.body_override || null, settings: t.settings, url: t.external_url || null, error: t.error || null })),
});

// ---------- operations ----------
const ops = {
  list_accounts(ws) {
    const info = adapterInfo();
    return all('SELECT * FROM accounts WHERE ws=? AND active=1 ORDER BY name', ws).map(publicAccount).map((a) => ({
      id: a.id, name: a.name, network: a.network, handle: a.handle, ready: a.ready,
      can_post: !NETWORKS[a.network]?.messaging,
      posting_method: a.adapter, character_limit: NETWORKS[a.network]?.limit ?? null, needs_media: !!NETWORKS[a.network]?.needsMedia,
      settings: info[a.adapter]?.settings || [],
    }));
  },
  list_posts(ws, a) {
    const q = { limit: Math.min(+a.limit || 50, 200), order: a.order === 'desc' ? 'desc' : 'asc' };
    if (a.status) q.status = String(a.status);
    if (a.account_id) q.account_id = +a.account_id;
    const tz = P.wsRow(ws).tz;
    if (a.from) q.from = parseWhen(a.from, tz);
    if (a.to) q.to = parseWhen(a.to, tz);
    return P.listPosts(ws, q).map(slimPost);
  },
  get_post(ws, a) {
    const p = P.getPost(+a.id);
    if (!p || p.ws !== ws) throw notFound('Post not found');
    return slimPost(p);
  },
  list_media(ws, a) {
    return all('SELECT id,filename,mime,size,alt,created_at FROM media WHERE ws=? ORDER BY id DESC LIMIT ?', ws, Math.min(+a.limit || 50, 200)).map((m) => ({ ...m, created_at: iso(m.created_at) }));
  },
  create_post(ws, a, key) {
    const mode = a.mode || 'draft';
    if (!MODES.includes(mode)) throw bad(`mode must be one of: ${MODES.join(', ')}.`);
    if (mode !== 'draft' && !canWrite(key)) throw new HttpError(403, 'This key can only save drafts. Make a key with write access to schedule posts.');
    if (!canDraft(key)) throw new HttpError(403, 'This key is read-only.');
    const ids = [...new Set((Array.isArray(a.accounts) ? a.accounts : []).map(Number).filter(Boolean))];
    if (!ids.length) throw bad('accounts must list at least one account id (see list_accounts).');
    for (const m of a.media || []) if (!get('SELECT 1 x FROM media WHERE id=? AND ws=?', +m, ws)) throw bad(`Media ${m} was not found. Upload it first.`);
    const tz = P.wsRow(ws).tz;
    const when = parseWhen(a.scheduled_at, tz);
    if (mode === 'schedule' && !when) throw bad('scheduled_at is needed to schedule a post.');
    if (mode !== 'draft' && !limit(key.id, 'create', 60, 3600000)) throw new HttpError(429, 'Too many posts created in the last hour for this key.');
    const targets = ids.map((id) => ({ account_id: id, body_override: String(a.overrides?.[id] || ''), settings: a.settings?.[id] || {} }));
    // The key acts as an editor: workspaces that need approval keep that rule.
    const out = P.savePost(ws, { id: null, role: 'editor' }, {
      mode, body: String(a.body ?? ''), title: a.title, media: a.media || [], first_comment: a.first_comment, link: a.link, targets, scheduled_at: when,
    });
    audit(ws, null, 'api.post', `key:${key.name} ${mode} ${out.map((p) => '#' + p.id).join(',')}`);
    return out.map(slimPost);
  },
  reschedule_post(ws, a, key) {
    if (!canDraft(key)) throw new HttpError(403, 'This key is read-only.');
    const p = get('SELECT * FROM posts WHERE id=? AND ws=?', +a.id, ws);
    if (!p) throw notFound('Post not found');
    if (p.status !== 'draft' && !canWrite(key)) throw new HttpError(403, 'This key can only change drafts.');
    if (!['draft', 'scheduled', 'pending_approval', 'approved', 'rejected'].includes(p.status)) throw bad('This post can no longer be moved.');
    const at = parseWhen(a.scheduled_at, P.wsRow(ws).tz);
    if (!at || at < now() - 60000) throw bad('Pick a time in the future.');
    P.assertIdle(p.id);
    run('UPDATE posts SET scheduled_at=?,status=?,updated_at=? WHERE id=?', at, p.status === 'approved' ? 'scheduled' : p.status, now(), p.id);
    audit(ws, null, 'api.reschedule', `key:${key.name} #${p.id}`);
    return slimPost(P.getPost(p.id));
  },
  delete_post(ws, a, key) {
    if (!canDraft(key)) throw new HttpError(403, 'This key is read-only.');
    const p = get('SELECT * FROM posts WHERE id=? AND ws=?', +a.id, ws);
    if (!p) throw notFound('Post not found');
    if (p.status !== 'draft' && !canWrite(key)) throw new HttpError(403, 'This key can only delete drafts.');
    if (!EDITABLE.includes(p.status)) throw bad('A post that is publishing or published cannot be deleted here.');
    P.deletePost(ws, p.id);
    audit(ws, null, 'api.delete', `key:${key.name} #${p.id}`);
    return { deleted: p.id };
  },
};

// ---------- shared plumbing ----------
const needKey = (req, res, json) => {
  const key = authenticate(req);
  if (!key) { json(res, 401, { error: 'A valid API key is needed. Send it as "Authorization: Bearer pf_…".' }, { 'www-authenticate': 'Bearer realm="PostAcross"' }); return null; }
  if (!limit(key.id, 'req', 120, 60000)) { json(res, 429, { error: 'Too many requests. Wait a minute.' }); return null; }
  return key;
};

// ---------- REST ----------
export async function handlePublic(req, res, url, { json }) {
  const key = needKey(req, res, json);
  if (!key) return;
  const p = url.pathname.replace(/\/+$/, '') || '/', ws = key.ws;
  const q = Object.fromEntries(url.searchParams);
  let m;
  try {
    if (req.method === 'GET' && p === '/public/v1') return json(res, 200, { name: 'PostAcross public API', version: 1, access: key.scope, endpoints: ['GET /accounts', 'GET /posts', 'GET /posts/:id', 'POST /posts', 'PUT /posts/:id/reschedule', 'DELETE /posts/:id', 'GET /media', 'POST /media'] });
    if (req.method === 'GET' && p === '/public/v1/accounts') return json(res, 200, ops.list_accounts(ws));
    if (req.method === 'GET' && p === '/public/v1/posts') return json(res, 200, ops.list_posts(ws, q));
    if (req.method === 'GET' && (m = /^\/public\/v1\/posts\/(\d+)$/.exec(p))) return json(res, 200, ops.get_post(ws, { id: m[1] }));
    if (req.method === 'GET' && p === '/public/v1/media') return json(res, 200, ops.list_media(ws, q));
    if (req.method === 'POST' && p === '/public/v1/media') {
      if (!canDraft(key)) throw new HttpError(403, 'This key is read-only.');
      const id = await storeMedia(ws, req.headers['x-filename'], req);
      return json(res, 200, ops.list_media(ws, { limit: 1 }).find((x) => x.id === id));
    }
    const body = ['POST', 'PUT'].includes(req.method) ? await readJsonBody(req) : {};
    if (req.method === 'POST' && p === '/public/v1/posts') return json(res, 200, ops.create_post(ws, body, key));
    if (req.method === 'PUT' && (m = /^\/public\/v1\/posts\/(\d+)\/reschedule$/.exec(p))) return json(res, 200, ops.reschedule_post(ws, { id: m[1], scheduled_at: body.scheduled_at }, key));
    if (req.method === 'DELETE' && (m = /^\/public\/v1\/posts\/(\d+)$/.exec(p))) return json(res, 200, ops.delete_post(ws, { id: m[1] }, key));
    return json(res, 404, { error: 'Unknown endpoint.' });
  } catch (e) {
    if (e instanceof HttpError) return json(res, e.status, { error: e.message });
    throw e;
  }
}
async function readJsonBody(req) {
  const buf = await readBody(req, 1e6);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw bad('That was not valid JSON.'); }
}

// ---------- MCP ----------
const str = (description) => ({ type: 'string', description });
const TOOLS = [
  { name: 'list_accounts', description: 'List the social accounts you can post to, with each one’s id, network, character limit and the extra per-post settings it accepts (for example a Pinterest board or YouTube visibility). Call this first.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true }, scope: 'read' },
  { name: 'list_posts', description: 'List posts, oldest first. Optional filters: status (draft, scheduled, pending_approval, published, failed, manual_due; comma separated), account_id, from and to (ISO times), limit.', inputSchema: { type: 'object', properties: { status: str('e.g. scheduled,draft'), account_id: { type: 'integer' }, from: str('ISO time'), to: str('ISO time'), limit: { type: 'integer' }, order: str('asc or desc') } }, annotations: { readOnlyHint: true }, scope: 'read' },
  { name: 'get_post', description: 'Get one post with the status and any error for each account.', inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] }, annotations: { readOnlyHint: true }, scope: 'read' },
  { name: 'list_media', description: 'List uploaded pictures and videos by id. Media ids are attached to posts.', inputSchema: { type: 'object', properties: { limit: { type: 'integer' } } }, annotations: { readOnlyHint: true }, scope: 'read' },
  { name: 'create_post', description: 'Create a post for one or more accounts. It defaults to a DRAFT that a person reviews in PostAcross. Only use mode "schedule" or "queue" when the person has clearly asked you to schedule it. scheduled_at like 2026-12-25T09:00 means the workspace time zone. Respect each account’s character_limit and needs_media from list_accounts. Posting immediately is not available.',
    inputSchema: { type: 'object', properties: { body: str('The post text'), accounts: { type: 'array', items: { type: 'integer' }, description: 'Account ids from list_accounts' }, mode: str('draft (default), schedule, queue (next free slot) or approval'), scheduled_at: str('Needed for schedule'), title: str('Optional title'), media: { type: 'array', items: { type: 'integer' }, description: 'Media ids' }, first_comment: str('Optional'), link: str('Optional link to add'), overrides: { type: 'object', description: 'Per-account text, keyed by account id' }, settings: { type: 'object', description: 'Per-account settings keyed by account id, e.g. {"12":{"privacy":"unlisted"}}' } }, required: ['body', 'accounts'] }, annotations: { destructiveHint: false }, scope: 'draft' },
  { name: 'reschedule_post', description: 'Move a draft or scheduled post to a new time.', inputSchema: { type: 'object', properties: { id: { type: 'integer' }, scheduled_at: str('ISO time') }, required: ['id', 'scheduled_at'] }, annotations: { destructiveHint: false }, scope: 'draft' },
  { name: 'delete_post', description: 'Delete a post that has not been published. Ask the person first.', inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] }, annotations: { destructiveHint: true }, scope: 'draft' },
];
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

export async function handleMcp(req, res, url, { json, send, hostOk }) {
  // Browsers send an Origin header; refuse pages from other sites (DNS-rebinding protection).
  const origin = req.headers.origin;
  if (origin) { let h = ''; try { h = new URL(origin).host; } catch { /* refused below */ } if (!h || !hostOk(h)) return json(res, 403, { error: 'Origin not allowed.' }); }
  if (req.method !== 'POST') return send(res, 405, 'Use POST', { allow: 'POST' });
  const key = needKey(req, res, json);
  if (!key) return;
  let msg;
  try { msg = JSON.parse((await readBody(req, 1e6)).toString('utf8')); } catch { return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  const one = async (m) => {
    if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return { jsonrpc: '2.0', id: m?.id ?? null, error: { code: -32600, message: 'Invalid request' } };
    if (m.id === undefined) return null; // notification
    const ok = (result) => ({ jsonrpc: '2.0', id: m.id, result });
    const err = (code, message) => ({ jsonrpc: '2.0', id: m.id, error: { code, message } });
    if (m.method === 'initialize') {
      const want = m.params?.protocolVersion;
      return ok({ protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[0], capabilities: { tools: {} }, serverInfo: { name: 'postacross', version: '1.0.0' },
        instructions: `PostAcross social media manager. This key has ${key.scope} access. Look at the accounts first. Save drafts unless the person asks you to schedule, and never promise reach or results.` });
    }
    if (m.method === 'ping') return ok({});
    if (m.method === 'tools/list') return ok({ tools: TOOLS.map(({ scope, ...t }) => t) });
    if (m.method === 'tools/call') {
      const tool = TOOLS.find((t) => t.name === m.params?.name);
      if (!tool) return err(-32602, 'Unknown tool');
      try {
        const data = ops[tool.name](key.ws, m.params?.arguments || {}, key);
        return ok({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
      } catch (e) {
        if (e instanceof HttpError) return ok({ isError: true, content: [{ type: 'text', text: e.message }] });
        return ok({ isError: true, content: [{ type: 'text', text: 'Something went wrong on the PostAcross side.' }] });
      }
    }
    return err(-32601, 'Method not found');
  };
  if (Array.isArray(msg)) {
    if (msg.length > 20) return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Send at most 20 requests at a time.' } });
    const out = (await Promise.all(msg.map(one))).filter(Boolean);
    return out.length ? json(res, 200, out) : send(res, 202, '');
  }
  const r = await one(msg);
  return r ? json(res, 200, r) : send(res, 202, '');
}

export { ops, TOOLS };
