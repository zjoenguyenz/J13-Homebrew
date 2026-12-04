import {normalizeSha256} from './assets.js';
// J13PS Homebrew — GitHub releases reader.
//
// Reads https://api.github.com/repos/<owner>/<repo>/releases through the
// framework's bounded Http (docs/NETWORKING.md). GitHub allows 60
// unauthenticated requests an hour per IP, so every answer is cached with
// its ETag: a refresh sends If-None-Match, and a 304 (which GitHub does not
// count against the limit) reuses the cached releases.
//
// Facts this file relies on:
//   - Custom headers disable the transport's automatic redirects, so a
//     renamed repository's 301 is followed here, once, by hand.
//   - Only allowlisted response headers are visible (etag and retry-after
//     are; the x-ratelimit-* headers are not), so a limit is detected from
//     the status (403/429) and the message GitHub puts in the body.
//   - The runtime has no Date objects: published_at stays an ISO string.

const API = 'https://api.github.com';

export class GitHubError extends Error {
  constructor(message, {status = 0, rateLimited = false} = {}) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
    this.rateLimited = rateLimited;
  }
}

/** Only the fields the app uses, so the cache file stays small. */
/** Bumped when trimRelease gains a field the cache must refetch for. */
export const RELEASE_SCHEMA = 2;

export function trimRelease(release) {
  return {
    tag: String(release.tag_name || ''),
    name: String(release.name || release.tag_name || ''),
    publishedAt: String(release.published_at || release.created_at || ''),
    prerelease: !!release.prerelease,
    draft: !!release.draft,
    notes: String(release.body || '').replace(/\r\n/g, '\n').slice(0, 2000),
    assets: (release.assets || []).map(asset => ({
      name: String(asset.name || ''),
      size: typeof asset.size === 'number' ? asset.size : null,
      url: String(asset.browser_download_url || ''),
      downloads: asset.download_count || 0,
      sha256: normalizeSha256(asset.digest),
    })),
  };
}

export function validRepo(repo) {
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(repo || ''));
}

export function createGitHub({http, log = () => {}}) {
  async function get(url, etag) {
    const headers = {Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28'};
    if (etag) headers['If-None-Match'] = etag;
    return http.request(url, {method: 'GET', headers, maxBytes: 4 * 1024 * 1024});
  }

  /**
   * Releases of one repository. `cached` is the previous result for it
   * ({etag, releases}); returns {etag, releases, notModified}.
   */
  async function releases(repo, cached = null) {
    // A cache written before release assets carried sha256 would keep
    // answering 304 with digest-less assets: drop its ETag once.
    if (cached && cached.schema !== RELEASE_SCHEMA) cached = null;
    if (!validRepo(repo)) throw new GitHubError(`Not a GitHub repository: ${repo}`);
    let url = `${API}/repos/${repo}/releases?per_page=5`;
    let response = await get(url, cached?.etag);
    if ((response.status === 301 || response.status === 302 || response.status === 307) && response.headers?.location) {
      url = response.headers.location;
      log('[github]', repo, 'moved, following', response.status);
      response = await get(url, cached?.etag);
    }
    if (response.status === 304 && cached) {
      return {etag: cached.etag, releases: cached.releases, notModified: true, schema: RELEASE_SCHEMA};
    }
    if (response.status === 404) throw new GitHubError(`${repo}: repository not found`, {status: 404});
    if (response.status === 403 || response.status === 429) {
      let text = '';
      try { text = await response.text(); } catch { /* keep the status */ }
      const limited = response.status === 429 || /rate limit/i.test(text);
      const wait = Number(response.headers?.['retry-after']) || 0;
      throw new GitHubError(
        limited ? `GitHub rate limit reached${wait ? `, retry in ${Math.ceil(wait / 60)} min` : ', try again later'}` : `${repo}: HTTP ${response.status}`,
        {status: response.status, rateLimited: limited},
      );
    }
    if (!response.ok) throw new GitHubError(`${repo}: HTTP ${response.status}`, {status: response.status});
    const body = await response.json();
    if (!Array.isArray(body)) throw new GitHubError(`${repo}: unexpected answer from GitHub`);
    return {etag: response.headers?.etag || null, releases: body.map(trimRelease), notModified: false, schema: RELEASE_SCHEMA};
  }

  return {releases};
}
