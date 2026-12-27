// Small shared helpers: ids, JSON, CSV, time zones, escaping.
import { randomBytes } from 'node:crypto';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const now = () => Date.now();
export const DAY = 86400000;

export function code(n = 6) {
  let s = '';
  while (s.length < n) s += randomBytes(8).toString('base64url').replace(/[-_]/g, '');
  return s.slice(0, n);
}

export function jparse(v, d = null) {
  if (v == null || v === '') return d;
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return d; }
}

export const slugify = (s) =>
  String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

export const escHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const bad = (msg) => new HttpError(400, msg);
export const notFound = (msg = 'Not found') => new HttpError(404, msg);

// ---------- CSV (RFC 4180) ----------
export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  const s = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}

// Rows -> objects keyed by lower-cased header.
export function csvObjects(text) {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

// Spreadsheet formula guard: a cell starting with = + - @ is prefixed with a quote.
export function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
export const toCsv = (rows, cols) =>
  [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n');

// ---------- Time zones (IANA, DST-aware) ----------
const dtfCache = new Map();
function dtf(tz) {
  if (!dtfCache.has(tz)) {
    dtfCache.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
    }));
  }
  return dtfCache.get(tz);
}
export function validTz(tz) {
  try { dtf(tz); return true; } catch { return false; }
}
const DOW = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
export function zonedParts(ms, tz = 'UTC') {
  const o = {};
  for (const p of dtf(tz).formatToParts(new Date(ms))) o[p.type] = p.value;
  return {
    y: +o.year, mo: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute,
    dow: DOW[o.weekday], key: `${o.year}-${o.month}-${o.day}`,
  };
}
function offsetAt(ms, tz) {
  const p = zonedParts(ms, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - Math.floor(ms / 60000) * 60000;
}
export function zonedToEpoch(y, mo, d, h, mi, tz = 'UTC') {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const a = guess - offsetAt(guess, tz), b = guess - offsetAt(a, tz);
  const fits = (t) => t + offsetAt(t, tz) === guess;
  // A time the clocks jump over fits neither: take the later one, so it moves forward.
  return fits(b) ? b : fits(a) ? a : Math.max(a, b);
}

// Text to be searched for with LIKE ... ESCAPE '\': its own % and _ mean only themselves.
export const likeText = (v) => String(v).replace(/[\\%_]/g, '\\$&');
// A real calendar day written 2026-01-31.
export const validDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toJSON()?.startsWith(d) === true;
export const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
export const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
export const int = (v, d = 0) => Math.trunc(num(v, d));
export const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));
