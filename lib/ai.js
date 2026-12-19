// Optional AI writing assistant (Claude). Off unless an API key is saved in Settings. Output is always a draft.
// Without a key, the app uses the local helper in text.js (templates, no AI).
import { setting } from './db.js';
import { safeFetch } from './fetcher.js';
import { NETWORKS } from './networks.js';
import { bad } from './util.js';

export const aiEnabled = () => !!setting('anthropic_key');

export async function rewrite({ text, instruction, network, brand }) {
  const key = setting('anthropic_key');
  if (!key) throw bad('Add an Anthropic API key in Settings to use AI writing.');
  const n = NETWORKS[network] || NETWORKS.other;
  const system = `You write social media posts for ${brand || 'a small brand'}. Write for ${n.label}. Hard limit: ${n.limit} characters. ` +
    'Plain, specific, human wording. Do not invent facts, numbers, quotes, offers or links that are not in the input. Return exactly 3 options separated by a line containing only ---. No preamble.';
  const res = await safeFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: setting('anthropic_model', 'claude-sonnet-5-5'), max_tokens: 900, system, messages: [{ role: 'user', content: `Instruction: ${instruction}\n\nPost draft:\n<draft>${text}</draft>` }] }),
  }, { timeout: 45000 });
  if (!res.ok) throw bad(`The AI service answered ${res.status}. Check the key in Settings.`);
  const data = await res.json();
  const out = (data.content || []).map((c) => c.text || '').join('').split(/\n-{3,}\n/).map((s) => s.trim()).filter(Boolean).slice(0, 3);
  return out.map((o) => o.slice(0, n.limit));
}
