// Writes the store's built-in sources and catalogue feeds to the iOS app's resources,
// so the phone and the console follow the same list. Run: node tools/export-sources.mjs
import {writeFileSync} from 'node:fs';
import {BUILTIN_SOURCES, CATEGORIES} from '../state/sources.js';
import {DEFAULT_FEEDS} from '../state/feeds.js';
const out = new URL('../ios/J13PS/Resources/catalogue-sources.json', import.meta.url);
writeFileSync(out, JSON.stringify({categories: CATEGORIES, feeds: DEFAULT_FEEDS, sources: BUILTIN_SOURCES}, null, 1) + '\n');
console.log('wrote', out.pathname, BUILTIN_SOURCES.length, 'sources');
