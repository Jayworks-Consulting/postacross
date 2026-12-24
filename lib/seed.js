// "Load sample workspace": a demo with sandbox accounts so every screen has something to show.
// All figures are generated and stored with source 'sample'; the UI and reports label them as sample data.
import { current } from './plan.js';
import { get, run, tx } from './db.js';
import { now, DAY, zonedToEpoch, zonedParts } from './util.js';
import { sentiment } from './text.js';

function rng(seed) { let s = seed; return () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296); }

const CAPTIONS = [
  'Fresh batch just landed. Our new single-origin is smooth, chocolatey and gone fast every weekend. #coffee #freshroast',
  'Behind the scenes: how we sort beans by hand before every roast. Quality takes patience. #behindthescenes #craft',
  'Monday fuel. What is in your cup today? Tell us below.',
  '3 tips for a better home brew: use fresh beans, weigh your coffee, and mind your water temperature. #coffeetips #homebrew',
  'Meet Amara, who runs our Saturday tasting. Come say hi at the market stall! #community #localbusiness',
  'We are now carbon neutral on all deliveries. Small steps, real difference. #sustainability',
  'Customer favourite: the cold brew kit. Five minutes of prep, a week of smooth coffee. #coldbrew',
  'Poll time: light roast or dark roast? Vote in the comments.',
  'Our roasting day in 30 seconds. Sound on for the crackle. #roastery #video',
  'Thank you for 10,000 cups served this year. Here is to the next 10,000. #thankyou',
  'New in store: ceramic pour-over sets, made by a local potter. Link in bio. #pourover #handmade',
  'Why does coffee taste different at altitude? A short explainer on elevation and flavour. #coffeefacts',
];
const INBOX = [
  ['comment', 'Maya Chen', 'maya_c', 'Love this roast! Where can I buy a bag?'],
  ['comment', 'Tunde Bakare', 'tundeb', 'PRICE please'],
  ['dm', 'Priya Nair', 'priya.n', 'Hi, my order arrived late and the bag was damaged. This is terrible, I want a refund.'],
  ['mention', 'Coffee Weekly', 'coffeeweekly', 'Great read on how @sunrisecoffee sources its beans.'],
  ['comment', 'Leo Martins', 'leo.m', 'Do you ship to Canada?'],
  ['dm', 'Grace Okafor', 'grace_o', 'Hello! Are you open on Sundays? Thanks'],
  ['review', 'Daniel R.', 'danr', 'Best coffee in town. The cold brew is amazing and the staff are so friendly.'],
  ['comment', 'Sofia Alvarez', 'sofia.a', 'LINK please, I want the pour-over set'],
  ['comment', 'Chris P.', 'chrisp', 'Not sure about the new packaging, honestly. Was easier to open before.'],
  ['dm', 'Kemi A.', 'kemi_a', 'Can I get a wholesale quote for 40 bags a month?'],
  ['mention', 'Local Eats', 'localeats', 'Our favourite weekend coffee stop is @sunrisecoffee. Highly recommend.'],
  ['comment', 'Ahmed S.', 'ahmeds', 'Spam link here win a free phone now'],
];

export function seedSample() {
  const existing = get('SELECT id FROM workspaces WHERE is_sample=1');
  if (existing) return { workspace: get('SELECT * FROM workspaces WHERE id=?', existing.id), existed: true };
  const R = rng(42);
  const tz = 'UTC';
  return tx(() => {
    const t0 = now();
    const wsId = Number(run(`INSERT INTO workspaces(name,color,brand_name,tz,link_mode,is_sample,created_at,report_note) VALUES('Sunrise Coffee Co. (sample)','#b45309','Sunrise Coffee Co.',?,'utm',1,?,?)`,
      tz, t0, 'Sample report. All numbers are demo data.').lastInsertRowid);
    // On a copy with a plan, sample people would take up (or get past) the plan's places.
    for (const [n, r, c] of current() ? [] : [['Amara (editor)', 'editor', '#8b5cf6'], ['Mr. Bello (client)', 'approver', '#f59e0b']]) {
      if (!get('SELECT 1 x FROM members WHERE name=?', n)) run('INSERT INTO members(name,role,color,created_at) VALUES(?,?,?,?)', n, r, c, t0);
    }
    const accs = {};
    for (const [net, name, handle, color] of [['instagram', 'Instagram', 'sunrisecoffee', '#e1306c'], ['x', 'X', 'sunrisecoffee', '#111827'], ['linkedin', 'LinkedIn', 'sunrise-coffee-co', '#0a66c2'], ['facebook', 'Facebook', 'sunrisecoffeeco', '#1877f2'], ['tiktok', 'TikTok', 'sunrisecoffee', '#0f172a']]) {
      accs[net] = Number(run(`INSERT INTO accounts(ws,network,name,handle,adapter,color,created_at) VALUES(?,?,?,?, 'sandbox',?,?)`, wsId, net, name, handle, color, t0).lastInsertRowid);
      for (const [dow, hour] of [[1, 9], [3, 12], [5, 17]]) run('INSERT INTO slots(ws,account_id,dow,minute,created_at) VALUES(?,?,?,?,?)', wsId, accs[net], dow, hour * 60, t0);
      let f = 4000 + Math.floor(R() * 8000);
      for (let d = 60; d >= 0; d -= 3) { f += Math.floor(R() * 60) - 8; run(`INSERT INTO account_stats(ws,account_id,day,followers,source) VALUES(?,?,?,?, 'sample')`, wsId, accs[net], new Date(t0 - d * DAY).toISOString().slice(0, 10), f); }
    }
    const camp = Number(run(`INSERT INTO campaigns(ws,name,goal,color,start_at,end_at,utm_campaign,created_at) VALUES(?,?,?,?,?,?,?,?)`, wsId, 'Autumn Cold Brew Launch', 'Sell 300 cold brew kits', '#0ea5e9', t0 - 20 * DAY, t0 + 20 * DAY, 'autumn-cold-brew', t0).lastInsertRowid);
    const cats = ['Product', 'Education', 'Community'].map((n, i) => Number(run('INSERT INTO categories(ws,name,color,created_at) VALUES(?,?,?,?)', wsId, n, ['#0ea5e9', '#22c55e', '#f59e0b'][i], t0).lastInsertRowid));

    const nets = Object.keys(accs);
    const insertPost = (body, status, at, netList, extra = {}) => {
      const pid = Number(run(`INSERT INTO posts(ws,body,status,scheduled_at,published_at,campaign_id,category_id,created_at,updated_at,notes) VALUES(?,?,?,?,?,?,?,?,?,?)`,
        wsId, body, status, at, status === 'published' ? at : null, extra.camp || null, cats[Math.floor(R() * cats.length)], t0, t0, extra.notes || '').lastInsertRowid);
      return netList.map((n) => Number(run(`INSERT INTO post_targets(post_id,account_id,status,published_at,external_url,final_text) VALUES(?,?,?,?,?,?)`, pid, accs[n], status === 'published' ? 'published' : 'pending', status === 'published' ? at : null,
        status === 'published' ? `sandbox://${n}/${pid}` : '', status === 'published' ? body : '').lastInsertRowid));
    };
    // 45 published posts over the last 60 days with sample results.
    for (let i = 0; i < 45; i++) {
      const net = nets[Math.floor(R() * nets.length)];
      const day = 1 + Math.floor(R() * 59);
      const p = zonedParts(t0 - day * DAY, tz);
      const hour = [9, 12, 17, 19, 8, 21][Math.floor(R() * 6)];
      const at = zonedToEpoch(p.y, p.mo, p.d, hour, 0, tz);
      const [tid] = insertPost(CAPTIONS[i % CAPTIONS.length], 'published', at, [net], { camp: i % 4 === 0 ? camp : null });
      const boost = (hour === 12 || hour === 19 ? 1.5 : 1) * (net === 'instagram' ? 1.4 : net === 'linkedin' ? 0.8 : 1);
      const imp = Math.floor((600 + R() * 4000) * boost);
      run(`INSERT INTO post_metrics(ws,target_id,captured_at,impressions,reach,likes,comments,shares,saves,clicks,source) VALUES(?,?,?,?,?,?,?,?,?,?,'sample')`, wsId, tid, at + 2 * DAY,
        imp, Math.floor(imp * 0.8), Math.floor(imp * (0.02 + R() * 0.05)), Math.floor(imp * R() * 0.006), Math.floor(imp * R() * 0.008), Math.floor(imp * R() * 0.01), Math.floor(imp * R() * 0.015));
    }
    // Upcoming and workflow states.
    for (let i = 0; i < 7; i++) {
      const p = zonedParts(t0 + (i + 1) * DAY, tz);
      insertPost(CAPTIONS[(i + 3) % CAPTIONS.length], 'scheduled', zonedToEpoch(p.y, p.mo, p.d, [9, 12, 17][i % 3], 0, tz), i % 3 === 0 ? [nets[i % 5], nets[(i + 1) % 5]] : [nets[i % 5]], { camp: i % 2 ? camp : null });
    }
    insertPost('Draft: holiday gift bundles are coming. Need photos from Saturday.', 'draft', null, ['instagram', 'facebook']);
    insertPost('Wholesale programme announcement for cafes and offices.', 'draft', null, ['linkedin']);
    insertPost('New pour-over set is in. Handmade by a local potter. Link in bio.', 'pending_approval', t0 + 2 * DAY, ['instagram']);
    insertPost('Our commitment to fair prices for farmers: what we pay and why.', 'pending_approval', t0 + 3 * DAY, ['linkedin', 'facebook']);

    const ideas = ['Time-lapse of a full roast', 'Customer spotlight series', 'Myth busting: does dark roast have more caffeine?', 'Behind the scenes with the potter'];
    ideas.forEach((t) => run(`INSERT INTO ideas(ws,text,tags,created_at) VALUES(?,?,'[]',?)`, wsId, t, t0));
    run('INSERT INTO hashtag_groups(ws,name,tags,created_at) VALUES(?,?,?,?)', wsId, 'Coffee basics', '#coffee #freshroast #coffeelover #specialtycoffee', t0);
    run('INSERT INTO hashtag_groups(ws,name,tags,created_at) VALUES(?,?,?,?)', wsId, 'Local', '#supportlocal #smallbusiness #community', t0);
    run('INSERT INTO snippets(ws,kind,name,body,created_at) VALUES(?,?,?,?,?)', wsId, 'reply', 'Where to buy', 'Thanks {{first_name}}! You can order at our shop or find us at the Saturday market.', t0);
    run('INSERT INTO snippets(ws,kind,name,body,created_at) VALUES(?,?,?,?,?)', wsId, 'reply', 'Sorry about that', 'I am so sorry, {{first_name}}. Please send us your order number by DM and we will make it right.', t0);

    INBOX.forEach(([kind, name, handle, body], i) => {
      const net = kind === 'review' ? 'facebook' : i % 2 ? 'x' : 'instagram';
      const cid = Number(run(`INSERT INTO contacts(ws,name,handle,network,source,created_at) VALUES(?,?,?,?,'inbox',?)`, wsId, name, handle, net, t0).lastInsertRowid);
      run(`INSERT INTO inbox_items(ws,account_id,kind,author,author_handle,body,received_at,sentiment,contact_id,source) VALUES(?,?,?,?,?,?,?,?,?,'sample')`,
        wsId, accs[net], kind, name, handle, body, t0 - (i * 3 + 1) * 3600000, sentiment(body), cid);
    });
    run(`UPDATE inbox_items SET status='spam' WHERE ws=? AND body LIKE 'Spam%'`, wsId);

    run(`INSERT INTO automations(ws,name,trigger,keywords,match_mode,steps,created_at) VALUES(?,?,?,?,?,?,?)`, wsId, 'Comment PRICE or LINK, get the shop link and capture the email', 'comment', JSON.stringify(['price', 'link']), 'any',
      JSON.stringify([{ type: 'reply_comment', text: 'Thanks {{first_name}}! Sending you the details by DM now.' }, { type: 'send_dm', text: 'Hi {{first_name}}! Here is the shop: https://example.com/shop' }, { type: 'ask', field: 'email', text: 'Want 10% off your first order? Reply with your email.' }, { type: 'tag', tag: 'wants-offer' }, { type: 'lead' }]), t0);

    const mon = Number(run(`INSERT INTO monitors(ws,name,query,sources,created_at) VALUES(?,?,?,?,?)`, wsId, 'Brand name', '"Sunrise Coffee"', '["news","reddit"]', t0).lastInsertRowid);
    [['Local roaster named best in the region - City Gazette', 'A neighbourhood coffee roaster was praised for great service and amazing beans.'], ['Coffee prices rise again, small cafes feel the pressure - Business Daily', 'Rising costs are a problem for small roasters.'], ['Weekend market guide - Local Eats', 'Our favourite stalls, including Sunrise Coffee.']].forEach(([title, s], i) => {
      run(`INSERT INTO mentions(ws,monitor_id,title,url,source,snippet,published_at,sentiment) VALUES(?,?,?,?,?,?,?,?)`, wsId, mon, title, `https://example.com/sample-${i}`, title.split(' - ').pop(), s, t0 - i * 2 * DAY, sentiment(`${title} ${s}`));
    });

    for (const [name, net, f0, g] of [['Bean There', 'instagram', 9200, 0.012], ['Daily Grind Co.', 'instagram', 15400, 0.006], ['Roast & Co', 'linkedin', 3100, 0.02]]) {
      const cid = Number(run('INSERT INTO competitors(ws,name,network,handle,color,created_at) VALUES(?,?,?,?,?,?)', wsId, name, net, name.toLowerCase().replace(/\W/g, ''), '#94a3b8', t0).lastInsertRowid);
      let f = f0;
      for (let d = 60; d >= 0; d -= 15) { f = Math.round(f * (1 + g * R())); run("INSERT INTO competitor_stats(ws,competitor_id,day,followers,posts,avg_likes,avg_comments,avg_shares,source) VALUES(?,?,?,?,?,?,?,?,'sample')", wsId, cid, new Date(t0 - d * DAY).toISOString().slice(0, 10), f, 3 + Math.floor(R() * 5), Math.round(f * (0.015 + R() * 0.02)), Math.round(f * R() * 0.002), Math.round(f * R() * 0.002)); }
      const kinds = [['image', 'Our beans, fresh from the roaster. #coffee', 1], ['video', 'Watch a pour-over from start to finish. #brewguide', 1.9], ['carousel', 'Five mistakes that make coffee bitter. #brewguide #coffee', 1.5], ['image', 'Weekend opening hours. #local', 0.6]];
      for (let i = 0; i < 24; i++) { const [format, text, k] = kinds[i % 4], likes = Math.round(f * 0.02 * k * (0.7 + R() * 0.6));
        run(`INSERT INTO competitor_posts(ws,competitor_id,ext_id,published_at,text,format,likes,comments,shares,source,fetched_at) VALUES(?,?,?,?,?,?,?,?,?,'sample',?)`, wsId, cid, `sample-${i}`, t0 - (i * 2 + 1) * DAY, text, format, likes, Math.round(likes * 0.05), Math.round(likes * 0.02), t0); }
    }
    run(`INSERT INTO bio_pages(ws,slug,title,bio,theme,links,created_at) VALUES(?,?,?,?,?,?,?)`, wsId, 'sunrise-sample', 'Sunrise Coffee Co.', 'Small-batch roasters. Fresh beans, shipped weekly.', JSON.stringify({ bg: '#1c1917', fg: '#fafaf9', accent: '#f59e0b', style: 'pill' }),
      JSON.stringify([{ label: 'Shop beans', url: 'https://example.com/shop' }, { label: 'Cold brew kit', url: 'https://example.com/cold-brew' }, { label: 'Wholesale enquiries', url: 'https://example.com/wholesale' }]), t0);
    run(`INSERT INTO advocacy_items(ws,title,body,link,created_at) VALUES(?,?,?,?,?)`, wsId, 'We are hiring a barista', 'We are growing our team. If you love coffee and people, come and join us.', 'https://example.com/careers', t0);
    return { workspace: get('SELECT * FROM workspaces WHERE id=?', wsId), existed: false };
  });
}
