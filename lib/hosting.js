// Settings for running PostAcross on a hosting service (Railway, Fly, a VPS) instead of on your own computer.
// Everything here is read from environment variables, so the same code runs both ways.
import './env.js';
import { checkPlan } from './plan.js';
const env = process.env;
export const HOSTED = env.POSTACROSS_HOSTED === '1' || !!env.RAILWAY_ENVIRONMENT || !!env.RAILWAY_PROJECT_ID;

// The address people on the internet use. Used for OAuth redirects, short links, review links and media addresses
// until a workspace sets its own public address.
export const PUBLIC_URL = (() => {
  const raw = env.POSTACROSS_PUBLIC_URL || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : '');
  try { return raw ? new URL(raw).origin : ''; } catch { return ''; }
})();

// Extra host names the server answers to: the public address plus POSTACROSS_HOSTS.
export const extraHosts = () => [
  ...String(env.POSTACROSS_HOSTS || '').split(','), PUBLIC_URL ? new URL(PUBLIC_URL).hostname : '',
].map((s) => s.trim().toLowerCase()).filter(Boolean);

// Behind a hosting proxy the real caller is the last address the proxy appended.
export function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  return (HOSTED && xff.length ? xff[xff.length - 1] : req.socket?.remoteAddress) || 'unknown';
}

// Slows down password guessing: 10 wrong passwords from one address locks it for 15 minutes.
const fails = new Map();
const WINDOW = 15 * 60 * 1000, MAX = 10;
export const locked = (ip) => { const f = fails.get(ip); return !!f && Date.now() - f.at < WINDOW && f.n >= MAX; };
export function failed(ip) {
  const f = fails.get(ip);
  if (!f || Date.now() - f.at >= WINDOW) fails.set(ip, { at: Date.now(), n: 1 }); else f.n++;
  if (fails.size > 5000) fails.clear();
}
export const cleared = (ip) => fails.delete(ip);

// Refuse to start on the internet without a password: an open copy would let anyone post as you.
export function checkStartup() {
  checkPlan();
  if (HOSTED && !env.POSTACROSS_PASSWORD) throw new Error('PostAcross is running on a host, so POSTACROSS_PASSWORD must be set. Add it to the service variables.');
  if (HOSTED && env.POSTACROSS_PASSWORD.length < 12) throw new Error('POSTACROSS_PASSWORD is too short for a public address. Use at least 12 characters.');
  if (HOSTED && env.POSTACROSS_ALLOW_PRIVATE) throw new Error('POSTACROSS_ALLOW_PRIVATE must not be set on a host.');
}
