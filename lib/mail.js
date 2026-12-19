// A small SMTP client for alert emails. The connection is always encrypted (implicit TLS, or STARTTLS), and private
// addresses are refused, the same as for web requests. POSTACROSS_ALLOW_PRIVATE=1 lets tests use a plain local server.
import './env.js';
import net from 'node:net';
import tls from 'node:tls';
import { publicAddress } from './fetcher.js';

export const emailOk = (v) => /^[^\s<>@,;:"\\]+@[^\s<>@,;:"\\]+\.[^\s<>@,;:"\\]+$/.test(String(v || ''));
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

function reader(socket) {
  let buf = '', waiting = null, failed = null;
  const check = () => {
    if (!waiting) return;
    const m = /(^|\r\n)(\d{3}) [^\r\n]*\r\n/.exec(buf);
    if (m) { const text = buf.slice(0, m.index + m[0].length); buf = buf.slice(text.length); const w = waiting; waiting = null; w.ok({ code: +m[2], text }); }
    else if (failed) { const w = waiting; waiting = null; w.no(failed); }
  };
  socket.on('data', (d) => { buf += d; check(); });
  const end = (e) => { failed ||= e instanceof Error ? e : new Error('The mail server closed the connection.'); check(); };
  socket.on('error', end); socket.on('close', end);
  socket.setTimeout(20000, () => socket.destroy(new Error('The mail server did not answer in time.')));
  return () => new Promise((ok, no) => { waiting = { ok, no }; check(); });
}

export async function sendMail({ host, port, user, pass, from, to }, subject, body) {
  if (!emailOk(from) || !emailOk(to)) throw new Error('Check the email addresses.');
  const test = process.env.POSTACROSS_ALLOW_PRIVATE === '1';
  const ip = await publicAddress(host);
  const secure = +port === 465;
  let socket = secure && !test ? tls.connect({ host: ip, port: +port, servername: host }) : net.connect({ host: ip, port: +port });
  let read = reader(socket);
  const say = async (line, want, what) => {
    if (line !== null) socket.write(line + '\r\n');
    const r = await read();
    if (!want.includes(r.code)) throw new Error(`${what} was refused by the mail server (${r.code}). ${r.text.slice(4, 160).trim()}`);
    return r;
  };
  try {
    await say(null, [220], 'The connection');
    await say('EHLO postacross', [250], 'The greeting');
    if (!secure && !test) {
      await say('STARTTLS', [220], 'Encryption');
      socket.removeAllListeners('data');
      socket = tls.connect({ socket, servername: host });
      read = reader(socket);
      await say('EHLO postacross', [250], 'The greeting');
    }
    if (user) await say('AUTH PLAIN ' + b64(`\0${user}\0${pass}`), [235], 'The sign-in');
    await say(`MAIL FROM:<${from}>`, [250], 'The sender');
    await say(`RCPT TO:<${to}>`, [250, 251], 'The recipient');
    await say('DATA', [354], 'The message');
    const head = [`From: PostAcross <${from}>`, `To: <${to}>`, `Subject: =?UTF-8?B?${b64(String(subject).replace(/[\r\n]+/g, ' '))}?=`, `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
      'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64'];
    await say(`${head.join('\r\n')}\r\n\r\n${b64(body).replace(/.{76}/g, '$&\r\n')}\r\n.`, [250], 'The message');
    socket.write('QUIT\r\n');
  } finally { socket.end(); }
}
