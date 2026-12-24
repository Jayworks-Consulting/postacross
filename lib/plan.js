// Plan limits for copies we host. A host sets POSTACROSS_PLAN (standard, team, pro or ultimate); customers cannot change it.
// Unset means no limits, which is how a copy you run yourself behaves: the code is open source, so limits there could be edited out.
// Over the limit, nothing is removed. Adding more channels or people is refused with a clear message.
import './env.js';
import { get } from './db.js';
import { NETWORKS } from './networks.js';
import { HttpError } from './util.js';

export const PLANS = {
  standard: { label: 'Standard', channels: 5, members: 1 },
  team: { label: 'Team', channels: 10, members: Infinity },
  pro: { label: 'Pro', channels: 30, members: Infinity },
  ultimate: { label: 'Ultimate', channels: 100, members: Infinity },
};
const key = () => String(process.env.POSTACROSS_PLAN || '').trim().toLowerCase();
export const current = () => PLANS[key()] || null;

// A typo must not silently remove the limits.
export function checkPlan() {
  if (key() && !PLANS[key()]) throw new Error(`POSTACROSS_PLAN must be one of: ${Object.keys(PLANS).join(', ')}.`);
}

// Messaging-only accounts (WhatsApp) cannot be post targets, so they do not count as channels.
const postable = Object.keys(NETWORKS).filter((n) => !NETWORKS[n].messaging);
// Switched-off accounts do not count (one with posts cannot be deleted, only switched off), and nor do the sample
// workspace's practice accounts, which post nowhere.
const PRACTICE = "adapter='sandbox' AND ws IN (SELECT id FROM workspaces WHERE is_sample=1)";
const channelCount = () => get(`SELECT COUNT(*) n FROM accounts WHERE active=1 AND NOT (${PRACTICE}) AND network IN (${postable.map(() => '?').join(',')})`, ...postable).n;
export const countsAsChannel = (a) => !!a.active && !(a.adapter === 'sandbox' && !!get('SELECT 1 x FROM workspaces WHERE id=? AND is_sample=1', a.ws));
const memberCount = () => get('SELECT COUNT(*) n FROM members').n;
const lim = (n) => (n === Infinity ? null : n);

export function usage() {
  const p = current();
  return p ? { plan: key(), label: p.label, channels: { used: channelCount(), limit: lim(p.channels) }, members: { used: memberCount(), limit: lim(p.members) } } : null;
}
export function assertChannelRoom(network) {
  const p = current();
  if (!p || NETWORKS[network]?.messaging) return;
  if (channelCount() >= p.channels) throw new HttpError(403, `Your ${p.label} plan includes ${p.channels} channels, and they are all in use. Upgrade your plan to add more.`);
}
export function assertMemberRoom() {
  const p = current();
  if (!p) return;
  if (memberCount() >= p.members) throw new HttpError(403, p.members === 1
    ? `Your ${p.label} plan is for one person. Upgrade to Team to add people.`
    : `Your ${p.label} plan includes ${p.members} people, and they are all in use. Upgrade your plan to add more.`);
}
