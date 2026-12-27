// SQLite (node:sqlite) schema. Times are epoch milliseconds (UTC).
import './env.js';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const DATA = process.env.POSTACROSS_DATA ? resolve(process.env.POSTACROSS_DATA) : join(ROOT, 'data');
mkdirSync(join(DATA, 'media'), { recursive: true });

export const db = new DatabaseSync(join(DATA, existsSync(join(DATA, 'postforge.db')) ? 'postforge.db' : 'postacross.db'));
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS workspaces(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, color TEXT DEFAULT '#0f766e', brand_name TEXT DEFAULT '',
  tz TEXT DEFAULT 'UTC', require_approval INTEGER DEFAULT 0, link_mode TEXT DEFAULT 'utm',
  utm_medium TEXT DEFAULT 'social', public_base_url TEXT DEFAULT '', report_note TEXT DEFAULT '',
  is_sample INTEGER DEFAULT 0, created_at INTEGER);
CREATE TABLE IF NOT EXISTS members(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT DEFAULT '', role TEXT DEFAULT 'editor',
  color TEXT DEFAULT '#6366f1', created_at INTEGER);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, member_id INTEGER NOT NULL, created_at INTEGER, expires_at INTEGER);

CREATE TABLE IF NOT EXISTS accounts(
  id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, network TEXT NOT NULL, name TEXT NOT NULL, handle TEXT DEFAULT '',
  adapter TEXT DEFAULT 'manual', config_public TEXT DEFAULT '{}', secret TEXT DEFAULT '', active INTEGER DEFAULT 1,
  color TEXT DEFAULT '', notes TEXT DEFAULT '', last_test_at INTEGER, last_test_ok INTEGER, last_test_msg TEXT DEFAULT '',
  created_at INTEGER);
CREATE INDEX IF NOT EXISTS ix_accounts_ws ON accounts(ws);
CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, name TEXT NOT NULL, color TEXT DEFAULT '#64748b', created_at INTEGER);
CREATE TABLE IF NOT EXISTS slots(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, account_id INTEGER NOT NULL, dow INTEGER NOT NULL,
  minute INTEGER NOT NULL, category_id INTEGER, created_at INTEGER);
CREATE INDEX IF NOT EXISTS ix_slots_acc ON slots(account_id);
CREATE TABLE IF NOT EXISTS campaigns(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, name TEXT NOT NULL, goal TEXT DEFAULT '',
  color TEXT DEFAULT '#0ea5e9', start_at INTEGER, end_at INTEGER, utm_campaign TEXT DEFAULT '', created_at INTEGER);

CREATE TABLE IF NOT EXISTS posts(
  id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, group_id TEXT DEFAULT '', title TEXT DEFAULT '', body TEXT DEFAULT '',
  status TEXT DEFAULT 'draft', scheduled_at INTEGER, published_at INTEGER, campaign_id INTEGER, category_id INTEGER,
  media TEXT DEFAULT '[]', first_comment TEXT DEFAULT '', link TEXT DEFAULT '', link_mode TEXT DEFAULT '',
  recycle_days INTEGER DEFAULT 0, recycle_count INTEGER DEFAULT 0, parent_id INTEGER, notes TEXT DEFAULT '',
  created_by INTEGER, reviewed_by INTEGER, created_at INTEGER, updated_at INTEGER);
CREATE INDEX IF NOT EXISTS ix_posts_ws ON posts(ws, status, scheduled_at);
CREATE TABLE IF NOT EXISTS post_targets(
  id INTEGER PRIMARY KEY, post_id INTEGER NOT NULL, account_id INTEGER NOT NULL, body_override TEXT DEFAULT '',
  status TEXT DEFAULT 'pending', external_id TEXT DEFAULT '', external_url TEXT DEFAULT '', error TEXT DEFAULT '',
  attempts INTEGER DEFAULT 0, published_at INTEGER, final_text TEXT DEFAULT '');
CREATE INDEX IF NOT EXISTS ix_targets_post ON post_targets(post_id);
CREATE TABLE IF NOT EXISTS post_comments(id INTEGER PRIMARY KEY, post_id INTEGER NOT NULL, member_id INTEGER,
  kind TEXT DEFAULT 'comment', body TEXT DEFAULT '', created_at INTEGER);
CREATE TABLE IF NOT EXISTS post_metrics(
  id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, target_id INTEGER NOT NULL, captured_at INTEGER NOT NULL,
  impressions INTEGER, reach INTEGER, likes INTEGER DEFAULT 0, comments INTEGER DEFAULT 0, shares INTEGER DEFAULT 0,
  saves INTEGER DEFAULT 0, clicks INTEGER DEFAULT 0, video_views INTEGER, source TEXT DEFAULT 'manual');
CREATE INDEX IF NOT EXISTS ix_metrics_t ON post_metrics(target_id, captured_at);
CREATE TABLE IF NOT EXISTS account_insights(ws INTEGER NOT NULL, account_id INTEGER NOT NULL, day TEXT NOT NULL,
  views INTEGER, reach INTEGER, engagements INTEGER, PRIMARY KEY(account_id, day));
CREATE TABLE IF NOT EXISTS account_stats(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, account_id INTEGER NOT NULL,
  day TEXT NOT NULL, followers INTEGER, source TEXT DEFAULT 'manual', UNIQUE(account_id, day));

CREATE TABLE IF NOT EXISTS ideas(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, text TEXT DEFAULT '', link TEXT DEFAULT '',
  tags TEXT DEFAULT '[]', status TEXT DEFAULT 'open', created_by INTEGER, created_at INTEGER);
CREATE TABLE IF NOT EXISTS media(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, filename TEXT, mime TEXT, size INTEGER,
  file TEXT, alt TEXT DEFAULT '', tags TEXT DEFAULT '[]', folder TEXT DEFAULT '', created_at INTEGER);
CREATE TABLE IF NOT EXISTS hashtag_groups(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, name TEXT, tags TEXT DEFAULT '', created_at INTEGER);
CREATE TABLE IF NOT EXISTS snippets(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, kind TEXT DEFAULT 'reply', name TEXT,
  body TEXT DEFAULT '', created_at INTEGER);
CREATE TABLE IF NOT EXISTS feeds(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, name TEXT, url TEXT, active INTEGER DEFAULT 1,
  last_fetched INTEGER, last_error TEXT DEFAULT '', created_at INTEGER);
CREATE TABLE IF NOT EXISTS feed_items(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, feed_id INTEGER NOT NULL, guid TEXT,
  title TEXT, link TEXT, summary TEXT, published_at INTEGER, status TEXT DEFAULT 'new', UNIQUE(feed_id, guid));

CREATE TABLE IF NOT EXISTS links(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, code TEXT UNIQUE, url TEXT, post_id INTEGER,
  target_id INTEGER, campaign_id INTEGER, network TEXT DEFAULT '', member_id INTEGER, advocacy_id INTEGER, label TEXT DEFAULT '',
  created_at INTEGER);
CREATE TABLE IF NOT EXISTS link_clicks(id INTEGER PRIMARY KEY, link_id INTEGER NOT NULL, at INTEGER, referrer TEXT DEFAULT '');
CREATE INDEX IF NOT EXISTS ix_clicks ON link_clicks(link_id, at);

CREATE TABLE IF NOT EXISTS contacts(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, name TEXT DEFAULT '', handle TEXT DEFAULT '',
  network TEXT DEFAULT '', email TEXT DEFAULT '', phone TEXT DEFAULT '', tags TEXT DEFAULT '[]', notes TEXT DEFAULT '',
  lead INTEGER DEFAULT 0, source TEXT DEFAULT '', fields TEXT DEFAULT '{}', created_at INTEGER);
CREATE INDEX IF NOT EXISTS ix_contacts ON contacts(ws, network, handle);
CREATE TABLE IF NOT EXISTS inbox_items(
  id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, account_id INTEGER, kind TEXT DEFAULT 'comment', author TEXT DEFAULT '',
  author_handle TEXT DEFAULT '', body TEXT DEFAULT '', external_id TEXT DEFAULT '', post_id INTEGER, received_at INTEGER,
  status TEXT DEFAULT 'open', assignee INTEGER, sentiment TEXT DEFAULT '', tags TEXT DEFAULT '[]', contact_id INTEGER,
  first_reply_at INTEGER, source TEXT DEFAULT 'manual', automated INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS ix_inbox ON inbox_items(ws, status, received_at);
CREATE TABLE IF NOT EXISTS inbox_replies(id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL, member_id INTEGER, body TEXT,
  sent_at INTEGER, status TEXT DEFAULT 'sent', error TEXT DEFAULT '', automated INTEGER DEFAULT 0, via TEXT DEFAULT 'reply');
CREATE TABLE IF NOT EXISTS automations(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, name TEXT, account_id INTEGER,
  trigger TEXT DEFAULT 'comment', keywords TEXT DEFAULT '[]', match_mode TEXT DEFAULT 'any', steps TEXT DEFAULT '[]',
  active INTEGER DEFAULT 1, once_per_contact INTEGER DEFAULT 1, runs INTEGER DEFAULT 0, created_at INTEGER);
CREATE TABLE IF NOT EXISTS automation_runs(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, automation_id INTEGER, item_id INTEGER,
  contact_id INTEGER, at INTEGER, result TEXT DEFAULT '', status TEXT DEFAULT 'done', step_idx INTEGER DEFAULT 0, waiting_field TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS broadcasts(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, account_id INTEGER, tag TEXT DEFAULT '',
  body TEXT, sent INTEGER DEFAULT 0, failed INTEGER DEFAULT 0, manual INTEGER DEFAULT 0, created_at INTEGER);

CREATE TABLE IF NOT EXISTS monitors(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, name TEXT, query TEXT,
  sources TEXT DEFAULT '["news"]', active INTEGER DEFAULT 1, last_run INTEGER, last_error TEXT DEFAULT '', created_at INTEGER);
CREATE TABLE IF NOT EXISTS mentions(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, monitor_id INTEGER, title TEXT, url TEXT,
  source TEXT, snippet TEXT, published_at INTEGER, sentiment TEXT DEFAULT '', status TEXT DEFAULT 'new', UNIQUE(monitor_id, url));
CREATE TABLE IF NOT EXISTS competitors(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, name TEXT, network TEXT, handle TEXT DEFAULT '',
  color TEXT DEFAULT '#94a3b8', created_at INTEGER);
CREATE TABLE IF NOT EXISTS competitor_stats(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, competitor_id INTEGER NOT NULL, day TEXT,
  followers INTEGER, posts INTEGER, avg_likes REAL, avg_comments REAL, avg_shares REAL, UNIQUE(competitor_id, day));

CREATE TABLE IF NOT EXISTS competitor_posts(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, competitor_id INTEGER NOT NULL, ext_id TEXT,
  published_at INTEGER, url TEXT DEFAULT '', text TEXT DEFAULT '', format TEXT DEFAULT 'other', likes INTEGER, comments INTEGER, shares INTEGER,
  source TEXT DEFAULT 'typed', fetched_at INTEGER, UNIQUE(competitor_id, ext_id));
CREATE TABLE IF NOT EXISTS bio_pages(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, slug TEXT UNIQUE, title TEXT, bio TEXT DEFAULT '',
  theme TEXT DEFAULT '{}', links TEXT DEFAULT '[]', active INTEGER DEFAULT 1, created_at INTEGER);
CREATE TABLE IF NOT EXISTS bio_clicks(id INTEGER PRIMARY KEY, page_id INTEGER, idx INTEGER, at INTEGER);
CREATE TABLE IF NOT EXISTS advocacy_items(id INTEGER PRIMARY KEY, ws INTEGER NOT NULL, title TEXT, body TEXT DEFAULT '', link TEXT DEFAULT '',
  active INTEGER DEFAULT 1, created_at INTEGER);
CREATE TABLE IF NOT EXISTS audit_log(id INTEGER PRIMARY KEY, ws INTEGER, member_id INTEGER, action TEXT, detail TEXT, at INTEGER);
`);

export const get = (sql, ...p) => db.prepare(sql).get(...p);
export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);
export const tx = (fn) => {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
};
// Columns added after the first release.
for (const [table, col, def] of [['accounts', 'collect', 'INTEGER DEFAULT 0'], ['accounts', 'collect_since', 'INTEGER'], ['accounts', 'collect_at', 'INTEGER'],
  ['accounts', 'collect_state', "TEXT DEFAULT '{}'"], ['accounts', 'collect_error', "TEXT DEFAULT ''"], ['inbox_items', 'meta', "TEXT DEFAULT '{}'"],
  ['accounts', 'stats_on', 'INTEGER'], ['accounts', 'stats_detail', 'INTEGER DEFAULT 0'], ['accounts', 'stats_page', 'INTEGER DEFAULT 0'], ['accounts', 'stats_at', 'INTEGER'], ['accounts', 'stats_error', "TEXT DEFAULT ''"], ['post_targets', 'settings', "TEXT DEFAULT '{}'"],
  ['feeds', 'auto_draft', 'INTEGER DEFAULT 0'], ['feeds', 'draft_accounts', "TEXT DEFAULT '[]'"], ['feeds', 'draft_template', "TEXT DEFAULT '{title}'"], ['feeds', 'auto_since', 'INTEGER'], ['feed_items', 'post_id', 'INTEGER'], ['members', 'pass_hash', "TEXT DEFAULT ''"], ['members', 'workspaces', "TEXT DEFAULT ''"], ['competitors', 'fetched_at', 'INTEGER'], ['competitors', 'fetch_error', "TEXT DEFAULT ''"], ['competitor_stats', 'source', "TEXT DEFAULT 'typed'"]]) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
// Older copies could leave messages and automations pointing at a deleted account, whose number another one may now have.
const ORPHAN = 'account_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM accounts a WHERE a.id=account_id AND a.ws=';
db.exec(`UPDATE inbox_items SET account_id=NULL WHERE ${ORPHAN}inbox_items.ws);
  UPDATE automations SET active=0,account_id=NULL WHERE ${ORPHAN}automations.ws)`);

db.exec(`UPDATE inbox_items SET contact_id=NULL WHERE contact_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM contacts c WHERE c.id=contact_id AND c.ws=inbox_items.ws)`);

db.exec(`CREATE INDEX IF NOT EXISTS ix_inbox_ext ON inbox_items(account_id, external_id);
  CREATE INDEX IF NOT EXISTS ix_inbox_contact ON inbox_items(contact_id);
  CREATE INDEX IF NOT EXISTS ix_targets_acc ON post_targets(account_id);
  CREATE INDEX IF NOT EXISTS ix_posts_due ON posts(status, scheduled_at)`);

export const setting = (k, d = '') => get('SELECT value FROM settings WHERE key=?', k)?.value ?? d;
export const setSetting = (k, v) => run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, String(v));
export const audit = (ws, member, action, detail = '') =>
  run('INSERT INTO audit_log(ws,member_id,action,detail,at) VALUES(?,?,?,?,?)', ws ?? null, member ?? null, action, String(detail).slice(0, 500), Date.now());
