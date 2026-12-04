// J13PS Homebrew — release asset rules (pure, no native calls).
//
// A GitHub release usually carries several files: the PS5 payload, a PS4
// build, checksums, a PC tool. These rules pick the one file the console
// should take and say what happens to it after download.

// What the app does with a downloaded file, by kind.
export const KIND_INFO = {
  pkg: {label: 'Package', action: 'Install'},
  payload: {label: 'Payload', action: 'Save payload'},
  image: {label: 'Homebrew image', action: 'Copy to homebrew'},
  archive: {label: 'Archive', action: 'Extract & set up'},
  other: {label: 'File', action: 'Download'},
};

const EXTENSION_KIND = [
  [/\.(f?pkg)$/i, 'pkg'],
  [/\.(elf|bin|lua)$/i, 'payload'],
  [/\.(ffpkg|exfat|ffpfs|ffpfsc)$/i, 'image'],
  [/\.(zip|7z|rar|tar|tar\.gz|tgz)$/i, 'archive'],
];

// Files that are never the thing to put on a PS5.
const NEVER = /(\.(sha\d*|md5|sig|asc|txt|md|json|exe|msi|dmg|pkg\.sig|appimage|deb|rpm|apk)$)|(^|[^a-z])(windows|win|win64|win32|x64|x86|mac|macos|osx|darwin|linux|posix|x86_64|aarch64|arm64|source|setup|installer|android|ios)([^a-z]|$)/i;

/**
 * A trusted SHA-256 as 64 lowercase hex digits, or '' when the value is not
 * one. Accepts GitHub's release-asset digest ("sha256:<hex>", added by GitHub
 * in June 2025; older assets have none) and bare hex from feeds.
 */
export function normalizeSha256(value) {
  const hex = String(value || '').trim().toLowerCase().replace(/^sha-?256:/, '');
  return /^[0-9a-f]{64}$/.test(hex) ? hex : '';
}

export function kindOf(name) {
  for (const [pattern, kind] of EXTENSION_KIND) if (pattern.test(name)) return kind;
  return 'other';
}

const KIND_SCORE = {pkg: 50, payload: 45, image: 40, archive: 30, other: 0};

export function scoreAsset(asset) {
  const name = asset.name || '';
  if (NEVER.test(name)) return -1;
  const kind = kindOf(name);
  if (kind === 'other') return -1;
  let score = KIND_SCORE[kind];
  if (/ps5/i.test(name)) score += 20;
  if (/ps4/i.test(name)) score -= 30;
  if (/debug|test|symbols/i.test(name)) score -= 10;
  return score;
}

function compilePattern(pattern) {
  if (!pattern) return null;
  try { return new RegExp(pattern, 'i'); } catch { return null; }
}

/** The assets a source may use, best first. Each gets its `kind`. */
export function rankAssets(assets, source = {}) {
  const only = compilePattern(source.asset);
  return (assets || [])
    .filter(asset => asset && asset.name && asset.url)
    .filter(asset => !only || only.test(asset.name))
    .map(asset => ({...asset, kind: kindOf(asset.name), score: only ? 100 + scoreAsset(asset) : scoreAsset(asset)}))
    .filter(asset => asset.score >= 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

export function pickAsset(assets, source = {}) {
  return rankAssets(assets, source)[0] || null;
}

/** The kind that decides what to do after download: the source may force it. */
export function actionKind(asset, source = {}) {
  if (source.action && source.action !== 'auto' && KIND_INFO[source.action]) return source.action;
  return asset ? asset.kind || kindOf(asset.name) : 'other';
}

/** The newest release to offer: drafts never; prereleases only when allowed or nothing else. */
export function pickRelease(releases, source = {}) {
  const usable = (releases || []).filter(release => release && !release.draft);
  if (source.prerelease) return usable[0] || null;
  return usable.find(release => !release.prerelease) || usable[0] || null;
}

/** A file name safe for the console's filesystem and the framework's checks. */
export function safeFileName(name, fallback = 'download.bin') {
  const clean = String(name || '').replace(/[^A-Za-z0-9._ -]/g, '_').replace(/^[._ -]+/, '').slice(0, 120);
  return clean && clean.includes('.') ? clean : fallback;
}

export function formatBytes(value) {
  if (value === null || value === undefined || !(value >= 0)) return '?';
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`;
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  if (value >= 1024) return `${Math.round(value / 1024)} KB`;
  return `${value} B`;
}

/** "3 min ago" from an epoch-ms timestamp (the runtime has Date.now, not Date objects). */
export function ago(ms, now = Date.now()) {
  if (!ms) return 'never';
  const minutes = Math.max(0, Math.round((now - ms) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}
