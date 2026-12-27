// Server-rendered public pages: link in bio and the printable client report. All stored text goes through escHtml.
import { get, all, run } from './db.js';
import * as A from './analytics.js';
import { SOURCE_URL } from './source.js';
import { NETWORKS } from './networks.js';
import { escHtml as e, jparse, now, DAY } from './util.js';

// The address goes into a response header, which only takes plain ASCII; URL() encodes the rest.
const safeUrl = (u) => {
  const s = String(u || '').trim();
  if (!/^(https?:\/\/|mailto:|tel:)/i.test(s)) return '#';
  if (/^[\x21-\x7e]+$/.test(s)) return s;
  try { return new URL(s).href; } catch { return '#'; }
};
const safeColor = (c, d) => (/^#[0-9a-f]{3,8}$/i.test(String(c || '')) ? c : d);

export function bioPage(slug) {
  const p = get('SELECT * FROM bio_pages WHERE slug=? AND active=1', slug);
  if (!p) return null;
  const t = jparse(p.theme, {});
  const bg = safeColor(t.bg, '#0f172a'), fg = safeColor(t.fg, '#f8fafc'), ac = safeColor(t.accent, '#14b8a6');
  const links = jparse(p.links, []).filter((l) => l.label && l.url && l.active !== false);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(p.title)}</title><meta name="robots" content="noindex"><style>
body{margin:0;min-height:100vh;background:${bg};color:${fg};font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;display:flex;justify-content:center}
main{width:100%;max-width:480px;padding:48px 20px;text-align:center}
.av{width:84px;height:84px;border-radius:50%;background:${ac};color:${bg};display:grid;place-items:center;font-size:34px;font-weight:700;margin:0 auto 14px}
h1{font-size:22px;margin:0 0 6px}p{margin:0 0 28px;opacity:.8}
a.l{display:block;padding:14px 18px;margin:0 0 12px;border-radius:${t.style === 'square' ? '6px' : '999px'};background:${t.style === 'outline' ? 'transparent' : ac};color:${t.style === 'outline' ? ac : bg};border:2px solid ${ac};text-decoration:none;font-weight:600;transition:transform .15s ease}
a.l:hover{transform:translateY(-2px)}a.l:focus-visible{outline:3px solid ${fg};outline-offset:3px}
small{display:block;margin-top:30px;opacity:.5}
</style></head><body><main><div class="av" aria-hidden="true">${e((p.title || '?').trim()[0]?.toUpperCase())}</div><h1>${e(p.title)}</h1><p>${e(p.bio)}</p>
${links.map((l, i) => `<a class="l" href="/b/${e(p.slug)}/go/${i}" rel="noopener">${e(l.label)}</a>`).join('')}
<small>Made with PostAcross${SOURCE_URL ? ` · <a href="${e(SOURCE_URL)}" rel="noopener noreferrer" style="color:inherit">Source code</a>` : ''}</small></main></body></html>`;
}

export function bioGo(slug, idx) {
  const p = get('SELECT * FROM bio_pages WHERE slug=? AND active=1', slug);
  if (!p) return null;
  const links = jparse(p.links, []).filter((l) => l.label && l.url && l.active !== false);
  const l = links[idx];
  if (!l) return null;
  // Count against the link's permanent number (older links fall back to their position), so reordering keeps counts.
  run('INSERT INTO bio_clicks(page_id,idx,at) VALUES(?,?,?)', p.id, Number.isInteger(l.k) ? l.k : idx, now());
  return safeUrl(l.url);
}

export function bioStats(pageId) {
  const rows = all('SELECT idx, COUNT(*) n FROM bio_clicks WHERE page_id=? GROUP BY idx', pageId);
  const total = rows.reduce((s, r) => s + r.n, 0);
  return { total, byIndex: Object.fromEntries(rows.map((r) => [r.idx, r.n])), basis: 'Clicks counted by this app. Bots and link previews can add a few.' };
}

// ---------- Report ----------
const pct = (v) => (v == null ? 'n/a' : (v * 100).toFixed(1) + '%');
const fmt = (n) => (n == null ? 'n/a' : Number(n).toLocaleString('en-US'));
const dur = (ms) => (ms == null ? 'n/a' : ms < 3600000 ? Math.round(ms / 60000) + ' min' : (ms / 3600000).toFixed(1) + ' h');

export function reportHtml(wsId, from, to, accountIds, sections) {
  const ws = get('SELECT * FROM workspaces WHERE id=?', wsId);
  if (!ws) return null;
  const opts = { from, to, accountIds };
  const o = A.overview(wsId, opts);
  const posts = A.targetRows(wsId, opts).sort((a, b) => b.published_at - a.published_at);
  const ib = A.inboxStats(wsId, from, to);
  const lk = A.linkStats(wsId, from, to);
  const gr = A.growth(wsId, accountIds);
  const brand = ws.brand_name || ws.name;
  // Dates as they read in the workspace's own time zone.
  let zone = 'UTC';
  try { new Intl.DateTimeFormat('en-CA', { timeZone: ws.tz }); zone = ws.tz || 'UTC'; } catch { /* unknown zone: stay on UTC */ }
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const d = (ms) => day.format(ms);
  // The same length of time just before, for comparison. Shown only when it has figures to compare with.
  const prev = A.overview(wsId, { from: from - (to - from), to: from, accountIds });
  const versus = (now_, before) => (prev.postsWithMetrics && before ? `<em>${now_ >= before ? '&#9650;' : '&#9660;'} ${Math.abs(((now_ - before) / before) * 100).toFixed(0)}% on the period before</em>` : '');
  const want = (k) => !sections || sections.includes(k);
  const part = (k, body) => (want(k) ? body : '');
  const filtered = accountIds ? '<p class="basis">Messages and link clicks cover all accounts, not only the ones chosen for this report.</p>' : '';
  const max = Math.max(1, ...o.byDay.map((x) => x.engagement));
  const bars = o.byDay.map((x, i) => {
    const h = Math.round((x.engagement / max) * 80);
    const w = 100 / Math.max(1, o.byDay.length);
    return `<rect x="${(i * w).toFixed(2)}%" y="${90 - h}" width="${(w * 0.7).toFixed(2)}%" height="${h}" rx="2" fill="var(--ac)"><title>${e(x.day)}: ${x.engagement} engagements, ${x.posts} posts</title></rect>`;
  }).join('');
  const sample = ws.is_sample ? `<div class="warn">Sample data: these figures were generated for a demo and are not real results.</div>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(brand)} social media report</title><style>
:root{--ac:${safeColor(ws.color, '#0f766e')};--ink:#0f172a;--mut:#64748b;--line:#e2e8f0;--bg:#fff}
*{box-sizing:border-box}body{margin:0;background:#f1f5f9;color:var(--ink);font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
.page{max-width:900px;margin:24px auto;background:var(--bg);padding:40px;border-radius:12px}
header{border-bottom:4px solid var(--ac);padding-bottom:16px;margin-bottom:24px;display:flex;justify-content:space-between;align-items:flex-end;gap:16px}
h1{margin:0;font-size:26px}h2{font-size:16px;margin:28px 0 8px;color:var(--ac)}.mut{color:var(--mut)}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.k{border:1px solid var(--line);border-radius:10px;padding:12px}
.k em{display:block;font-style:normal;font-size:12px;color:var(--mut)}.k b{display:block;font-size:22px;font-variant-numeric:tabular-nums}.k span{color:var(--mut);font-size:12px}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{font-size:12px;color:var(--mut);font-weight:600}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}.basis{font-size:12px;color:var(--mut);margin:6px 0 0}
.warn{background:#fef3c7;color:#92400e;padding:10px 12px;border-radius:8px;margin-bottom:16px}
button{font:inherit;padding:8px 14px;border-radius:8px;border:1px solid var(--ac);background:var(--ac);color:#fff;cursor:pointer}
@media(max-width:640px){.kpis{grid-template-columns:repeat(2,1fr)}.page{padding:20px;margin:0;border-radius:0}}
@media print{body{background:#fff}.page{margin:0;padding:0;max-width:none}button{display:none}h2{break-after:avoid}tr{break-inside:avoid}}
</style></head><body><div class="page">
<header><div><h1>${e(brand)}</h1><div class="mut">Social media report, ${d(from)} to ${d(to - 1)}</div></div><button onclick="print()">Print or save as PDF</button></header>
${sample}${ws.report_note ? `<p>${e(ws.report_note)}</p>` : ''}
${part('headline', `<div class="kpis">
<div class="k"><b>${fmt(o.posts)}</b><span>Posts published</span>${versus(o.posts, prev.posts)}</div>
<div class="k"><b>${fmt(o.total.impressions || o.total.reach)}</b><span>${o.total.impressions ? 'Impressions' : 'Reach'}</span>${versus(o.total.impressions || o.total.reach, prev.total.impressions || prev.total.reach)}</div>
<div class="k"><b>${fmt(o.engagement)}</b><span>Engagements (likes, comments, shares, saves)</span>${versus(o.engagement, prev.engagement)}</div>
<div class="k"><b>${pct(o.engagementRate)}</b><span>Engagement rate (calculated)</span></div>
</div>
<p class="basis">${e(o.basis)} ${o.posts - o.postsWithMetrics > 0 ? `${o.posts - o.postsWithMetrics} of ${o.posts} posts have no results entered yet and are left out of totals.` : ''}</p>`)}
${part('daily', `<h2>Engagement by day</h2>
<svg viewBox="0 0 100 94" preserveAspectRatio="none" width="100%" height="110" role="img" aria-label="Engagements per day">${bars}</svg>`)}
${part('networks', `<h2>By network</h2>
<table><thead><tr><th>Network</th><th class="n">Posts</th><th class="n">Impressions or reach</th><th class="n">Engagements</th><th class="n">Rate</th></tr></thead><tbody>
${o.byNetwork.map((n) => `<tr><td>${e(NETWORKS[n.network]?.label || n.network)}</td><td class="n">${n.posts}</td><td class="n">${fmt(n.impressions)}</td><td class="n">${fmt(n.engagement)}</td><td class="n">${pct(n.rate)}</td></tr>`).join('') || '<tr><td colspan="5" class="mut">No posts in this period.</td></tr>'}
</tbody></table>`)}
${part('top', `<h2>Best performing posts</h2>
<table><thead><tr><th>Post</th><th>Network</th><th class="n">Engagements</th><th class="n">Rate</th></tr></thead><tbody>
${o.top.map((t) => `<tr><td>${e(t.body)}</td><td>${e(NETWORKS[t.network]?.label || t.network)}</td><td class="n">${fmt(t.eng)}</td><td class="n">${pct(t.rate)}</td></tr>`).join('') || '<tr><td colspan="4" class="mut">No results entered for this period.</td></tr>'}
</tbody></table>`)}
${part('audience', `<h2>Audience</h2>
<table><thead><tr><th>Account</th><th class="n">Followers change</th><th class="n">Change</th></tr></thead><tbody>
${gr.map((g) => `<tr><td>${e(g.name)}</td><td class="n">${g.change == null ? 'n/a' : (g.change >= 0 ? '+' : '') + fmt(g.change)}</td><td class="n">${g.changePct == null ? 'n/a' : pct(g.changePct)}</td></tr>`).join('') || '<tr><td colspan="3" class="mut">No follower counts entered.</td></tr>'}
</tbody></table>`)}
${part('conversations', `<h2>Conversations and links</h2>
<div class="kpis">
<div class="k"><b>${fmt(ib.total)}</b><span>Messages received</span></div>
<div class="k"><b>${dur(ib.medianFirstReplyMs)}</b><span>Median first reply</span></div>
<div class="k"><b>${fmt(ib.automated)}</b><span>Handled by automation</span></div>
<div class="k"><b>${fmt(lk.total)}</b><span>Tracked link clicks</span></div>
</div>
<p class="basis">${e(lk.basis)}</p>
${filtered}`)}
${part('posts', `<h2>Posts in this period</h2>
<table><thead><tr><th>Date</th><th>Network</th><th>Post</th></tr></thead><tbody>
${posts.slice(0, 80).map((p) => `<tr><td>${d(p.published_at)}</td><td>${e(NETWORKS[p.network]?.label || p.network)}</td><td>${e((p.body || '').slice(0, 160))}</td></tr>`).join('') || '<tr><td colspan="3" class="mut">None.</td></tr>'}
</tbody></table>
${posts.length > 80 ? `<p class="basis">The 80 most recent of ${posts.length} posts are listed.</p>` : ''}`)}
<p class="basis">Generated ${d(Date.now())} by PostAcross. Figures are those recorded in the tool; nothing here is predicted.</p>
</div></body></html>`;
}
void DAY;
