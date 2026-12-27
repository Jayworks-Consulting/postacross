// Stores an uploaded picture or video. Used by the app's own upload and by the public API.
import { createWriteStream, renameSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { join, extname } from 'node:path';
import { run, DATA } from './db.js';
import { bad, code, now } from './util.js';

export const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' };
export const MAX_BYTES = 30 * 1024 * 1024; // pictures, and any other request body
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;
const TOO_BIG = 'Pictures are limited to 30 MB and videos to 200 MB.';

// Reads a request body up to the size limit.
export async function readBody(req, max = MAX_BYTES) {
  const chunks = []; let size = 0;
  for await (const ch of req) { size += ch.length; if (size > max) throw bad('That is too large to accept.'); chunks.push(ch); }
  return Buffer.concat(chunks);
}

// Writes an uploaded file to disk as it arrives, so a large video is never held in memory. A partial file is removed.
export async function storeMedia(ws, rawName, req) {
  let given = String(rawName || 'file');
  try { given = decodeURIComponent(given); } catch { /* a plain name with a % in it */ }
  const name = given.replace(/[^\w.\- ()]/g, '_').slice(-100);
  const ext = extname(name).toLowerCase();
  if (!MIME[ext]) throw bad('Allowed files: JPG, PNG, GIF, WebP, MP4, MOV, WebM.');
  const max = MIME[ext].startsWith('video/') ? MAX_VIDEO_BYTES : MAX_BYTES;
  if (Number(req.headers['content-length']) > max) throw bad(TOO_BIG);
  const file = code(14) + ext, path = join(DATA, 'media', file), part = path + '.part';
  const out = createWriteStream(part);
  let size = 0, failed = null;
  out.on('error', (e) => { failed = e; });
  try {
    for await (const ch of req) {
      size += ch.length;
      if (size > max) throw bad(TOO_BIG);
      if (failed) throw failed;
      if (!out.write(ch)) await once(out, 'drain');
    }
    if (!size) throw bad('The file is empty.');
    out.end(); await once(out, 'close');
    if (failed) throw failed;
    renameSync(part, path);
  } catch (e) {
    if (!out.closed) { out.destroy(); await once(out, 'close'); }
    rmSync(part, { force: true });
    throw e;
  }
  return Number(run('INSERT INTO media(ws,filename,mime,size,file,created_at) VALUES(?,?,?,?,?,?)', ws, name, MIME[ext], size, file, now()).lastInsertRowid);
}
