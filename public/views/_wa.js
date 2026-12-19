// WhatsApp message templates: choose one to send, and write new ones for Meta to approve.
import { h, state, get, post, mount, guard, toast, modal, field, sel, icon } from '../ui.js';

const STATUS = { APPROVED: ['good', 'Approved'], PENDING: ['warn', 'In review'], REJECTED: ['bad', 'Rejected'], PAUSED: ['warn', 'Paused'], DISABLED: ['bad', 'Disabled'] };
const blanks = (body) => new Set([...String(body || '').matchAll(/\{\{(\d+)\}\}/g)].map((m) => m[1])).size;

async function load(account, fresh) {
  const r = await guard(() => get(`/accounts/${account.id}/whatsapp/templates${fresh ? '?fresh=1' : ''}`));
  return r ? r.templates : null;
}

// onPick receives {name, language, params}. hint explains what may go in the blanks.
export async function pickTemplate(account, { title = 'Send a template', ok = 'Send', hint = '', onPick }) {
  const list = await load(account);
  if (!list) return;
  const usable = list.filter((t) => t.sendable);
  if (!usable.length) return toast(list.length ? 'None of your templates are approved yet. Check their status under Accounts > WhatsApp templates.' : 'You have no templates yet. Create one under Accounts > WhatsApp templates.', true);
  let t = usable[0];
  const body = h('div'), inputs = [];
  const draw = () => {
    inputs.length = 0;
    mount(body,
      field('Template', sel(usable.map((x, i) => [i, `${x.name} (${x.language})`]), 0, (v) => { t = usable[+v]; draw(); })),
      h('div', { class: 'bubble me', style: { margin: '8px 0 12px', whiteSpace: 'pre-wrap' } }, t.body),
      ...Array.from({ length: t.params }, (_, i) => { const input = h('input', { type: 'text', 'aria-label': `Blank ${i + 1}`, placeholder: hint }); inputs.push(input); return field(`Fill in {{${i + 1}}}`, input); }));
  };
  draw();
  const close = modal(title, body, { actions: [{ label: 'Cancel' }, { label: ok, kind: 'primary', run: () => {
    const params = inputs.map((i) => i.value.trim());
    if (params.some((x) => !x)) { toast('Fill in every blank.', true); return false; }
    close(); onPick({ name: t.name, language: t.language, params, text: t.body });
    return false;
  } }] });
}

export async function manageTemplates(account) {
  const host = h('div');
  const draw = async (fresh) => {
    mount(host, h('p', { class: 'muted' }, 'Loading…'));
    const list = await load(account, fresh);
    if (!list) return mount(host, h('div', { class: 'note warn' }, 'Could not load the templates. Check the WhatsApp Business Account ID under Edit.'));
    mount(host,
      h('div', { class: 'row between', style: { marginBottom: '10px' } }, h('b', `${list.length} template${list.length === 1 ? '' : 's'}`),
        h('div', { class: 'row' }, h('button', { class: 'btn sm', onclick: () => draw(true) }, 'Refresh'), h('button', { class: 'btn sm primary', onclick: () => create() }, icon('plus', 14), 'New template'))),
      list.length ? h('div', { class: 'list' }, list.map((t) => { const [kind, text] = STATUS[t.status] || ['', t.status]; return h('div', { class: 'row', style: { alignItems: 'flex-start', flexWrap: 'nowrap', gap: '10px' } },
        h('div', { class: 'grow' }, h('b', `${t.name} `), h('span', { class: 'small muted' }, `${t.language} · ${String(t.category).toLowerCase()}`), h('div', { class: 'small', style: { whiteSpace: 'pre-wrap' } }, t.body),
          t.status === 'APPROVED' && !t.sendable ? h('div', { class: 'small muted' }, 'Has a picture, link or other part PostAcross cannot fill in yet.') : null),
        h('span', { class: 'status ' + kind }, text)); })) : h('p', { class: 'muted' }, 'No templates yet. WhatsApp only lets you start a chat, or reply after 24 hours, with an approved one.'));
  };
  const create = () => {
    const name = h('input', { type: 'text', placeholder: 'order_ready' }), language = h('input', { type: 'text', value: 'en_US' });
    const category = sel([['UTILITY', 'Utility (order or account updates)'], ['MARKETING', 'Marketing (offers, news)']], 'UTILITY');
    const text = h('textarea', { rows: 4, placeholder: 'Hi {{1}}, your order {{2}} is ready for pickup.' });
    const ex = h('div');
    const drawEx = () => { const n = blanks(text.value); const old = [...ex.querySelectorAll('input')].map((i) => i.value); mount(ex, ...Array.from({ length: n }, (_, i) => field(`Example for {{${i + 1}}}`, h('input', { type: 'text', value: old[i] || '', placeholder: i ? 'A12345' : 'Ada' })))); };
    text.addEventListener('input', drawEx);
    const close = modal('New template', h('div', {},
      h('div', { class: 'grid g2', style: { gap: '12px' } }, field('Name', name, 'Lowercase letters, numbers, underscores.'), field('Language', language, 'For example en_US or fr.')),
      field('Type', category), field('Message', text, 'Use {{1}}, {{2}} for the parts that change. Not at the very start or end. Up to 1,024 characters.'), ex,
      h('p', { class: 'hint' }, 'Meta reviews every template, usually within minutes to a day. Only approved ones can be sent.')),
    { actions: [{ label: 'Cancel' }, { label: 'Submit to Meta', kind: 'primary', run: async () => {
      const r = await guard(() => post(`/accounts/${account.id}/whatsapp/templates`, { name: name.value, language: language.value, category: category.value, body: text.value, examples: [...ex.querySelectorAll('input')].map((i) => i.value) }), 'Sent for review');
      if (r) { close(); draw(true); }
      return false;
    } }] });
  };
  modal(`WhatsApp templates: ${account.name}`, host, { wide: true });
  draw();
}
