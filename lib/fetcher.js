// The ONLY place outbound HTTP happens. Blocks private/loopback addresses (SSRF guard), limits redirects and time.
import './env.js';
import dns from 'node:dns/promises';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { Readable, pipeline } from 'node:stream';

const allowPrivate = () => process.env.POSTACROSS_ALLOW_PRIVATE === '1';

export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224 ||
      (a === 198 && (b === 18 || b === 19)) || ip.startsWith('192.0.0.');
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l === '::1' || l === '::') return true;
    if (l.startsWith('::ffff:')) return isPrivateIp(l.slice(7));
    // NAT64 and 6to4 carry an IPv4 address inside, which could be a private one.
    return /^f[cd]/.test(l) || /^fe[89ab]/.test(l) || l.startsWith('64:ff9b:') || l.startsWith('2002:');
  }
  return true;
}

// Returns the addresses that passed, so the connection goes to one of them and nowhere else. Looking the name up a second
// time would let a hostile name answer "public" for the check and "private" for the connection (DNS rebinding).
async function guard(u, lookup = dns.lookup) {
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http and https addresses are allowed');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate() && (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal'))) throw new Error('Private addresses are blocked');
  const ips = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await lookup(host, { all: true });
  if (!ips.length || (!allowPrivate() && ips.some((r) => isPrivateIp(r.address)))) throw new Error('Private addresses are blocked');
  return ips;
}

// One request to an already-checked address. The host name is still what the certificate and the server see.
async function request(u, opts, ips, signal) {
  // Request turns any body (form, file, text) into bytes and works out its content type.
  const made = new Request(u, { method: opts.method || 'GET', headers: opts.headers, body: opts.body });
  const headers = Object.fromEntries(made.headers);
  const body = made.body ? Buffer.from(await made.arrayBuffer()) : null;
  if (body || !['GET', 'HEAD'].includes(made.method)) headers['content-length'] = String(body?.length || 0);
  headers.accept ||= '*/*';
  headers['user-agent'] ||= 'PostAcross';
  headers['accept-encoding'] = 'gzip, deflate, br';
  const res = await new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? https : http).request(u, {
      method: made.method, headers, signal, agent: false, // a fresh connection every time: nothing reused from an earlier check
      lookup: (_host, o, done) => (o.all ? done(null, ips) : done(null, ips[0].address, ips[0].family)),
    }, resolve);
    req.on('error', reject);
    req.end(body);
  });
  const out = new Headers();
  for (let i = 0; i < res.rawHeaders.length; i += 2) out.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
  const unzip = { gzip: zlib.createGunzip, br: zlib.createBrotliDecompress, deflate: zlib.createInflate }[res.headers['content-encoding']];
  const empty = made.method === 'HEAD' || [204, 205, 304].includes(res.statusCode);
  if (empty) res.resume();
  const stream = empty ? null : unzip ? pipeline(res, unzip(), () => {}) : res;
  return new Response(stream && Readable.toWeb(stream), { status: res.statusCode, headers: out });
}

// For connections that are not web requests (mail): the same private-address block, returning the address to connect to.
export async function publicAddress(host) {
  const h = String(host || '').replace(/^\[|\]$/g, '');
  if (!h) throw new Error('No server address.');
  const ips = net.isIP(h) ? [h] : (await dns.lookup(h, { all: true })).map((r) => r.address);
  if (!ips.length || (!allowPrivate() && ips.some(isPrivateIp))) throw new Error('Private addresses are blocked');
  return ips[0];
}

export async function safeFetch(url, opts = {}, { timeout = 20000, maxRedirects = 3, lookup } = {}) {
  let u = new URL(url);
  let o = { ...opts };
  const signal = AbortSignal.timeout(timeout);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await request(u, o, await guard(u, lookup), signal);
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      await res.body?.cancel();
      const next = new URL(res.headers.get('location'), u);
      // A sign-in token is for the site it was meant for, not wherever that site sends us.
      if (next.origin !== u.origin) { const h = new Headers(o.headers); h.delete('authorization'); h.delete('cookie'); h.delete('x-api-key'); o = { ...o, headers: h }; }
      u = next;
      if ([301, 302, 303].includes(res.status)) o = { ...o, method: 'GET', body: undefined };
      continue;
    }
    return res;
  }
  throw new Error('Too many redirects');
}

export async function readText(res, max = 3e6) {
  const chunks = []; let size = 0;
  for await (const ch of res.body || []) { chunks.push(ch); size += ch.length; if (size >= max) break; } // stop downloading at the cap
  return Buffer.concat(chunks).subarray(0, max).toString('utf8');
}
