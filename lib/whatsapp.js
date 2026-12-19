// WhatsApp through the WhatsApp Business Platform (Cloud API) with your own Meta app. Not tried against the live service.
// WhatsApp has no public feed to post to, so this is for conversations only: messages arrive through a webhook Meta calls,
// land in the Inbox, can start automations, and are answered through the same API.
// Meta only allows free text within 24 hours of the person's last message; outside it a pre-approved template is needed (see Message templates below).
import './env.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { all, get } from './db.js';
import { safeFetch } from './fetcher.js';
import { open } from './secrets.js';
import { jparse } from './util.js';
// posts.js imports the adapters, so this file reads an account's settings itself.
const accountConfig = (a) => ({ ...jparse(a.config_public, {}), ...jparse(open(a.secret), {}) });

const T = () => process.env.POSTACROSS_ALLOW_PRIVATE === '1';
const GRAPH = () => (T() && process.env.POSTACROSS_META_GRAPH) || 'https://graph.facebook.com';
const ver = (cfg) => (/^v?\d+\.\d+$/.test(cfg.api_version || '') ? '/v' + cfg.api_version.replace(/^v/, '') : '');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

async function call(cfg, path, opts, what) {
  const res = await safeFetch(`${GRAPH()}${ver(cfg)}/${path}`, { ...opts, headers: { authorization: `Bearer ${cfg.wa_token}`, ...(opts?.headers || {}) } }, { timeout: 30000 });
  let b = {};
  try { b = await res.json(); } catch { /* not json */ }
  if (res.ok && !b.error) return b;
  const e = b.error || {};
  if (e.code === 190) throw new Error(`${what}: WhatsApp rejected the access token. Make a new permanent token and save it in Accounts.`);
  if (e.code === 131047 || e.code === 131026) throw new Error('WhatsApp only allows a free-text reply within 24 hours of the person’s last message. Ask them to message you again.');
  throw new Error(`${what} failed (${res.status}) ${e.message || ''}`.trim());
}

// ---------- Message templates ----------
// Templates are written here, approved by Meta, and are the only way to message someone more than 24 hours after they last wrote.
const wabaOf = (cfg) => { if (!/^\d{5,30}$/.test(cfg.waba_id || '')) throw new Error('Add the WhatsApp Business Account ID to this account first (Accounts > Edit).'); return cfg.waba_id; };
const count = (text) => new Set([...String(text || '').matchAll(/\{\{(\d+)\}\}/g)].map((m) => m[1])).size;
const shape = (t) => {
  const part = (type) => (t.components || []).find((c) => c.type === type);
  const body = part('BODY')?.text || '', header = part('HEADER'), buttons = part('BUTTONS')?.buttons || [];
  // Only templates whose single variable part is the body can be sent from here.
  const sendable = t.status === 'APPROVED' && !(header && (header.format !== 'TEXT' || count(header.text))) && !buttons.some((b) => count(b.url) || b.type === 'COPY_CODE' || b.type === 'FLOW');
  return { name: t.name, language: t.language, status: t.status, category: t.category, body, params: count(body), sendable };
};
const cache = new Map();
export async function listTemplates(account, fresh = false) {
  const cfg = accountConfig(account), hit = cache.get(account.id);
  if (!fresh && hit && Date.now() - hit.at < 60000) return hit.list;
  const r = await call(cfg, `${wabaOf(cfg)}/message_templates?${new URLSearchParams({ fields: 'name,language,status,category,components', limit: '200' })}`, {}, 'WhatsApp templates');
  const list = (r.data || []).map(shape).sort((a, b) => a.name.localeCompare(b.name));
  cache.set(account.id, { at: Date.now(), list });
  return list;
}
export async function createTemplate(account, d) {
  const cfg = accountConfig(account);
  const name = String(d.name || '').trim(), language = String(d.language || 'en_US').trim(), category = String(d.category || '').toUpperCase(), body = String(d.body || '').trim();
  if (!/^[a-z0-9_]{1,100}$/.test(name)) throw new Error('The name may only use lowercase letters, numbers and underscores.');
  if (!/^[a-z]{2}(_[A-Z]{2})?$/.test(language)) throw new Error('The language looks like en_US or fr.');
  if (!['MARKETING', 'UTILITY'].includes(category)) throw new Error('Choose Marketing or Utility.');
  if (!body || body.length > 1024) throw new Error('Write the message (up to 1,024 characters).');
  const nums = [...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => +m[1]);
  const n = new Set(nums).size;
  if ([...new Set(nums)].sort((a, b) => a - b).some((v, i) => v !== i + 1)) throw new Error('Number the blanks {{1}}, {{2}}, … in order, with none skipped.');
  if (/^\s*\{\{|\{\{\d+\}\}\s*$/.test(body)) throw new Error('WhatsApp does not allow a blank at the very start or end of the message.');
  const examples = (d.examples || []).map((x) => String(x || '').trim());
  if (examples.length !== n || examples.some((x) => !x)) throw new Error(`Give an example for each of the ${n} blank${n === 1 ? '' : 's'}: Meta reviewers need them.`);
  const r = await call(cfg, `${wabaOf(cfg)}/message_templates`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, language, category, components: [{ type: 'BODY', text: body, ...(n ? { example: { body_text: [examples] } } : {}) }] }) }, 'WhatsApp template');
  cache.delete(account.id);
  return { id: String(r.id || ''), status: r.status || 'PENDING' };
}
export const renderTemplate = (t, params) => t.body.replace(/\{\{(\d+)\}\}/g, (_, i) => params[i - 1] ?? '');
// Sends an approved template. Returns what the person saw, so the Inbox can show it.
export async function sendTemplate(account, to, { name, language, params = [] }) {
  const cfg = accountConfig(account);
  const t = (await listTemplates(account)).find((x) => x.name === name && x.language === language);
  if (!t) throw new Error('That template was not found. Refresh the list.');
  if (!t.sendable) throw new Error(t.status === 'APPROVED' ? 'This template has a picture, link or other variable part that PostAcross cannot fill in yet.' : `This template is ${t.status.toLowerCase()}, not approved.`);
  const values = params.map((x) => String(x ?? '').replace(/\s+/g, ' ').trim());
  if (values.length !== t.params || values.some((x) => !x)) throw new Error(`Fill in all ${t.params} blank${t.params === 1 ? '' : 's'}.`);
  await call(cfg, `${cfg.phone_number_id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
    messaging_product: 'whatsapp', recipient_type: 'individual', to: String(to).replace(/\D/g, ''), type: 'template',
    template: { name, language: { code: language }, ...(t.params ? { components: [{ type: 'body', parameters: values.map((text) => ({ type: 'text', text })) }] } : {}) } }) }, 'WhatsApp template send');
  return { text: renderTemplate(t, values), label: `Template: ${name}` };
}

const send = async (ctx) => {
  const to = String(ctx.to?.handle || '').replace(/\D/g, '');
  if (!to) throw new Error('No WhatsApp number to send to.');
  const r = await call(ctx.cfg, `${ctx.cfg.phone_number_id}/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { body: String(ctx.text).slice(0, 4096), preview_url: false } }),
  }, 'WhatsApp send');
  return { id: String(r.messages?.[0]?.id || '') };
};

export const whatsapp = {
  label: 'WhatsApp Business (messages, your own Meta app)', dm: true, reply: true,
  fields: [
    { k: 'phone_number_id', label: 'Phone number ID', placeholder: 'Meta app > WhatsApp > API Setup' },
    { k: 'wa_token', label: 'Permanent access token', secret: true, placeholder: 'From a system user in Meta Business settings' },
    { k: 'app_secret', label: 'Meta App Secret', secret: true, placeholder: 'App settings > Basic. Used to check messages really come from Meta' },
    { k: 'verify_token', label: 'Verify token (make one up)', secret: true, placeholder: 'Any long random text; paste the same one into Meta' },
    { k: 'waba_id', label: 'WhatsApp Business Account ID (for message templates)', placeholder: 'Meta app > WhatsApp > API Setup. Needed only for templates' },
    { k: 'api_version', label: 'Graph API version (optional)', placeholder: 'leave blank' },
  ],
  help: 'Receives WhatsApp messages in the Inbox, runs your automations and lets you answer. It cannot post to a feed: WhatsApp has none. Free-text replies only work within 24 hours of the person’s last message; after that, send an approved message template.',
  async publish() { throw new Error('WhatsApp has no public feed to post to. Use the Inbox, Automations and Broadcasts instead.'); },
  reply: send, sendDm: send,
  async test(ctx) {
    const r = await call(ctx.cfg, `${ctx.cfg.phone_number_id}?fields=display_phone_number,verified_name`, {}, 'WhatsApp check');
    return `Connected to ${r.verified_name || 'your number'} (${r.display_phone_number || ctx.cfg.phone_number_id}). Now add the webhook in Meta so messages arrive.`;
  },
};

const accounts = () => all(`SELECT * FROM accounts WHERE adapter='whatsapp' AND active=1`);

// Meta calls this once when you save the webhook address: answer with its challenge if the verify token is yours.
export function verify(q) {
  if (q['hub.mode'] !== 'subscribe' || !q['hub.verify_token']) return null;
  return accounts().some((a) => accountConfig(a).verify_token && same(accountConfig(a).verify_token, q['hub.verify_token'])) ? String(q['hub.challenge'] || '') : null;
}

const textOf = (m) => {
  if (m.type === 'text') return m.text?.body || '';
  if (m.type === 'button') return m.button?.text || '';
  if (m.type === 'interactive') return m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '';
  return m.type ? `[${m.type} received. Open WhatsApp to see it.]` : '';
};

// raw is the exact request body: the signature is only valid for those bytes.
export async function receive(raw, signature, addInboxItem) {
  let body;
  try { body = JSON.parse(raw.toString('utf8')); } catch { return { status: 400, error: 'Not JSON' }; }
  let added = 0, refused = 0;
  for (const entry of body.entry || []) for (const ch of entry.changes || []) {
    const v = ch.value || {};
    const phone = v.metadata?.phone_number_id;
    const acc = phone && accounts().find((a) => accountConfig(a).phone_number_id === String(phone));
    if (!acc) continue;
    const cfg = accountConfig(acc);
    const want = 'sha256=' + createHmac('sha256', cfg.app_secret || '').update(raw).digest('hex');
    if (!cfg.app_secret || !same(want, signature || '')) { refused++; continue; }
    for (const m of v.messages || []) {
      const text = textOf(m).trim();
      if (!text) continue;
      const name = (v.contacts || []).find((c) => c.wa_id === m.from)?.profile?.name || m.from;
      const r = await addInboxItem(acc.ws, { account_id: acc.id, kind: 'dm', author: name, author_handle: m.from, body: text, external_id: m.id, received_at: Number(m.timestamp) * 1000 || undefined }, { source: 'whatsapp' });
      if (!r.duplicate) added++;
    }
  }
  return refused && !added ? { status: 401, error: 'Bad signature' } : { status: 200, added };
}

export const hasAccount = () => !!get(`SELECT 1 x FROM accounts WHERE adapter='whatsapp' LIMIT 1`);
