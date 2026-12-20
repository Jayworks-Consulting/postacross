// The ONLY place outbound HTTP happens. Blocks private/loopback addresses (SSRF guard), limits redirects and time.
import './env.js';
import dns from 'node:dns/promises';
import net from 'node:net';

const allowPrivate = () => process.env.POSTACROSS_ALLOW_PRIVATE === '1';

export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l === '::1' || l === '::') return true;
    if (l.startsWith('::ffff:')) return isPrivateIp(l.slice(7));
    return /^f[cd]/.test(l) || /^fe[89ab]/.test(l);
  }
  return true;
}

async function guard(u) {
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http and https addresses are allowed');
  if (allowPrivate()) return;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) throw new Error('Private addresses are blocked');
  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((r) => r.address);
  if (!ips.length || ips.some(isPrivateIp)) throw new Error('Private addresses are blocked');
}

// For connections that are not web requests (mail): the same private-address block, returning the address to connect to.
export async function publicAddress(host) {
  const h = String(host || '').replace(/^\[|\]$/g, '');
  if (!h) throw new Error('No server address.');
  const ips = net.isIP(h) ? [h] : (await dns.lookup(h, { all: true })).map((r) => r.address);
  if (!ips.length || (!allowPrivate() && ips.some(isPrivateIp))) throw new Error('Private addresses are blocked');
  return ips[0];
}

export async function safeFetch(url, opts = {}, { timeout = 20000, maxRedirects = 3 } = {}) {
  let u = new URL(url);
  let o = { ...opts };
  for (let hop = 0; hop <= maxRedirects; hop++) {
    await guard(u);
    const res = await fetch(u, { ...o, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      u = new URL(res.headers.get('location'), u);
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
