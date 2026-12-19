// Network facts used for limits and previews. Limits change; they are guidance, shown as such.
export const NETWORKS = {
  instagram:       { label: 'Instagram',          limit: 2200,  hashtags: 30, needsMedia: true,  color: '#e1306c' },
  facebook:        { label: 'Facebook',           limit: 63206, hashtags: 10, needsMedia: false, color: '#1877f2' },
  x:               { label: 'X (Twitter)',        limit: 280,   hashtags: 3,  needsMedia: false, color: '#111827', urlWeight: 23 },
  linkedin:        { label: 'LinkedIn',           limit: 3000,  hashtags: 5,  needsMedia: false, color: '#0a66c2' },
  tiktok:          { label: 'TikTok',             limit: 2200,  hashtags: 8,  needsMedia: true,  color: '#0f172a' },
  pinterest:       { label: 'Pinterest',          limit: 500,   hashtags: 5,  needsMedia: true,  color: '#e60023' },
  youtube:         { label: 'YouTube',            limit: 5000,  hashtags: 15, needsMedia: true,  color: '#ff0000' },
  threads:         { label: 'Threads',            limit: 500,   hashtags: 1,  needsMedia: false, color: '#000000' },
  mastodon:        { label: 'Mastodon',           limit: 500,   hashtags: 5,  needsMedia: false, color: '#6364ff' },
  bluesky:         { label: 'Bluesky',            limit: 300,   hashtags: 3,  needsMedia: false, color: '#0285ff' },
  telegram:        { label: 'Telegram',           limit: 4096,  hashtags: 10, needsMedia: false, color: '#26a5e4' },
  discord:         { label: 'Discord',            limit: 2000,  hashtags: 0,  needsMedia: false, color: '#5865f2' },
  google_business: { label: 'Google Business',    limit: 1500,  hashtags: 0,  needsMedia: false, color: '#34a853' },
  whatsapp:        { label: 'WhatsApp',           limit: 4096,  hashtags: 0,  needsMedia: false, color: '#25d366', messaging: true },
  other:           { label: 'Other',              limit: 5000,  hashtags: 30, needsMedia: false, color: '#64748b' },
};

// Generic starting points for when to post. Not measured for any audience; the app says so wherever it shows them.
export const STARTER_TIMES = {
  default: [[1, 9], [2, 12], [3, 9], [4, 17], [5, 11]],
  linkedin: [[2, 8], [3, 10], [4, 9]],
  instagram: [[2, 11], [3, 19], [5, 12]],
  facebook: [[3, 13], [4, 13], [5, 9]],
  x: [[1, 9], [3, 12], [4, 17]],
};

export const EMOJI_OK = true;
