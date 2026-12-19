// Stores an uploaded picture or video. Used by the app's own upload and by the public API.
import { writeFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { run, DATA } from './db.js';
import { bad, code, now } from './util.js';

export const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' };
export const MAX_BYTES = 30 * 1024 * 1024;

// Reads a request body up to the size limit.
export async function readBody(req, max = MAX_BYTES) {
  const chunks = []; let size = 0;
  for await (const ch of req) { size += ch.length; if (size > max) throw bad('Files are limited to 30 MB.'); chunks.push(ch); }
  return Buffer.concat(chunks);
}

export function storeMedia(ws, rawName, buf) {
  const name = decodeURIComponent(String(rawName || 'file')).replace(/[^\w.\- ()]/g, '_').slice(-100);
  const ext = extname(name).toLowerCase();
  if (!MIME[ext]) throw bad('Allowed files: JPG, PNG, GIF, WebP, MP4, MOV, WebM.');
  if (!buf.length) throw bad('The file is empty.');
  const file = code(14) + ext;
  writeFileSync(join(DATA, 'media', file), buf);
  return Number(run('INSERT INTO media(ws,filename,mime,size,file,created_at) VALUES(?,?,?,?,?,?)', ws, name, MIME[ext], buf.length, file, now()).lastInsertRowid);
}
