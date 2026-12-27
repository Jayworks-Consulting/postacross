// Publishing adapters. Each takes a context and returns {id, url} or throws.
// Real, token-based direct publishing: Mastodon, Bluesky, Telegram, Discord. Webhook covers Zapier/Make/n8n
// (and so any network they reach). Sandbox posts nowhere. Manual leaves a reminder for a human.
// Networks that need a developer app have their own modules (linkedin.js, meta.js, x.js, social.js).
import './env.js';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { safeFetch } from './fetcher.js';
import { graphemes, urlsIn } from './text.js';
import * as LI from './linkedin.js';
import * as META from './meta.js';
import * as X from './x.js';
import { SOCIAL_ADAPTERS } from './social.js';
import { whatsapp } from './whatsapp.js';
import { SCHEMAS } from './settings.js';

const jsonHeaders = { 'content-type': 'application/json' };
const fail = (msg) => { throw new Error(msg); };

async function ok(res, what) {
  if (res.ok) return res;
  let body = '';
  try { body = (await res.text()).slice(0, 200); } catch { /* ignore */ }
  fail(`${what} failed (${res.status}) ${body}`.trim());
}
const blobOf = (m) => new Blob([readFileSync(m.path)], { type: m.mime || 'application/octet-stream' });
// https only; plain http is accepted solely when tests explicitly allow private addresses.
const httpsOnly = (u, what) => {
  const okScheme = /^https:\/\//i.test(u || '') || (process.env.POSTACROSS_ALLOW_PRIVATE === '1' && /^http:\/\//i.test(u || ''));
  if (!okScheme) fail(`${what} must start with https://`);
  return u.replace(/\/+$/, '');
};

export const ADAPTERS = {
  ...SOCIAL_ADAPTERS,
  whatsapp,
  sandbox: {
    label: 'Sandbox (test mode, posts nowhere)', fields: [], dm: true, reply: true,
    help: 'Safe practice mode. Nothing leaves this computer. Good for trying the app and for demos.',
    async publish({ account }) { return { id: 'sbx_' + Date.now().toString(36), url: `sandbox://${account.network}/${Date.now()}` }; },
    async reply() { return { id: 'sbx_reply' }; },
    async sendDm() { return { id: 'sbx_dm' }; },
    async test() { return 'Sandbox is always ready.'; },
  },
  manual: {
    label: 'Manual (reminder, you post it yourself)', fields: [], manual: true,
    help: 'When a post is due it appears in "Needs you" with the text ready to copy. You mark it posted. Works for every network.',
    async publish() { const e = new Error('manual'); e.manual = true; throw e; },
    async test() { return 'Manual accounts need no connection.'; },
  },
  webhook: {
    label: 'Webhook (Zapier, Make, n8n, your own)', dm: true, reply: true,
    fields: [
      { k: 'url', label: 'Webhook URL', secret: true, placeholder: 'https://hooks.zapier.com/...' },
      { k: 'signing_secret', label: 'Signing secret (optional)', secret: true, placeholder: 'adds an X-PostAcross-Signature header' },
    ],
    help: 'Sends each post as JSON to a URL. Connect it to any network your automation tool supports. See the README for the payload.',
    async send(cfg, payload) {
      const body = JSON.stringify(payload);
      const headers = { ...jsonHeaders };
      if (cfg.signing_secret) headers['x-postacross-signature'] = headers['x-postforge-signature'] /* old name, for receivers already set up */ = 'sha256=' + createHmac('sha256', cfg.signing_secret).update(body).digest('hex');
      const res = await ok(await safeFetch(httpsOnly(cfg.url, 'Webhook URL'), { method: 'POST', headers, body }), 'Webhook');
      let data = {};
      try { data = await res.json(); } catch { /* many hooks return text */ }
      return { id: String(data.id ?? data.external_id ?? ''), url: String(data.url ?? data.external_url ?? '') };
    },
    async publish(ctx) {
      return this.send(ctx.cfg, {
        event: 'post.publish', account: { network: ctx.account.network, name: ctx.account.name, handle: ctx.account.handle },
        text: ctx.text, first_comment: ctx.firstComment || '', media: ctx.media.map((m) => ({ filename: m.filename, mime: m.mime, alt: m.alt, url: m.url })),
        post_id: ctx.postId, sent_at: new Date().toISOString(),
      });
    },
    async reply(ctx) { return this.send(ctx.cfg, { event: 'message.reply', account: pubAcc(ctx.account), to: ctx.to, text: ctx.text }); },
    async sendDm(ctx) { return this.send(ctx.cfg, { event: 'message.dm', account: pubAcc(ctx.account), to: ctx.to, text: ctx.text }); },
    async test(ctx) { await this.send(ctx.cfg, { event: 'ping', account: pubAcc(ctx.account) }); return 'Webhook answered.'; },
  },
  mastodon: {
    label: 'Mastodon (direct)', reply: true,
    fields: [
      { k: 'instance', label: 'Instance address', placeholder: 'https://mastodon.social' },
      { k: 'token', label: 'Access token', secret: true, placeholder: 'Settings > Development > New application (write:statuses, write:media)' },
    ],
    help: 'Posts straight to your Mastodon account with an access token you create on your instance.',
    async publish(ctx, extra = {}) {
      const base = httpsOnly(ctx.cfg.instance, 'Instance address');
      const auth = { authorization: `Bearer ${ctx.cfg.token}` };
      const ids = [];
      for (const m of ctx.media.slice(0, 4)) {
        const fd = new FormData();
        fd.set('file', blobOf(m), m.filename);
        if (m.alt) fd.set('description', m.alt);
        const r = await (await ok(await safeFetch(`${base}/api/v2/media`, { method: 'POST', headers: auth, body: fd }, { timeout: 300000 }), 'Mastodon media upload')).json();
        ids.push(r.id);
      }
      const body = { status: ctx.text, ...(ids.length ? { media_ids: ids } : {}), ...(extra.in_reply_to_id ? { in_reply_to_id: extra.in_reply_to_id } : {}) };
      const r = await (await ok(await safeFetch(`${base}/api/v1/statuses`, { method: 'POST', headers: { ...auth, ...jsonHeaders, 'idempotency-key': `pf-${ctx.postId}-${ctx.account.id}` }, body: JSON.stringify(body) }), 'Mastodon post')).json();
      return { id: String(r.id), url: r.url || '' };
    },
    async reply(ctx) { return this.publish({ ...ctx, media: [], postId: 'r' + Date.now() }, { in_reply_to_id: ctx.to?.external_id }); },
    async test(ctx) {
      const base = httpsOnly(ctx.cfg.instance, 'Instance address');
      const r = await (await ok(await safeFetch(`${base}/api/v1/accounts/verify_credentials`, { headers: { authorization: `Bearer ${ctx.cfg.token}` } }), 'Mastodon check')).json();
      return `Connected as @${r.acct}.`;
    },
  },
  bluesky: {
    label: 'Bluesky (direct)',
    fields: [
      { k: 'identifier', label: 'Handle', placeholder: 'you.bsky.social' },
      { k: 'app_password', label: 'App password', secret: true, placeholder: 'Settings > Privacy > App passwords (not your main password)' },
      { k: 'service', label: 'Server', placeholder: 'https://bsky.social' },
    ],
    help: 'Posts to Bluesky using an app password. Never use your main password.',
    async session(cfg) {
      const svc = httpsOnly(cfg.service || 'https://bsky.social', 'Server');
      const r = await (await ok(await safeFetch(`${svc}/xrpc/com.atproto.server.createSession`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ identifier: cfg.identifier, password: cfg.app_password }) }), 'Bluesky sign-in')).json();
      return { svc, jwt: r.accessJwt, did: r.did, handle: r.handle };
    },
    async publish(ctx) {
      const s = await this.session(ctx.cfg);
      const auth = { authorization: `Bearer ${s.jwt}` };
      if (graphemes(ctx.text) > 300) fail('Bluesky posts are limited to 300 characters.');
      const record = { $type: 'app.bsky.feed.post', text: ctx.text, createdAt: new Date().toISOString() };
      const enc = new TextEncoder();
      const facets = [];
      for (const u of urlsIn(ctx.text)) {
        const startC = ctx.text.indexOf(u);
        const byteStart = enc.encode(ctx.text.slice(0, startC)).length;
        facets.push({ index: { byteStart, byteEnd: byteStart + enc.encode(u).length }, features: [{ $type: 'app.bsky.richtext.facet#link', uri: u }] });
      }
      if (facets.length) record.facets = facets;
      const images = [];
      for (const m of ctx.media.filter((x) => /^image\//.test(x.mime)).slice(0, 4)) {
        const r = await (await ok(await safeFetch(`${s.svc}/xrpc/com.atproto.repo.uploadBlob`, { method: 'POST', headers: { ...auth, 'content-type': m.mime }, body: readFileSync(m.path) }, { timeout: 60000 }), 'Bluesky image upload')).json();
        images.push({ alt: m.alt || '', image: r.blob });
      }
      if (images.length) record.embed = { $type: 'app.bsky.embed.images', images };
      const r = await (await ok(await safeFetch(`${s.svc}/xrpc/com.atproto.repo.createRecord`, { method: 'POST', headers: { ...auth, ...jsonHeaders }, body: JSON.stringify({ repo: s.did, collection: 'app.bsky.feed.post', record }) }), 'Bluesky post')).json();
      const rkey = String(r.uri).split('/').pop();
      return { id: r.uri, url: `https://bsky.app/profile/${s.handle}/post/${rkey}` };
    },
    async test(ctx) { const s = await this.session(ctx.cfg); return `Connected as @${s.handle}.`; },
  },
  linkedin_page: {
    label: 'LinkedIn company Page (direct, needs Community Management API approval)', oauth: 'linkedin',
    fields: [
      { k: 'organization_id', label: 'Page ID (the number in linkedin.com/company/<number>/admin)', placeholder: '12345678' },
      { k: 'client_id', label: 'Client ID (of the app with Community Management API)', placeholder: 'A separate app from the one for your profile' },
      { k: 'client_secret', label: 'Client Secret', secret: true, placeholder: 'From the same app' },
      { k: 'api_version', label: 'API version (optional, YYYYMM)', placeholder: 'leave blank unless LinkedIn retires the default' },
      { k: 'scopes', label: 'Permissions to request (optional)', placeholder: 'default: w_organization_social. Copy from the Auth tab of your app if LinkedIn says a scope is not valid' },
    ],
    help: 'Posts as your company Page. LinkedIn only gives this permission to approved apps, and an app with Community Management API cannot hold other products, so use a separate app from your profile account. You must be an admin of the Page.',
    publish: (ctx) => LI.publish(ctx),
    test: (ctx) => LI.check(ctx.cfg),
  },
  linkedin: {
    label: 'LinkedIn profile (direct, your own developer app)', oauth: 'linkedin',
    fields: [
      { k: 'client_id', label: 'Client ID', placeholder: 'From your LinkedIn developer app > Auth' },
      { k: 'client_secret', label: 'Client Secret', secret: true, placeholder: 'From the same page' },
      { k: 'api_version', label: 'API version (optional, YYYYMM)', placeholder: 'leave blank unless LinkedIn retires the default' },
    ],
    help: 'Posts to your own LinkedIn profile through a developer app you create (products: "Share on LinkedIn" and "Sign In with LinkedIn using OpenID Connect"). To post as a company Page, add the "LinkedIn company Page" type instead; LinkedIn has to approve your app for it first. After saving the keys, press Connect.',
    publish: (ctx) => LI.publish(ctx),
    test: (ctx) => LI.check(ctx.cfg),
  },
  facebook_page: {
    label: 'Facebook Page (direct, your own Meta app)', oauth: 'meta',
    fields: [
      { k: 'app_id', label: 'Meta App ID', placeholder: 'developers.facebook.com > your app > Settings > Basic' },
      { k: 'app_secret', label: 'Meta App Secret', secret: true, placeholder: 'Same page' },
      { k: 'api_version', label: 'Graph API version (optional)', placeholder: 'blank = the version Meta assigned your app, or e.g. 23.0' },
      { k: 'config_id', label: 'Configuration ID (only for "Facebook Login for Business")', placeholder: 'leave blank for ordinary Facebook Login' },
      { k: 'scopes', label: 'Permissions to request (optional)', placeholder: 'blank = the ones this account type needs' },
    ],
    help: 'Posts to a Facebook Page you manage through a Meta developer app you create. Press Connect, then choose the Page.',
    publish: (ctx) => META.publishFacebook(ctx),
    reply: (ctx) => META.commentOn(ctx),
    test: (ctx) => META.check(ctx.cfg, 'facebook'),
  },
  instagram: {
    label: 'Instagram professional account (direct, via a Facebook Page)', oauth: 'meta',
    fields: [
      { k: 'app_id', label: 'Meta App ID', placeholder: 'developers.facebook.com > your app > Settings > Basic' },
      { k: 'app_secret', label: 'Meta App Secret', secret: true, placeholder: 'Same page' },
      { k: 'api_version', label: 'Graph API version (optional)', placeholder: 'blank = the version Meta assigned your app, or e.g. 23.0' },
      { k: 'config_id', label: 'Configuration ID (only for "Facebook Login for Business")', placeholder: 'leave blank for ordinary Facebook Login' },
      { k: 'scopes', label: 'Permissions to request (optional)', placeholder: 'blank = the ones this account type needs' },
    ],
    help: 'Posts to an Instagram Business or Creator account linked to a Facebook Page. Instagram downloads your media from the internet, so a public https address must be set in Settings. JPEG images work best.',
    publish: (ctx) => META.publishInstagram(ctx),
    reply: (ctx) => META.commentOn(ctx, 'instagram'),
    test: (ctx) => META.check(ctx.cfg, 'instagram'),
  },
  x: {
    label: 'X (Twitter) (direct, your own developer app)', oauth: 'x',
    fields: [
      { k: 'client_id', label: 'OAuth 2.0 Client ID', placeholder: 'developer.x.com > your app > Keys and tokens' },
      { k: 'client_secret', label: 'OAuth 2.0 Client Secret', secret: true, placeholder: 'Same page (leave blank only for a public client)' },
    ],
    help: 'Posts to your X account through a developer app you create (set permissions to Read and write). X decides which API plans may post and how many posts you get per month, so check your plan. Text with up to 4 images, or one video.',
    publish: (ctx) => X.publish(ctx),
    reply: (ctx) => X.reply(ctx),
    test: (ctx) => X.check(ctx),
  },
  telegram: {
    label: 'Telegram channel or chat (direct)', dm: true, reply: true,
    fields: [
      { k: 'chat_id', label: 'Chat or channel', placeholder: '@mychannel or -100123456789' },
      { k: 'bot_token', label: 'Bot token', secret: true, placeholder: 'From @BotFather; add the bot as admin of the channel' },
    ],
    help: 'Posts to a Telegram channel or group through a bot you create with @BotFather.',
    api: (cfg, m) => `https://api.telegram.org/bot${cfg.bot_token}/${m}`,
    async publish(ctx, extra = {}) {
      const file = ctx.media.find((m) => /^(image|video)\//.test(m.mime));
      const fits = ctx.text.length <= 1024; // a caption holds less than a message: longer words follow the file
      const say = () => safeFetch(this.api(ctx.cfg, 'sendMessage'), { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ chat_id: ctx.cfg.chat_id, text: ctx.text, ...(extra.reply_to ? { reply_to_message_id: extra.reply_to } : {}) }) });
      let res;
      if (file) {
        const video = /^video\//.test(file.mime);
        const fd = new FormData();
        fd.set('chat_id', ctx.cfg.chat_id); if (fits) fd.set('caption', ctx.text); fd.set(video ? 'video' : 'photo', blobOf(file), file.filename);
        if (extra.reply_to) fd.set('reply_to_message_id', String(extra.reply_to));
        res = await safeFetch(this.api(ctx.cfg, video ? 'sendVideo' : 'sendPhoto'), { method: 'POST', body: fd }, { timeout: 300000 });
      } else res = await say();
      const r = await (await ok(res, 'Telegram')).json();
      if (file && !fits) await ok(await say(), 'Telegram text');
      const id = r.result?.message_id;
      const handle = String(ctx.cfg.chat_id).replace(/^@/, '');
      return { id: String(id), url: /^[A-Za-z]/.test(handle) ? `https://t.me/${handle}/${id}` : '' };
    },
    async reply(ctx) { return this.publish({ ...ctx, media: [] }, { reply_to: ctx.to?.external_id }); },
    async sendDm(ctx) {
      // Without an address it would fall back to the public channel.
      if (!ctx.to?.handle) fail('There is no Telegram address for this person.');
      return this.publish({ ...ctx, cfg: { ...ctx.cfg, chat_id: ctx.to.handle }, media: [] });
    },
    async test(ctx) {
      const r = await (await ok(await safeFetch(this.api(ctx.cfg, 'getMe')), 'Telegram check')).json();
      return `Bot @${r.result?.username} is ready.`;
    },
  },
  discord: {
    label: 'Discord channel (webhook, direct)',
    fields: [{ k: 'webhook_url', label: 'Channel webhook URL', secret: true, placeholder: 'Channel settings > Integrations > Webhooks' }],
    help: 'Posts to a Discord channel through a webhook you create in the channel settings.',
    async publish(ctx) {
      const url = httpsOnly(ctx.cfg.webhook_url, 'Webhook URL') + '?wait=true';
      const media = ctx.media.slice(0, 4);
      let res;
      if (media.length) {
        const fd = new FormData();
        fd.set('payload_json', JSON.stringify({ content: ctx.text.slice(0, 2000) }));
        media.forEach((m, i) => fd.set(`files[${i}]`, blobOf(m), m.filename));
        res = await safeFetch(url, { method: 'POST', body: fd }, { timeout: 300000 });
      } else res = await safeFetch(url, { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ content: ctx.text.slice(0, 2000) }) });
      const r = await (await ok(res, 'Discord')).json();
      return { id: String(r.id || ''), url: '' };
    },
    async test(ctx) { const r = await (await ok(await safeFetch(httpsOnly(ctx.cfg.webhook_url, 'Webhook URL')), 'Discord check')).json(); return `Webhook for "${r.name}" is ready.`; },
  },
};

const pubAcc = (a) => ({ network: a.network, name: a.name, handle: a.handle });

// What each connection can carry: [most pictures, video]. 'alone' means a video cannot sit beside pictures.
// Anything over this used to be left out without a word, so it is refused instead.
const FILES = {
  telegram: [1, 'alone'], discord: [4, 'yes'], mastodon: [4, 'yes'], bluesky: [4, 'no'], x: [4, 'alone'], linkedin: [9, 'alone'], linkedin_page: [9, 'alone'],
  facebook_page: [10, 'alone'], google_business: [1, 'no'],
};
export function mediaProblem(adapter, media) {
  const rule = FILES[adapter];
  if (!rule) return '';
  const [most, video] = rule, name = ADAPTERS[adapter].label.replace(/ \(.*/, ''), videos = media.filter((m) => /^video\//.test(m.mime)).length;
  if (videos && video === 'no') return `${name} cannot take a video from here. Remove it, or post that one by hand.`;
  if (videos && video === 'alone' && media.length > 1) return `${name} takes one video on its own. Remove the other files.`;
  if (media.length > most) return `${name} takes ${most === 1 ? 'one file' : `up to ${most} files`} per post here. Remove ${media.length - most}.`;
  return '';
}

// Public description for the UI (never includes values).
export const adapterInfo = () => Object.fromEntries(Object.entries(ADAPTERS).map(([k, a]) => [k, {
  label: a.label, help: a.help || '', fields: a.fields, settings: SCHEMAS[k] || [], oauth: a.oauth || '', dm: !!a.dm, reply: !!a.reply, manual: !!a.manual,
}]));
