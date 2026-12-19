// Pure text helpers: lengths, pre-publish checks, hashtags, sentiment (estimated), thread splitting, local writing helper.
import { NETWORKS } from './networks.js';

const seg = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : null;
export const URL_RE = /https?:\/\/[^\s<>"')\]]+/g;
export const HASHTAG_RE = /(^|\s)#([\p{L}\p{N}_]{2,60})/gu;

export const graphemes = (s) => (seg ? [...seg.segment(s)].length : [...s].length);

// X counts every link as 23 characters; other networks count what is typed.
export function lengthFor(network, text) {
  const t = String(text || '');
  const n = NETWORKS[network];
  if (n?.urlWeight) {
    let len = graphemes(t.replace(URL_RE, ''));
    len += (t.match(URL_RE) || []).length * n.urlWeight;
    return len;
  }
  return graphemes(t);
}

export const hashtagsIn = (t) => [...String(t || '').matchAll(HASHTAG_RE)].map((m) => m[2].toLowerCase());
export const urlsIn = (t) => String(t || '').match(URL_RE) || [];

// Checks run before scheduling. Each item: {level:'error'|'warn'|'info', msg}. Errors block; warns advise.
export function checkPost({ network, text, mediaCount = 0, mediaMimes = [], altMissing = 0 }) {
  const out = [];
  const n = NETWORKS[network] || NETWORKS.other;
  const len = lengthFor(network, text);
  if (!String(text || '').trim() && !mediaCount) out.push({ level: 'error', msg: 'Nothing to post: add text or media.' });
  if (len > n.limit) out.push({ level: 'error', msg: `${len - n.limit} over the ${n.label} limit of ${n.limit} characters.` });
  else if (len > n.limit * 0.9 && n.limit < 1000) out.push({ level: 'info', msg: `${n.limit - len} characters left.` });
  if (n.needsMedia && !mediaCount) out.push({ level: 'warn', msg: `${n.label} posts normally need an image or video.` });
  const tags = hashtagsIn(text).length;
  if (n.hashtags >= 0 && tags > n.hashtags) out.push({ level: 'warn', msg: `${tags} hashtags; around ${n.hashtags || 0} or fewer reads better on ${n.label}.` });
  if (altMissing > 0) out.push({ level: 'warn', msg: `${altMissing} image${altMissing > 1 ? 's have' : ' has'} no alt text.` });
  if (network === 'instagram' && urlsIn(text).length) out.push({ level: 'info', msg: 'Links in Instagram captions are not clickable; use the link in bio.' });
  if (/\b(click here|buy now|limited time)\b/i.test(text || '') && len < 60) out.push({ level: 'info', msg: 'Very short and pushy; a little context usually helps.' });
  return out;
}

// ---------- Sentiment: simple word lists. ESTIMATE only, always labelled so. ----------
const POS = 'love loved loving great amazing awesome fantastic excellent perfect best good happy thanks thank wonderful brilliant delicious beautiful recommend recommended helpful fast easy enjoy enjoyed nice cool win super favourite favorite fire legit congrats'.split(' ');
const NEG = 'hate hated terrible awful worst bad poor slow broken disappointed disappointing refund scam angry annoyed annoying rude late missing waste useless never problem issue complaint cancel cancelled unhappy disgusting fake overpriced expensive error bug fail failed'.split(' ');
export function sentiment(text) {
  const words = String(text || '').toLowerCase().match(/[a-z']+/g) || [];
  let s = 0;
  words.forEach((w, i) => {
    const neg = ['not', 'no', "isn't", "don't", "didn't", "wasn't", 'never'].includes(words[i - 1]);
    if (POS.includes(w)) s += neg ? -1 : 1;
    if (NEG.includes(w)) s += neg ? 1 : -1;
  });
  return s >= 1 ? 'positive' : s <= -1 ? 'negative' : 'neutral';
}

// ---------- Thread splitting ----------
export function splitThread(text, limit = 280) {
  const clean = String(text || '').trim();
  if (graphemes(clean) <= limit) return [clean];
  const sentences = clean.match(/[^.!?\n]+[.!?]*\s*|\n+/g) || [clean];
  const parts = [];
  let cur = '';
  for (const s of sentences) {
    if (graphemes(cur + s) > limit - 7) {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
      let rest = s;
      while (graphemes(rest) > limit - 7) {
        const cut = rest.lastIndexOf(' ', limit - 8);
        const at = cut > 20 ? cut : limit - 8;
        parts.push(rest.slice(0, at).trim());
        rest = rest.slice(at);
      }
      cur = rest;
    } else cur += s;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts.map((p, i) => `${p} (${i + 1}/${parts.length})`);
}

// ---------- Local writing helper (no AI, deterministic templates) ----------
export function shorten(text, limit) {
  const t = String(text || '').trim();
  if (graphemes(t) <= limit) return t;
  const s = [...t];
  let cut = s.slice(0, limit - 1).join('');
  const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  if (lastStop > limit * 0.5) return cut.slice(0, lastStop + 1);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > limit * 0.5 ? cut.slice(0, lastSpace) : cut) + '…';
}

const HOOKS = ['Quick question:', 'Here is something worth knowing:', 'Nobody tells you this:', 'Small change, big difference:', 'Thinking about this lately:'];
const CTAS = ['What would you add? Tell us below.', 'Save this for later.', 'Share this with someone who needs it.', 'Want more like this? Follow along.', 'Questions? Send us a message.'];

export function helper(action, text, { network = 'other', topic = '' } = {}) {
  const limit = (NETWORKS[network] || NETWORKS.other).limit;
  const t = String(text || '').trim();
  switch (action) {
    case 'shorten': return [shorten(t, limit)];
    case 'hook': return HOOKS.map((h) => `${h} ${t}`);
    case 'cta': return CTAS.map((c) => `${t}\n\n${c}`);
    case 'thread': return splitThread(t, limit);
    case 'hashtags': return [suggestHashtags(`${t} ${topic}`).map((h) => '#' + h).join(' ')];
    case 'variants': return [shorten(t, limit), `${HOOKS[0]} ${shorten(t, limit - 20)}`, `${shorten(t, limit - 60)}\n\n${CTAS[0]}`];
    default: return [t];
  }
}

const STOP = new Set('the a an and or but if then of to in on at for with from by is are was were be been it its this that these those you your we our they their i me my as not no so do does did have has had will would can could should just about into out up down over than too very more most also how what when where who why which'.split(' '));
export function suggestHashtags(text, max = 6) {
  const freq = new Map();
  for (const w of String(text || '').toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []) {
    if (!STOP.has(w) && !/^\d+$/.test(w)) freq.set(w, (freq.get(w) || 0) + 1);
  }
  return [...freq.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).slice(0, max).map(([w]) => w);
}

export const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'there';
export const fill = (tpl, vars) => String(tpl || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => vars[k] ?? '');
