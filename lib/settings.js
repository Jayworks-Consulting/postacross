// Settings that belong to one post on one account: a Pinterest board, a YouTube title and visibility, a Google Business button.
// The description of each field is sent to the screen, and the same list decides what the server keeps, so nothing unknown is stored.
const sel = (...pairs) => pairs.map((p) => (Array.isArray(p) ? p : [p, p]));

// Facebook and Instagram stories are the same choice.
const STORY = [{ k: 'format', label: 'Post as', type: 'select', options: sel(['', 'Normal post'], ['story', 'Story']), hint: 'A story takes one picture or video, shows no caption and disappears after 24 hours.' }];

export const SCHEMAS = {
  facebook_page: STORY,
  instagram: STORY,
  pinterest: [
    { k: 'board', label: 'Board', type: 'choice', hint: 'Leave on the account’s board unless this pin belongs elsewhere.' },
    { k: 'title', label: 'Pin title', type: 'text', max: 100, hint: 'Blank uses the first line of the post.' },
    { k: 'link', label: 'Link', type: 'url', hint: 'Where the pin leads. Blank uses the first link in the text.' },
  ],
  youtube: [
    { k: 'title', label: 'Video title', type: 'text', max: 100, hint: 'Blank uses the first line of the post.' },
    { k: 'privacy', label: 'Who can watch', type: 'select', options: sel(['', 'Account default'], ['public', 'Everyone'], ['unlisted', 'Anyone with the link'], ['private', 'Only me']) },
    { k: 'made_for_kids', label: 'Made for kids?', type: 'select', options: sel(['', 'Account default'], ['no', 'No'], ['yes', 'Yes']), hint: 'YouTube requires an answer for every video.' },
    { k: 'tags', label: 'Tags', type: 'text', max: 400, hint: 'Separate with commas.' },
  ],
  google_business: [
    { k: 'cta', label: 'Button', type: 'select', options: sel(['', 'No button'], ['LEARN_MORE', 'Learn more'], ['BOOK', 'Book'], ['ORDER', 'Order online'], ['SHOP', 'Buy'], ['SIGN_UP', 'Sign up'], ['CALL', 'Call now']) },
    { k: 'cta_url', label: 'Button link', type: 'url', hint: 'Not needed for “Call now”.' },
  ],
  threads: [
    { k: 'reply_control', label: 'Who can reply', type: 'select', options: sel(['', 'Everyone'], ['accounts_you_follow', 'Accounts you follow'], ['mentioned_only', 'Only people you mention']) },
    { k: 'topic_tag', label: 'Topic', type: 'text', max: 50, hint: 'One topic, no full stops or &.' },
  ],
};

const URL_OK = /^https?:\/\/[^\s<>"']{3,2000}$/i;

// Keeps only known fields with valid values. Anything else is dropped, never trusted.
export function cleanSettings(adapter, raw, { choices = [] } = {}) {
  const out = {};
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  for (const f of SCHEMAS[adapter] || []) {
    const v = typeof src[f.k] === 'string' ? src[f.k].trim() : '';
    if (!v) continue;
    if (f.type === 'select') { if (f.options.some(([o]) => o && o === v)) out[f.k] = v; }
    else if (f.type === 'choice') { if (choices.some((c) => c.id === v)) out[f.k] = v; }
    else if (f.type === 'url') { if (URL_OK.test(v)) out[f.k] = v; }
    else out[f.k] = [...v.replace(/[<>]/g, '')].slice(0, f.max || 200).join('');
  }
  return out;
}

// What must be answered before this post can go out. cfg is the account's own settings.
export function missing(adapter, cfg, s, mediaCount) {
  if (s.format === 'story' && mediaCount !== 1) return 'A story needs exactly one picture or video.';
  if (adapter === 'pinterest' && !s.board && !cfg.choice) return 'Choose a board for the Pinterest pin.';
  if (adapter === 'youtube' && !s.made_for_kids && !['yes', 'no'].includes(String(cfg.made_for_kids || '').toLowerCase())) return 'Say whether the YouTube video is made for kids.';
  if (adapter === 'google_business' && s.cta && s.cta !== 'CALL' && !s.cta_url) return 'The Google Business button needs a link.';
  return '';
}
