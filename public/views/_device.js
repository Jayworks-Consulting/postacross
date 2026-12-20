// The "notifications on this device" card in Settings > Alerts.
import { h, post, del, guard, toast } from '../ui.js';

const hex = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12);
const bytes = (b64) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const apple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const deviceName = () => {
  const ua = navigator.userAgent;
  const what = /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android phone' : /Windows/.test(ua) ? 'Windows computer' : /Mac/.test(ua) ? 'Mac' : 'Device';
  const app = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'browser';
  return `${what}, ${app}`;
};

// Why this browser cannot receive notifications here, or '' if it can.
function blocker() {
  if (!window.isSecureContext) return 'Phones only allow this over https. Open PostAcross at your public https address (Settings > Publishing), not a plain http one.';
  if (apple() && !installed()) return 'On iPhone and iPad, first add PostAcross to the Home Screen (Share > Add to Home Screen), then open it from that icon and come back here.';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'This browser cannot receive notifications. Try Chrome, Edge, Firefox or Safari.';
  if (Notification.permission === 'denied') return 'Notifications are blocked for this site. Allow them in the browser or phone settings, then reload.';
  return '';
}

async function turnOn(key) {
  if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications were not allowed.');
  await navigator.serviceWorker.register('/sw.js');
  const reg = await navigator.serviceWorker.ready;
  const options = { userVisibleOnly: true, applicationServerKey: bytes(key) };
  let sub;
  try { sub = await reg.pushManager.subscribe(options); }
  catch { // An old subscription made with a different key has to go first.
    await (await reg.pushManager.getSubscription())?.unsubscribe();
    try { sub = await reg.pushManager.subscribe(options); } catch (e) {
      // The browser asks its maker's notification service to register the device; this is that step failing.
      if (/push service/i.test(e.message)) throw new Error('Your browser could not register with its notification service. Turn off any VPN or ad blocker, try mobile data, or use the ntfy app below. In Brave, switch on “Use Google services for push messaging”.');
      throw e;
    }
  }
  await post('/alerts/devices', { subscription: sub.toJSON(), name: deviceName() });
  return true;
}

export async function deviceCard(a, redraw, group) {
  // The screens load from disk, so after an update they can be newer than the program still running.
  if (!a.devices) return group('Notifications on your phone or computer', '', h('div', { class: 'note' }, 'PostAcross was updated but the old copy is still running. Close it, start it again, then reload this page.'));
  const why = blocker();
  let mine = '';
  // A browser that cannot say whether it is subscribed must not stop the Alerts tab from opening.
  if (!why) try { const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription(); if (sub) mine = await hex(sub.endpoint); } catch { /* treated as not yet on */ }
  const here = a.devices.some((d) => d.id === mine);
  return group('Notifications on your phone or computer', 'Turn this on from each phone or computer that should be told. Notifications show counts only. To install PostAcross like an app, use your browser’s “Install app” or “Add to Home Screen”.',
    why ? h('div', { class: 'note' }, why) : null,
    a.devices.map((d) => h('div', { class: 'row between', style: { gap: '8px', marginTop: '8px' } },
      h('span', {}, d.name, d.id === mine ? h('span', { class: 'badge good', style: { marginLeft: '8px' } }, 'This one') : null),
      h('button', { class: 'btn sm ghost', 'aria-label': `Stop notifying ${d.name}`, onclick: async () => { if (await guard(() => del(`/alerts/devices/${d.id}`), 'Removed')) redraw(); } }, 'Remove'))),
    h('div', { class: 'row', style: { marginTop: '12px', gap: '8px' } },
      !why && !here ? h('button', { class: 'btn primary', onclick: async (e) => { e.target.disabled = true; if (await guard(() => turnOn(a.key), 'Notifications are on')) redraw(); else e.target.disabled = false; } }, 'Turn on for this device') : null,
      a.devices.length ? h('button', { class: 'btn', onclick: async () => { if (await guard(() => post('/alerts/test', { channel: 'device' }))) toast('Test sent'); } }, 'Send a test') : null));
}
