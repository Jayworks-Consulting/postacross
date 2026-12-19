// Where this copy's source code can be got. The AGPL licence says people who use it over a network must be able to get it,
// so a public address is shown in the app once one is set: POSTACROSS_SOURCE_URL, or "repository" in package.json.
// If you change PostAcross and let others use your copy, point this at your changed code.
import './env.js';
import { readFileSync } from 'node:fs';

const pkg = (() => { try { return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')); } catch { return {}; } })();
const raw = process.env.POSTACROSS_SOURCE_URL || pkg.repository?.url || (typeof pkg.repository === 'string' ? pkg.repository : '');
export const SOURCE_URL = /^https?:\/\//i.test(String(raw).replace(/^git\+/, '')) ? String(raw).replace(/^git\+/, '').replace(/\.git$/, '') : '';
