// Daily copy of the database next to it (data/backups), keeping the newest 7. It guards against mistakes and corruption.
// It is on the same disk, so it does not replace the host's own volume backups. Uploaded pictures are not copied.
import { mkdirSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { db, DATA } from './db.js';

const dir = join(DATA, 'backups');
export function snapshot(date = new Date()) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `postacross-${date.toISOString().slice(0, 10)}.db`);
  if (existsSync(file)) return null;
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const old = readdirSync(dir).filter((f) => /^postacross-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().slice(0, -7);
  for (const f of old) rmSync(join(dir, f), { force: true });
  return file;
}
