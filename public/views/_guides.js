// Connection guides and error help for the Accounts screen. The advice here comes from connecting real accounts:
// keep each step short, give the exact text to copy, and say what "done" looks like.
import { h, state, modal, copy, icon, field } from '../ui.js';

export const origin = () => (state.ws.public_base_url || 'http://localhost:' + state.boot.port).replace(/\/+$/, '');
export const callback = (provider) => `${origin()}/oauth/${provider}/callback`;
export const copyRow = (label, value) => h('div', { class: 'copy-block' }, h('div', { class: 'small muted' }, label), h('div', { class: 'copy-row' }, h('input', { type: 'text', readonly: true, value, 'aria-label': label, onfocus: (e) => e.target.select() }), h('button', { class: 'btn', onclick: () => copy(value) }, 'Copy')));
const site = (href, text) => h('a', { class: 'btn sm', href: 'https://' + href, target: '_blank', rel: 'noopener' }, text || 'Open ' + href.split('/')[0], icon('arrow', 14));

// The exact permission names, used both to copy and to read.
export const PERMS = {
  facebook_page: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'business_management'],
  instagram: ['pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_content_publish', 'business_management'],
};
export const permChips = (adapter, extra = []) => h('div', { class: 'perms' }, [...new Set([...PERMS[adapter], ...extra])].map((p) => h('button', { class: 'perm', title: 'Copy', onclick: () => copy(p) }, h('code', p), icon('file', 13))));

// A checklist that remembers what you have ticked, so you can leave for a developer site and come back.
function checklist(key, items) {
  const store = `pf_guide_${key}`;
  let done = []; try { done = JSON.parse(localStorage.getItem(store) || '[]'); } catch { /* ignore */ }
  const count = h('span', { class: 'small muted' });
  const show = () => { count.textContent = `${done.length} of ${items.length} done`; };
  const list = h('ol', { class: 'guide-steps' }, items.map(([title, ...body], i) => {
    const li = h('li', { class: done.includes(i) ? 'done' : '' },
      h('label', { class: 'guide-title' }, h('input', { type: 'checkbox', checked: done.includes(i), onchange: (e) => { done = e.target.checked ? [...done, i] : done.filter((x) => x !== i); li.classList.toggle('done', e.target.checked); try { localStorage.setItem(store, JSON.stringify(done)); } catch { /* ignore */ } show(); } }), h('b', `${i + 1}. ${title}`)),
      h('div', { class: 'guide-body' }, ...body));
    return li;
  }));
  show();
  return h('div', {}, h('div', { class: 'row between' }, h('b', 'Set-up steps'), count), list);
}
const p = (...t) => h('p', {}, ...t);

function metaGuide(adapter) {
  const ig = adapter === 'instagram';
  return checklist(adapter, [
    ['Create your Meta app', p('Create an app (or open the one you have). Note its App ID: you must use the same app in every step below.'), site('developers.facebook.com/apps')],
    ['Add the permissions to the app', p('In the app, add the use case ', h('b', '“Manage everything on your Page”'), ', press ', h('b', 'Customize'), ', then ', h('b', 'Add'), ' next to pages_read_engagement and pages_manage_posts.'),
      ig ? p('Also add the use case ', h('b', '“Manage messaging and content on Instagram”'), ', choose ', h('b', '“API setup with Facebook Login”'), ' (not Instagram Login), and add instagram_basic and instagram_content_publish.') : null,
      p('Do not add pages_manage_engagement: it needs another permission (pages_read_user_content) and causes “Invalid Scopes”. Posting does not need it.')],
    ...(ig ? [['Check your Instagram', p('It must be a Business or Creator account, linked to your Facebook Page. PostAcross also needs a public https address so Instagram can fetch your images.')]] : []),
    ['Copy the App ID and App Secret', p('In the app: Settings > Basic. Paste both into the boxes below.')],
  ]);
}

const GUIDES = {
  facebook_page: () => metaGuide('facebook_page'),
  instagram: () => metaGuide('instagram'),
  linkedin: () => checklist('linkedin', [
    ['Create a LinkedIn app', p('It asks for a LinkedIn Page to attach to; any Page you manage will do. Use an app for your profile only, not the one with Community Management API.'), site('linkedin.com/developers/apps')],
    ['Add two products', p('On the ', h('b', 'Products'), ' tab add ', h('b', '“Share on LinkedIn”'), ' and ', h('b', '“Sign In with LinkedIn using OpenID Connect”'), '. Without both, LinkedIn says the permission scope is not valid.')],
    ['Add the redirect address', p('On the ', h('b', 'Auth'), ' tab, under “Authorized redirect URLs”, add this exactly. No slash at the end.'), copyRow('Redirect address', callback('linkedin'))],
    ['Copy the Client ID and Secret', p('Also on the Auth tab. Paste both into the boxes below.')],
  ]),
  linkedin_page: () => checklist('linkedin_page', [
    ['Create a second LinkedIn app', p('It must be separate from your profile app: Community Management API cannot share an app with other products. Attach it to the company Page.'), site('linkedin.com/developers/apps')],
    ['Verify the app', p('On the ', h('b', 'Settings'), ' tab press the verify link and have a Super admin of the Page approve it. Reviews often stall without this.')],
    ['Request Community Management API', p('On the ', h('b', 'Products'), ' tab request it and fill in the form. Wait until it says approved. “Review in progress” means PostAcross cannot connect yet; this can take days or weeks.')],
    ['Add the redirect address', p('On the ', h('b', 'Auth'), ' tab add this exactly. The permission list there cannot be edited: it shows what LinkedIn has granted, and should include w_organization_social.'), copyRow('Redirect address', callback('linkedin'))],
    ['Find the Page ID', p('Open your Page as admin. The number in linkedin.com/company/<number>/admin is the ID. You must be a Super admin or Content admin.')],
  ]),
  x: () => checklist('x', [
    ['Create an X app', p('In the developer portal create a project and an app.'), site('developer.x.com/en/portal/dashboard', 'Open the X developer portal')],
    ['Turn on sign-in', p('Open the app’s ', h('b', 'User authentication settings'), '. Choose ', h('b', 'OAuth 2.0'), ', permissions ', h('b', '“Read and write”'), ', type ', h('b', '“Web App / confidential client”'), '.')],
    ['Add the callback address', p('Paste this as the Callback URI. The Website URL can be any address you own.'), copyRow('Callback address', callback('x'))],
    ['Copy the OAuth 2.0 Client ID and Secret', p('Under Keys and tokens. Use the OAuth 2.0 pair, not the “API Key”. Paste both below.')],
    ['Check your plan', p('Your X API plan decides whether posting is allowed and how many posts a month you get. If it is Read only, change it and then reconnect.')],
  ]),
  threads: () => checklist('threads', [
    ['Set a public address', p('Threads only allows https addresses. Add yours under Settings > Publishing.')],
    ['Create a Meta app for Threads', p('Choose the ', h('b', 'Threads'), ' use case, with threads_basic and threads_content_publish. Use the Threads App ID and Secret, not the Facebook ones.'), site('developers.facebook.com/apps')],
    ['Add the redirect address', p('In the Threads use case settings, add this exactly.'), copyRow('Redirect address', callback('threads'))],
    ['Make yourself a tester', p('App roles > Roles > Add People > Threads Tester. Then accept in Threads: Settings > Website permissions.')],
  ]),
  pinterest: () => checklist('pinterest', [
    ['Create a Pinterest app', p('Use a business account and request API access.'), site('developers.pinterest.com/apps')],
    ['Add the redirect address', p('Add this to the app’s redirect links.'), copyRow('Redirect address', callback('pinterest'))],
    ['Copy the App ID and secret', p('Paste both below.')],
    ['Know the trial limit', p('New apps start with trial access, which may limit what gets published. Check your first pin while signed out, and apply for standard access if it is not visible.')],
  ]),
  youtube: () => checklist('youtube', [
    ['Create a Google Cloud project', p('Enable ', h('b', 'YouTube Data API v3'), '.'), site('console.cloud.google.com')],
    ['Set up the consent screen', p('Choose External and add yourself. Then set the status to ', h('b', '“In production”'), ': while it says “Testing”, Google signs you out every 7 days.')],
    ['Create an OAuth client', p('Type ', h('b', '“Web application”'), '. Add this as an authorised redirect URI.'), copyRow('Redirect address', callback('youtube'))],
    ['Copy the Client ID and Secret', p('Paste both below, and answer the “made for kids” question.')],
  ]),
  google_business: () => checklist('google_business', [
    ['Ask Google for access first', p('Your Business Profile must be verified, at least 60 days old, and list a website. Send Google’s “Application for Basic API Access” with your project number. Until it is approved nothing here works.'), site('support.google.com/business/contact/api_default', 'Open the request form')],
    ['Enable the APIs', p('After approval enable Google My Business API, My Business Account Management API and My Business Business Information API.'), site('console.cloud.google.com')],
    ['Create an OAuth client', p('Type “Web application”, with this redirect URI.'), copyRow('Redirect address', callback('google'))],
    ['Copy the Client ID and Secret', p('Paste both below.')],
  ]),
  tiktok: () => checklist('tiktok', [
    ['Set a public address', p('TikTok only allows https addresses. Add yours under Settings > Publishing.')],
    ['Create a TikTok developer app', p('Add the products ', h('b', 'Login Kit'), ' and ', h('b', 'Content Posting API'), ', with the scopes user.info.basic and video.upload. TikTok may need to review the app.'), site('developers.tiktok.com/apps')],
    ['Add the redirect address', p('In Login Kit, add this exactly.'), copyRow('Redirect address', callback('tiktok'))],
    ['Copy the Client key and secret', p('Paste both below.')],
  ]),
  whatsapp: () => checklist('whatsapp', [
    ['Set a public address', p('Meta sends each message to PostAcross, so it must be reachable on the internet over https. Add it under Settings > Publishing, and set a password.')],
    ['Add WhatsApp to a Meta app', p('Create a Business app (or open yours) and add the ', h('b', 'WhatsApp'), ' product. Under ', h('b', 'API Setup'), ' note the Phone number ID.'), site('developers.facebook.com/apps')],
    ['Make a permanent token', p('A temporary token stops after 24 hours. In Meta Business settings create a ', h('b', 'System user'), ', give it the WhatsApp account, and generate a token with ', h('b', 'whatsapp_business_messaging'), ' and ', h('b', 'whatsapp_business_management'), '.')],
    ['Copy the App Secret', p('App settings > Basic. PostAcross uses it to reject messages that did not come from Meta.')],
    ['Save the details below, then add the webhook', p('In the app: WhatsApp > Configuration > Webhook. Paste this address and your verify token, press Verify, then subscribe to ', h('b', 'messages'), '.'), copyRow('Callback URL', `${origin()}/webhooks/whatsapp`)],
    ['Know the 24-hour rule', p('You can answer freely for 24 hours after someone messages you. After that WhatsApp needs an approved message template. Write them from the account’s ⋯ menu > Message templates; for that, also paste your WhatsApp Business Account ID (API Setup) in the box below.')],
  ]),
  mastodon: () => checklist('mastodon', [['Create an application', p('On your Mastodon site: Preferences > Development > New application.')], ['Give it permission', p('Tick write:statuses and write:media, save, then copy the access token below.')]]),
  bluesky: () => checklist('bluesky', [['Create an app password', p('In Bluesky: Settings > Privacy and security > App passwords. Never use your main password.')]]),
  telegram: () => checklist('telegram', [['Create a bot', p('Message @BotFather, send /newbot, and copy the token it gives you.')], ['Add the bot to your channel', p('Make it an administrator. Then enter the channel name (like @mychannel) or its numeric ID.')]]),
  discord: () => checklist('discord', [['Create a webhook', p('Channel settings > Integrations > Webhooks. Copy its address below.')]]),
  manual: () => p('Nothing to set up. When a post is due it appears under “Needs you” with the text ready to copy.'),
  sandbox: () => p('Nothing to set up. Posts go nowhere, so it is safe for practice.'),
  webhook: () => h('div', {}, checklist('webhook', [['Create a webhook trigger', p('In Zapier, Make or n8n, create a “webhook” trigger and copy its address below.')], ['Add the posting step', p('Post to your network using the fields PostAcross sends.')]]),
    h('details', { class: 'guide' }, h('summary', {}, 'What PostAcross sends'), h('pre', { class: 'code' }, 'POST <your url>\n{\n  "event": "post.publish",\n  "account": { "network": "linkedin", "name": "Acme", "handle": "acme" },\n  "text": "Final text with tracking tags",\n  "media": [{ "filename": "a.jpg", "mime": "image/jpeg", "alt": "", "url": "<public address>/media/12/a.jpg" }],\n  "post_id": 42\n}'))),
};
export const guide = (adapter) => GUIDES[adapter]?.() || null;

// What to have ready, and roughly how long it takes.
export const NEEDS = {
  facebook_page: 'About 10 minutes. You need to be an admin of the Facebook Page.',
  instagram: 'About 15 minutes. You need a Business or Creator Instagram linked to a Facebook Page, and a public https address.',
  linkedin: 'About 10 minutes. You need a LinkedIn Page to attach the developer app to.',
  linkedin_page: '10 minutes of work, then days or weeks waiting for LinkedIn’s approval.',
  x: 'About 10 minutes. You need an X API plan that allows posting.',
  threads: 'About 15 minutes. You need a public https address.', pinterest: 'About 15 minutes, plus Pinterest’s approval of your app.', youtube: 'About 15 minutes.',
  google_business: 'Google must approve access first, which can take days or weeks.', tiktok: 'About 20 minutes, plus any TikTok review. You need a public https address.',
  whatsapp: 'About 25 minutes. You need a WhatsApp Business number on Meta’s platform and a public https address.',
  mastodon: '2 minutes.', bluesky: '2 minutes.', telegram: '3 minutes.', discord: '1 minute.',
};

// ---------- error help: every entry answers "what does this mean, and what do I do" ----------
export const PROBLEMS = [
  [/invalid scopes?/i, 'Facebook says “Invalid Scopes”', ['The Meta app does not have the named permission added. Add it under Use cases > Customize > Add.', 'If it names pages_read_user_content, remove pages_manage_engagement from your list: it pulls that one in.', 'Check you are editing the same app whose App ID you pasted.']],
  [/sorry, something went wrong|content isn.t available|sign.?in screen fails/i, 'Facebook shows “Sorry, something went wrong”', ['Skip the sign-in window: use “Paste access token” from the account’s ⋯ menu. This is the reliable route.', 'If you use Facebook Login for Business, its Configuration must be “User access token” and include pages_manage_posts and pages_read_engagement.']],
  [/no pages/i, 'Meta returned no Pages', ['Generate the token again with business_management included (needed when a business portfolio owns the Page).', 'On Facebook’s screen make sure your Page is ticked; choose “Edit access” if it skips past.', 'In Graph API Explorer run me/accounts?fields=id,name. Your Page should be listed before you paste the token.']],
  [/permission scope is not valid|unauthorized_scope|invalid_scope/i, 'LinkedIn says the permission scope is not valid', ['Profile: the app needs both “Share on LinkedIn” and “Sign In with LinkedIn using OpenID Connect”.', 'Company Page: Community Management API must be approved, not “Review in progress”. Check the account type is “company Page”.', 'The scope list on LinkedIn’s Auth tab cannot be edited; it only shows what was granted.']],
  [/redirect/i, 'Redirect or callback address error', ['The developer app must list the address exactly as PostAcross shows it: same http or https, same host and port, no slash at the end.', 'On this computer use http://localhost, not 127.0.0.1.', 'If you set a public address in Settings, the app must list that address instead.']],
  [/client.?secret|invalid_client|validating application/i, 'The ID or secret was refused', ['Copy the secret again, with no spaces, from the same app as the ID.', 'For X use the OAuth 2.0 Client ID and Secret, not the API Key.']],
  [/public (https )?address|fetches your image/i, 'A public address is needed', ['Instagram downloads your images from the internet, so localhost cannot work.', 'Add a public hostname for localhost:3611 to a Cloudflare tunnel, set a password, then enter the https address in Settings > Publishing.']],
  [/expired|reconnect|rejected the connection/i, 'The connection has expired', ['Press Reconnect. LinkedIn connections last about 60 days; X renews itself.']],
  [/credit|monthly post cap|plan/i, 'X plan or posting limit', ['Check your X API plan allows posting and has posts left this month.']],
  [/not allowed|403/i, 'Not allowed to post', ['X: set the app to “Read and write”, then reconnect.', 'LinkedIn Page: you must be a Super admin or Content admin of it.']],
  [/unrecognised host/i, '“Unrecognised host”', ['Open PostAcross on this computer and save the public address in Settings > Publishing.']],
  [/password required/i, 'The password is refused', ['Any username works; only the password matters.', 'Close every PostAcross window, start it again with start.bat, and try in a private browser window.']],
];
export const explain = (message) => PROBLEMS.find(([re]) => re.test(String(message || '')));
export const fixBlock = ([, title, fixes]) => h('div', { class: 'fix' }, h('b', title), h('ul', {}, fixes.map((f) => h('li', {}, f))));

export function troubleshoot(message = '') {
  const out = h('div', { class: 'col', style: { marginTop: '12px' } });
  const input = h('textarea', { rows: 2, placeholder: 'Paste the error message you saw' });
  input.value = message;
  const draw = () => {
    const hit = input.value.trim() && explain(input.value);
    out.replaceChildren(...(hit ? [fixBlock(hit)] : [
      ...(input.value.trim() ? [h('div', { class: 'note' }, 'I don’t recognise that message. The common problems are below.')] : []),
      ...PROBLEMS.map((x) => h('details', { class: 'guide' }, h('summary', {}, x[1]), h('ul', {}, x[2].map((f) => h('li', {}, f))))),
    ]));
  };
  input.addEventListener('input', draw); draw();
  modal('Connection help', h('div', {}, field('Error message', input), out), { wide: true });
}
