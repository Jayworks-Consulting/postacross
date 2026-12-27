// Generic, workspace-scoped CRUD for the simple resources. Columns are allow-listed; JSON columns are encoded/decoded here.
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { db, get, all, run, tx, DATA } from './db.js';
import { now, jparse, bad, notFound, slugify } from './util.js';

const J = (v) => (typeof v === 'string' ? v : JSON.stringify(v ?? null));

export const RES = {
  categories: { cols: ['name', 'color'], order: 'name', req: ['name'],
    del: (id) => { for (const t of ['posts', 'slots']) run(`UPDATE ${t} SET category_id=NULL WHERE category_id=?`, id); } },
  campaigns: { cols: ['name', 'goal', 'color', 'start_at', 'end_at', 'utm_campaign'], order: 'created_at DESC', req: ['name'],
    // Campaign numbers are reused: a client link left behind would start showing another campaign.
    del: (id) => { for (const t of ['posts', 'links']) run(`UPDATE ${t} SET campaign_id=NULL WHERE campaign_id=?`, id); run('UPDATE post_comments SET review_link_id=-1 WHERE review_link_id IN (SELECT id FROM review_links WHERE campaign_id=?)', id);
      run('DELETE FROM review_links WHERE campaign_id=?', id); } },
  ideas: { cols: ['text', 'link', 'tags', 'status'], json: ['tags'], order: 'created_at DESC', filters: ['status'], req: ['text'], stamp: 'created_by' },
  hashtag_groups: { cols: ['name', 'tags'], order: 'name', req: ['name'] },
  snippets: { cols: ['kind', 'name', 'body'], filters: ['kind'], order: 'name', req: ['name', 'body'] },
  feeds: { cols: ['name', 'url', 'active', 'auto_draft', 'draft_accounts', 'draft_template'], json: ['draft_accounts'], order: 'name', req: ['name', 'url'],
    check: (b) => { if (b.draft_template !== undefined && String(b.draft_template).length > 500) throw bad('The wording is limited to 500 characters.'); if (b.url && !/^https?:\/\//i.test(b.url)) throw bad('The feed address must start with http:// or https://'); },
    del: (id) => run('DELETE FROM feed_items WHERE feed_id=?', id) },
  feed_items: { cols: ['status'], noCreate: true, filters: ['feed_id', 'status'], order: 'published_at DESC', limit: 200 },
  contacts: { cols: ['name', 'handle', 'network', 'email', 'phone', 'tags', 'notes', 'lead', 'source'], json: ['tags'], filters: ['lead', 'network'], order: 'created_at DESC', limit: 1000,
    // Contact numbers are reused: messages and waiting questions must forget this one.
    del: (id) => {
      run('UPDATE inbox_items SET contact_id=NULL WHERE contact_id=?', id);
      run(`UPDATE automation_runs SET status='done' WHERE contact_id=? AND status='waiting'`, id);
      run('UPDATE automation_runs SET contact_id=NULL WHERE contact_id=?', id);
    } },
  automations: { cols: ['name', 'account_id', 'trigger', 'keywords', 'match_mode', 'steps', 'active', 'once_per_contact'], json: ['keywords', 'steps'], order: 'name', req: ['name'],
    // Text instead of a list would be stored as no keywords at all, and the flow would answer everyone.
    check: (b) => { for (const k of ['keywords', 'steps']) if (k in b && b[k] != null && !Array.isArray(b[k])) throw bad(`The ${k} must be a list.`); },
    del: (id) => run('DELETE FROM automation_runs WHERE automation_id=?', id) },
  monitors: { cols: ['name', 'query', 'sources', 'active'], json: ['sources'], order: 'name', req: ['name', 'query'],
    del: (id) => run('DELETE FROM mentions WHERE monitor_id=?', id) },
  mentions: { cols: ['status', 'sentiment'], noCreate: true,
    check: (b) => {
      if ('status' in b && !['new', 'seen', 'saved', 'hidden'].includes(b.status)) throw bad('Unknown status.');
      if ('sentiment' in b && !['positive', 'neutral', 'negative'].includes(b.sentiment)) throw bad('Unknown tone.');
    }, filters: ['monitor_id', 'status', 'sentiment'], order: 'published_at DESC', limit: 300 },
  competitors: { cols: ['name', 'network', 'handle', 'color'], order: 'name', req: ['name'],
    // Pointing the entry at a different account must not leave the old account's posts under the new name.
    // Only what was read from the old account goes; what you typed stays. Filling in an empty handle is not a move.
    changed: (old, v, id) => {
      const bare = (h) => String(h || '').replace(/^@/, '').toLowerCase();
      const moved = ('network' in v && v.network !== old.network) || ('handle' in v && bare(old.handle) && bare(v.handle) !== bare(old.handle));
      if (!moved) return;
      for (const t of ['competitor_stats', 'competitor_posts']) run(`DELETE FROM ${t} WHERE competitor_id=? AND source='api'`, id);
      run("UPDATE competitors SET fetched_at=NULL, fetch_error='' WHERE id=?", id);
    },
    del: (id) => { for (const t of ['competitor_stats', 'competitor_posts']) run(`DELETE FROM ${t} WHERE competitor_id=?`, id); } },
  bio_pages: { cols: ['slug', 'title', 'bio', 'theme', 'links', 'active'], json: ['theme', 'links'], order: 'title', req: ['title'],
    prep: (b) => { if ('slug' in b) b.slug = slugify(b.slug); if ('slug' in b && !b.slug) throw bad('Give the page an address.'); },
    del: (id) => run('DELETE FROM bio_clicks WHERE page_id=?', id) },
  advocacy_items: { cols: ['title', 'body', 'link', 'active'], order: 'created_at DESC', req: ['title'],
    // Item numbers are reused: old short links keep working but no longer count for the next item.
    del: (id) => run('UPDATE links SET advocacy_id=NULL WHERE advocacy_id=?', id) },
  media: { cols: ['alt', 'tags', 'folder', 'filename'], json: ['tags'], noCreate: true, order: 'created_at DESC', limit: 500,
    // File numbers are reused, so posts must forget this one, and a post still waiting to go out keeps its file.
    del: (id) => {
      const m = get('SELECT file,ws FROM media WHERE id=?', id);
      const users = all(`SELECT id,status,media FROM posts WHERE ws=? AND media<>'[]'`, m?.ws ?? 0).filter((p) => jparse(p.media, []).includes(id));
      if (users.some((p) => ['scheduled', 'pending_approval', 'approved', 'manual_due'].includes(p.status))) throw bad('A post waiting to go out uses this file. Remove it from that post first.');
      for (const p of users) run('UPDATE posts SET media=? WHERE id=?', JSON.stringify(jparse(p.media, []).filter((x) => x !== id)), p.id);
      if (m) try { unlinkSync(join(DATA, 'media', m.file)); } catch { /* already gone */ } } },
};

const decode = (def, row) => {
  if (!row) return row;
  const o = { ...row };
  for (const c of def.json || []) o[c] = jparse(o[c], c === 'theme' ? {} : []);
  return o;
};

export function list(res, ws, q = {}) {
  const def = RES[res];
  const where = ['ws=?'], args = [ws];
  for (const f of def.filters || []) if (q[f] !== undefined && q[f] !== '') { where.push(`${f}=?`); args.push(q[f]); }
  return all(`SELECT * FROM ${res} WHERE ${where.join(' AND ')} ORDER BY ${def.order} LIMIT ${def.limit || 500}`, ...args).map((r) => decode(def, r));
}

export function one(res, ws, id) {
  const r = get(`SELECT * FROM ${res} WHERE id=? AND ws=?`, id, ws);
  if (!r) throw notFound();
  return decode(RES[res], r);
}

function clean(def, body) {
  const out = {};
  for (const c of def.cols) {
    if (!(c in body)) continue;
    let v = body[c];
    if (def.json?.includes(c)) v = J(v ?? (c === 'theme' ? {} : []));
    else if (typeof v === 'boolean') v = v ? 1 : 0;
    else if (typeof v === 'string') v = v.slice(0, 8000);
    else if (v !== null && typeof v === 'object') throw bad(`${c.replace(/_/g, ' ')} is not in a form that can be saved.`);
    out[c] = v;
  }
  return out;
}

export function create(res, ws, body, member) {
  const def = RES[res];
  if (def.noCreate) throw bad('Not allowed');
  def.prep?.(body); def.check?.(body);
  for (const r of def.req || []) if (!String(body[r] ?? '').trim()) throw bad(`${r.replace(/_/g, ' ')} is required.`);
  const v = clean(def, body);
  const cols = ['ws', ...Object.keys(v), 'created_at'], vals = [ws, ...Object.values(v), now()];
  if (def.stamp) { cols.push(def.stamp); vals.push(member?.id ?? null); }
  try {
    const id = Number(run(`INSERT INTO ${res}(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, ...vals).lastInsertRowid);
    return one(res, ws, id);
  } catch (e) { if (/UNIQUE/.test(e.message)) throw bad('That address is already taken.'); throw e; }
}

export function update(res, ws, id, body) {
  const def = RES[res];
  const old = one(res, ws, id);
  def.prep?.(body); def.check?.(body);
  const v = clean(def, body);
  const keys = Object.keys(v);
  if (keys.length) {
    try { run(`UPDATE ${res} SET ${keys.map((k) => `${k}=?`).join(',')} WHERE id=? AND ws=?`, ...Object.values(v), id, ws); }
    catch (e) { if (/UNIQUE/.test(e.message)) throw bad('That address is already taken.'); throw e; }
    def.changed?.(old, v, id);
  }
  return one(res, ws, id);
}

export function remove(res, ws, id) {
  const def = RES[res];
  one(res, ws, id);
  tx(() => { def.del?.(id); run(`DELETE FROM ${res} WHERE id=? AND ws=?`, id, ws); });
}
void db;
