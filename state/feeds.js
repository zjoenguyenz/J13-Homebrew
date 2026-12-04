// J13PS Homebrew — community payload catalogues ("feeds").
//
// A feed is one JSON file listing many payloads with a direct download URL
// and a version, kept up to date by its maintainers. One request brings the
// whole list, so feeds cost nothing against GitHub's API limit.
//
// Known feeds (both in ps5-payload-manager's repository format):
//   itsPLK/ps5-payloads-mirror     payloads.json (bare array) / payloads_v2.json
//   lucaszhongsj/ps5-payloads-atlas payloads.json (synced from the mirror + ps5upload)
//
// The field names differ a little between feeds and versions, so the parser
// accepts the common spellings and ignores entries without a usable URL.

export const DEFAULT_FEEDS = [
  {id: 'plk-mirror', name: 'PS5 Payloads Mirror (itsPLK)',
    url: 'https://raw.githubusercontent.com/itsPLK/ps5-payloads-mirror/main/payloads.json'},
  {id: 'atlas', name: 'PS5 Payloads Atlas',
    url: 'https://lucaszhongsj.github.io/ps5-payloads-atlas/payloads.json'},
];

const CATEGORY_MAP = [
  [/kernel|enabler|hen|jailbreak|exploit/i, 'Enabler'],
  [/loader|autoload/i, 'Loader'],
  [/network|server|ftp|smb|http|web/i, 'Network'],
  [/file|manager|explorer/i, 'Files'],
  [/emul/i, 'Emulators'],
  [/app|game|homebrew/i, 'Apps'],
];

export function normalizeCategory(text, fallback = 'Tools') {
  for (const [pattern, category] of CATEGORY_MAP) if (pattern.test(String(text || ''))) return category;
  return fallback;
}

function pick(object, keys) {
  for (const key of keys) {
    const value = object?.[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return null;
}

/** "https://github.com/owner/repo/..." or "owner/repo" -> "owner/repo" (else null). */
export function repoOf(text) {
  const value = String(text || '');
  const match = /github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/.exec(value) || /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(value);
  return match ? `${match[1]}/${match[2].replace(/\.git$/, '')}` : null;
}

export function slug(text) {
  return String(text || '').toLowerCase().replace(/\.(elf|bin|lua)$/i, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'payload';
}

/** Normalised feed entries: {id, name, version, description, category, url, filename, repo, checksum, feed}. */
export function parseFeed(json, feedId = 'feed') {
  const list = Array.isArray(json) ? json : pick(json, ['payloads', 'items', 'entries', 'data']) || [];
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object') continue;
    const url = pick(raw, ['url', 'download_url', 'downloadUrl', 'download', 'browser_download_url', 'link']);
    if (typeof url !== 'string' || !/^https?:\/\//.test(url)) continue;
    const filename = String(pick(raw, ['filename', 'file', 'fileName', 'asset']) || decodeURIComponent(url.split('?')[0].split('/').pop() || ''));
    const name = String(pick(raw, ['name', 'title', 'displayName']) || filename);
    const repo = repoOf(pick(raw, ['repo', 'source', 'source_url', 'sourceUrl', 'github', 'homepage', 'project']) || '') || repoOf(url);
    let id = slug(repo ? repo.split('/')[1] : name);
    if (seen.has(id)) id = slug(`${id}-${filename}`);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id, name, filename, url, repo,
      version: String(pick(raw, ['version', 'tag', 'tag_name', 'release']) || ''),
      description: String(pick(raw, ['description', 'desc', 'summary']) || ''),
      category: normalizeCategory(pick(raw, ['category', 'type', 'group']) || `${name} ${pick(raw, ['description']) || ''}`),
      checksum: String(pick(raw, ['checksum', 'sha256', 'digest']) || ''),
      updated: String(pick(raw, ['updated', 'last_updated', 'lastUpdated', 'date']) || ''),
      feed: feedId,
    });
  }
  return out;
}
