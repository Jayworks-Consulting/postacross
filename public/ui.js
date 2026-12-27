// UI primitives. Elements are built with h() and text nodes, never innerHTML, so stored text can't inject markup.
import { icon } from './icons.js';
export { icon };
export const state = { boot: null, ws: null, member: null, accounts: [], cache: {} };

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'disabled' || k === 'indeterminate') el[k] = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  const add = (x) => {
    if (x == null || x === false) return;
    if (Array.isArray(x)) x.forEach(add);
    else el.append(x instanceof Node ? x : document.createTextNode(String(x)));
  };
  kids.forEach(add);
  return el;
}
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const clear = (el) => { while (el.firstChild) el.firstChild.remove(); return el; };
// Screens are redrawn by rebuilding them, so whoever is using the keyboard is put back where they were.
const spot = (x) => x.getAttribute('aria-label') || x.textContent.trim();
export const mount = (el, ...kids) => {
  const was = document.activeElement, had = was && was !== el && el.contains(was) && spot(was);
  const nth = had ? [...el.querySelectorAll(was.tagName)].filter((x) => spot(x) === had).indexOf(was) : -1;
  clear(el); kids.flat(Infinity).forEach((k) => k != null && k !== false && el.append(k));
  if (had && document.activeElement === document.body) [...el.querySelectorAll(was.tagName)].filter((x) => spot(x) === had)[nth]?.focus({ preventScroll: true });
  return el;
};

// ---------- API ----------
const sending = new Map(); // a second click or Enter while the same request is on its way joins it
export function api(method, path, body, opts = {}) {
  if (method === 'GET' || opts.raw) return call(method, path, body, opts);
  const key = `${method} ${path} ${JSON.stringify(body || {})}`;
  if (!sending.has(key)) sending.set(key, call(method, path, body, opts).finally(() => sending.delete(key)));
  return sending.get(key);
}
async function call(method, path, body, opts) {
  let url = '/api' + path;
  if (method === 'GET' && body) { const q = new URLSearchParams(Object.entries(body).filter(([, v]) => v !== undefined && v !== null && v !== '')); if ([...q].length) url += (path.includes('?') ? '&' : '?') + q; }
  const headers = { 'x-postacross': '1', 'x-ws': String(state.ws?.id || ''), 'x-member': String(state.member?.id || ''), ...(opts.headers || {}) };
  const init = { method, headers };
  if (method !== 'GET' && !opts.raw) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(body || {}); }
  if (opts.raw) init.body = body;
  const res = await fetch(url, init);
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  // Signed out elsewhere, or the session ran out: reloading shows the sign-in page.
  if (res.status === 401 && state.boot?.signin) location.reload();
  if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
  return data;
}
export const get = (p, q) => api('GET', p, q);
export const post = (p, b) => api('POST', p, b);
export const put = (p, b) => api('PUT', p, b);
export const del = (p, b) => api('DELETE', p, b);

// ---------- Feedback ----------
export function toast(msg, bad = false) {
  const t = h('div', { class: 'toast' + (bad ? ' bad' : ''), role: bad ? 'alert' : 'status' }, icon(bad ? 'alert' : 'check'), h('span', {}, msg));
  $('#toasts').append(t);
  setTimeout(() => t.remove(), bad ? 7000 : 3200);
}
export async function guard(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg); return r; } catch (e) { toast(e.message || 'Something went wrong', true); return undefined; }
}

const stack = []; // open dialogs, so Escape and Tab only act on the top one
const FOCUSABLE = 'button:not([disabled]),[href],input:not([disabled]):not([type=hidden]):not(.hidden),select:not([disabled]),textarea:not([disabled]),summary';
export function modal(title, body, { actions = [], wide = false, onClose, bare = false, className = '' } = {}) {
  const prev = document.activeElement;
  let closed = false;
  const close = () => { if (closed) return; closed = true; window.removeEventListener('hashchange', close); scrim.remove(); stack.splice(stack.indexOf(close), 1); document.removeEventListener('keydown', onKey); if (!stack.length) document.body.style.overflow = ''; onClose?.(); prev?.focus?.(); };
  const onKey = (e) => {
    if (stack[stack.length - 1] !== close) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    if (e.key === 'Tab') {
      const f = [...box.querySelectorAll(FOCUSABLE)].filter((x) => x.offsetParent !== null);
      if (!f.length) return;
      if (e.shiftKey && (document.activeElement === f[0] || document.activeElement === box)) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  };
  const box = h('div', { class: `modal${wide ? ' wide' : ''} ${className}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1' },
    bare ? body : [h('div', { class: 'modal-h' }, h('h2', title), h('button', { class: 'btn ghost icon', 'aria-label': 'Close', onclick: close }, icon('close'))),
      h('div', { class: 'modal-b' }, body),
      actions.length ? h('div', { class: 'modal-f' }, actions.map((a) => h('button', { class: 'btn ' + (a.kind || (a.label === 'Cancel' ? 'ghost' : '')), onclick: async (e) => {
        const btn = e.currentTarget; btn.disabled = true;
        const r = await a.run?.(e, close); btn.disabled = false;
        if (a.close !== false && r !== false) close();
      } }, a.label))) : null]);
  const scrim = h('div', { class: 'scrim', onmousedown: (e) => { if (e.target === scrim) close(); } }, box);
  document.body.append(scrim);
  document.body.style.overflow = 'hidden';
  stack.push(close);
  document.addEventListener('keydown', onKey);
  window.addEventListener('hashchange', close); // Back and Forward must not leave a window from another screen
  (box.querySelector('input:not([type=radio]):not([type=checkbox]):not(.hidden),textarea') || box.querySelector('.modal-f .primary') || box)?.focus?.();
  return close;
}
export const confirmBox = (msg, label = 'Confirm', kind = 'danger') => new Promise((res) => {
  let done = false;
  modal('Please confirm', h('p', msg), { actions: [{ label: 'Cancel', run: () => { done = true; res(false); } }, { label, kind, run: () => { done = true; res(true); } }], onClose: () => { if (!done) res(false); } });
});
// In-app replacement for the browser's prompt(). Resolves to the text, or null if cancelled.
export const promptBox = (title, { label = '', value = '', placeholder = '', hint = '', ok = 'Save', multiline = false, required = false } = {}) => new Promise((res) => {
  let done = false;
  const input = multiline ? h('textarea', { rows: 4, placeholder }) : h('input', { type: 'text', placeholder });
  input.value = value;
  const finish = () => { if (required && !input.value.trim()) { input.focus(); return false; } done = true; res(input.value); };
  const close = modal(title, field(label, input, hint), { actions: [{ label: 'Cancel' }, { label: ok, kind: 'primary', run: finish }], onClose: () => { if (!done) res(null); } });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (!multiline || e.ctrlKey || e.metaKey) && finish() !== false) close(); });
});

// A small "more actions" menu anchored to a button. items: [{label, icon, run, danger}]
export function menu(anchor, items) {
  const prev = document.activeElement;
  const off = () => { el.remove(); document.removeEventListener('mousedown', out, true); document.removeEventListener('keydown', key, true); window.removeEventListener('hashchange', off); };
  const out = (e) => { if (!el.contains(e.target)) off(); };
  const key = (e) => {
    const b = [...el.querySelectorAll('button')], i = b.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); off(); prev?.focus?.(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); b[(i + 1) % b.length].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); b[(i - 1 + b.length) % b.length].focus(); }
    if (e.key === 'Tab') off();
  };
  const el = h('div', { class: 'menu', role: 'menu' }, items.filter(Boolean).map((it) => h('button', { role: 'menuitem', class: it.danger ? 'danger' : '', onclick: () => { off(); it.run(); } }, it.icon ? icon(it.icon) : null, it.label)));
  document.body.append(el);
  const a = anchor.getBoundingClientRect(), m = el.getBoundingClientRect();
  el.style.left = Math.max(8, Math.min(a.right - m.width, innerWidth - m.width - 8)) + 'px';
  el.style.top = (a.bottom + m.height + 8 > innerHeight ? Math.max(8, a.top - m.height - 6) : a.bottom + 6) + 'px';
  document.addEventListener('mousedown', out, true); document.addEventListener('keydown', key, true); window.addEventListener('hashchange', off);
  el.querySelector('button')?.focus();
}
export const skeleton = () => h('div', { 'aria-busy': 'true', 'aria-label': 'Loading' },
  h('div', { class: 'sk', style: { height: '30px', width: '220px', marginBottom: '22px' } }),
  h('div', { class: 'grid g4', style: { marginBottom: '16px' } }, [1, 2, 3, 4].map(() => h('div', { class: 'sk', style: { height: '112px' } }))),
  h('div', { class: 'sk', style: { height: '280px' } }));

// Coloured initial tile for a network (deliberately not the networks' trademark logos).
const SHORT = { instagram: 'Ig', facebook: 'Fb', x: 'X', linkedin: 'in', tiktok: 'Tt', pinterest: 'P', youtube: 'Yt', threads: '@', mastodon: 'M', bluesky: 'Bs', telegram: 'Tg', discord: 'Dc', google_business: 'G' };
export const netTile = (n, size = 40) => h('span', { class: 'tile', 'aria-hidden': 'true', style: { background: state.boot?.networks?.[n]?.color || '#64748b', width: size + 'px', height: size + 'px', fontSize: size * 0.36 + 'px' } }, SHORT[n] || '•');

// ---------- Formatting ----------
const tz = () => state.ws?.tz || 'UTC';
export const fmtDateTime = (ms, opts = {}) => (ms ? new Intl.DateTimeFormat(undefined, { timeZone: tz(), weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...opts }).format(ms) : '');
export const fmtDate = (ms, opts = {}) => (ms ? new Intl.DateTimeFormat(undefined, { timeZone: tz(), month: 'short', day: 'numeric', ...opts }).format(ms) : '');
export const fmtTime = (ms) => new Intl.DateTimeFormat(undefined, { timeZone: tz(), hour: 'numeric', minute: '2-digit' }).format(ms);
export const fmtNum = (n) => (n == null ? 'n/a' : Number(n).toLocaleString());
export const fmtPct = (n, d = 1) => (n == null ? 'n/a' : (n * 100).toFixed(d) + '%');
export function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now'; if (s < 3600) return Math.floor(s / 60) + 'm ago'; if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  if (s < 86400 * 14) return Math.floor(s / 86400) + 'd ago'; return fmtDate(ms);
}
export function dur(ms) { if (ms == null) return 'n/a'; return ms < 3600000 ? Math.max(1, Math.round(ms / 60000)) + ' min' : ms < 86400000 ? (ms / 3600000).toFixed(1) + ' h' : (ms / 86400000).toFixed(1) + ' d'; }

// Time zone maths (mirrors the server)
const dtfs = {};
function parts(ms, z) {
  dtfs[z] ||= new Intl.DateTimeFormat('en-US', { timeZone: z, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' });
  const o = {}; for (const p of dtfs[z].formatToParts(new Date(ms))) o[p.type] = p.value;
  return { y: +o.year, mo: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(o.weekday) };
}
export const zparts = (ms) => parts(ms, tz());
const off = (ms, z) => { const p = parts(ms, z); return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - Math.floor(ms / 60000) * 60000; };
export function zToEpoch(y, mo, d, hh, mi) {
  const z = tz(), g = Date.UTC(y, mo - 1, d, hh, mi), a = g - off(g, z), b = g - off(a, z), fits = (t) => t + off(t, z) === g;
  return fits(b) ? b : fits(a) ? a : Math.max(a, b);
}
export const pad = (n) => String(n).padStart(2, '0');
export function toInput(ms) { const p = zparts(ms); return `${p.y}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`; }
export function fromInput(v) { const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v || ''); return m ? zToEpoch(+m[1], +m[2], +m[3], +m[4], +m[5]) : null; }
export const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const hourLabel = (h) => (h === 0 ? '12a' : h < 12 ? h + 'a' : h === 12 ? '12p' : h - 12 + 'p');

// ---------- Small components ----------
export const netInfo = (n) => state.boot?.networks?.[n] || { label: n, color: '#64748b', limit: 5000 };
export const netChip = (n, text) => h('span', { class: 'row', style: { gap: '6px', display: 'inline-flex' } }, h('i', { class: 'dot', style: { background: netInfo(n).color } }), text ?? netInfo(n).label);
export const STATUS = {
  draft: ['Draft', ''], pending_approval: ['Needs approval', 'warn'], approved: ['Approved', 'info'], scheduled: ['Scheduled', 'info'], published: ['Published', 'good'], partial: ['Partly failed', 'bad'],
  failed: ['Failed', 'bad'], rejected: ['Changes requested', 'bad'], manual_due: ['Post by hand', 'warn'], pending: ['Waiting', ''], sending: ['Sending', 'info'], interrupted: ['Check before retrying', 'bad'],
};
export const statusBadge = (s) => h('span', { class: 'badge ' + (STATUS[s]?.[1] || '') }, STATUS[s]?.[0] || s);
export const avatar = (name, color, size = 28) => h('span', { class: 'pv-av', style: { background: color || '#64748b', width: size + 'px', height: size + 'px', fontSize: size * 0.42 + 'px' }, 'aria-hidden': 'true' }, (name || '?').trim()[0]?.toUpperCase());
export const empty = (title, text, action, ico = 'file') => h('div', { class: 'empty' }, h('div', { class: 'ico' }, icon(ico)), h('h3', title), text ? h('p', text) : null, action || null);
let fieldNo = 0;
export const field = (label, input, hint) => {
  // Ties the label to the control, so it is read out and clicking it lands in the box.
  const host = [input].flat().find((x) => x instanceof Element);
  const control = host?.matches('input,select,textarea') ? host : host?.querySelector('input,select,textarea');
  if (control && !control.id) control.id = 'f' + ++fieldNo;
  return h('div', { class: 'field' }, label ? h('label', { for: control?.id }, label) : null, input, hint ? h('div', { class: 'hint' }, hint) : null);
};
// A real button in front of the hidden file box, so it can be reached by keyboard.
export const pickFile = (attrs, cls) => { const input = h('input', { type: 'file', class: 'hidden', ...attrs }); return [h('button', { type: 'button', class: cls, onclick: () => input.click() }, icon('upload', 14), 'Choose file'), input]; };
// The list of attachments does not say which are videos, so a picture that will not load is tried as one.
export const mediaThumb = (id, attrs = {}) => h('img', { alt: '', ...attrs, src: `/media/${id}/x`, onerror: (e) => e.target.replaceWith(h('video', { class: attrs.class, src: `/media/${id}/x`, muted: true, preload: 'metadata', 'aria-label': 'Attached video' })) });
export function pageHead(title, sub, ...actions) { return h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', title), sub ? h('p', sub) : null), h('div', { class: 'row' }, actions)); }
export function tabs(items, active, onPick) {
  return h('div', { class: 'tabs', role: 'tablist' }, items.map(([k, label]) => h('button', { role: 'tab', 'aria-selected': String(k === active), onclick: () => onPick(k) }, label)));
}
export const sel = (opts, value, onchange, attrs = {}) => h('select', { ...attrs, onchange: (e) => onchange?.(e.target.value) }, opts.map(([v, l]) => h('option', { value: v, selected: String(v) === String(value) }, l)));
export const copy = async (text) => { try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Copy failed. Select the text and copy it by hand.', true); } };
export const download = (name, text, type = 'text/plain') => { const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name }); document.body.append(a); a.click(); a.remove(); };
export const basis = (t) => h('p', { class: 'basis' }, t);
export const sourceBadge = (src) => (src === 'sample' ? h('span', { class: 'badge warn', title: 'Generated demo figure' }, 'sample') : src ? h('span', { class: 'badge', title: 'Where these figures came from' }, src) : null);

// ---------- Charts (SVG, theme colours via CSS variables) ----------
const NS = 'http://www.w3.org/2000/svg';
const s = (tag, a = {}, ...kids) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); kids.forEach((k) => e.append(k instanceof Node ? k : document.createTextNode(k))); return e; };
export function barChart(data, { height = 140, label = (d) => d.label, value = (d) => d.value, color = 'var(--accent)', fmt = fmtNum, title = 'Bar chart' } = {}) {
  const W = 600, H = height, pb = 22, max = Math.max(1, ...data.map(value));
  const bw = W / Math.max(1, data.length);
  const svg = s('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': title });
  [0.5, 1].forEach((f) => svg.append(s('line', { class: 'grid', x1: 0, x2: W, y1: (H - pb) * (1 - f) + 2, y2: (H - pb) * (1 - f) + 2 })));
  const step = Math.ceil(data.length / 8);
  data.forEach((d, i) => {
    const hh = (value(d) / max) * (H - pb - 4);
    svg.append(s('rect', { x: i * bw + bw * 0.15, y: H - pb - hh, width: bw * 0.7, height: Math.max(1, hh), rx: 3, fill: d.color || color }, s('title', {}, `${label(d)}: ${fmt(value(d))}`)));
    if (i % step === 0) svg.append(s('text', { x: i * bw + bw / 2, y: H - 6, 'text-anchor': 'middle' }, label(d)));
  });
  return svg;
}
export function lineChart(series, { height = 160, title = 'Line chart', fmt = fmtNum } = {}) {
  const W = 600, H = height, pb = 22, pl = 4;
  const all = series.flatMap((x) => x.points); if (!all.length) return h('div', { class: 'muted small' }, 'No data yet.');
  const xs = [...new Set(all.map((p) => p.x))].sort(); const ys = all.map((p) => p.y);
  let lo = Math.min(...ys), hi = Math.max(...ys); if (lo === hi) { lo -= 1; hi += 1; } const pad2 = (hi - lo) * 0.1; lo -= pad2; hi += pad2;
  const X = (x) => pl + (xs.indexOf(x) / Math.max(1, xs.length - 1)) * (W - pl * 2), Y = (y) => 4 + (1 - (y - lo) / (hi - lo)) * (H - pb - 8);
  const svg = s('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': title });
  [0, 0.5, 1].forEach((f) => svg.append(s('line', { class: 'grid', x1: 0, x2: W, y1: 4 + f * (H - pb - 8), y2: 4 + f * (H - pb - 8) })));
  series.forEach((ser) => {
    const pts = ser.points.slice().sort((a, b) => (a.x < b.x ? -1 : 1));
    svg.append(s('polyline', { fill: 'none', stroke: ser.color || 'var(--accent)', 'stroke-width': 2, 'stroke-linejoin': 'round', points: pts.map((p) => `${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(' ') }));
    const last = pts[pts.length - 1]; svg.append(s('circle', { cx: X(last.x), cy: Y(last.y), r: 3.5, fill: ser.color || 'var(--accent)' }, s('title', {}, `${ser.name}: ${fmt(last.y)}`)));
  });
  svg.append(s('text', { x: 0, y: H - 6 }, xs[0]), s('text', { x: W, y: H - 6, 'text-anchor': 'end' }, xs[xs.length - 1]));
  return svg;
}
