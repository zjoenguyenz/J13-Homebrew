// J13PS Homebrew — store state: sources, release cache, install records
// and the job queue (download -> install / extract / save).
//
// Everything the store owns lives under /data/j13ps-hb:
//   state.json      release cache (with ETags), install records, settings
//   sources.json    the owner's own source list (optional, see sources.js)
//   downloads/      files while they download (removed once used)
//   extract/        archive contents while they are set up
// Results go where the console's own tools look for them:
//   packages   -> installed through the console's install service
//   payloads   -> settings.payloadDir (default /data/ps5_autoloader)
//   app images and app folders -> /data/homebrew
//
// One job runs at a time, like the framework's download engine.

import {createGitHub} from './github.js';
import {BUILTIN_SOURCES, mergeSources, parseSourcesText} from './sources.js';
import {DEFAULT_FEEDS, parseFeed, parseFirmwareRange, compatibility} from './feeds.js';
import {pickRelease, pickAsset, rankAssets, actionKind, safeFileName, kindOf, formatBytes, normalizeSha256} from './assets.js';
import {placePayload, resolvePayloadDir} from './library.js';

export const ROOT = '/data/j13ps-hb';
const STATE_PATH = `${ROOT}/state.json`;
const SOURCES_PATH = `${ROOT}/sources.json`;
const USB_SOURCES_PATH = '/mnt/usb0/j13ps-sources.json';
const DOWNLOADS = `${ROOT}/downloads`;
const EXTRACT = `${ROOT}/extract`;
export const HOMEBREW_DIR = '/data/homebrew';
export const DEFAULT_PAYLOAD_DIR = '/data/ps5_autoloader';
const REFRESH_TTL_MS = 6 * 60 * 60 * 1000;
const SPACE_MARGIN = 256 * 1024 * 1024;

const ACTIVE_STATES = ['queued', 'downloading', 'extracting', 'installing', 'moving'];

export function createStore({Downloads, FileSystem, Packages, Archives, Power, Notifications, http, library = null, agent = null, consoleFirmware = () => null, log = () => {}, onChange = () => {}, now = () => Date.now(), sleep = ms => new Promise(resolve => setTimeout(resolve, ms))}) {
  const github = createGitHub({http, log});
  let state = {version: 2, cache: {}, feedCache: {}, installed: {}, lastRefresh: 0, settings: {payloadDir: DEFAULT_PAYLOAD_DIR, feeds: DEFAULT_FEEDS, feedsOn: true, showIncompatible: false}};
  let ownSources = BUILTIN_SOURCES; // built-in + the owner's sources.json
  let sources = BUILTIN_SOURCES;    // ownSources + feed entries
  let sourcesNote = 'built-in list';
  let hiddenIds = new Set();
  const jobs = [];
  let running = null;      // the job being worked on
  let currentTask = null;  // its Downloads / Packages / Archives task, for cancel
  let refreshing = false;
  let refreshNote = '';
  let lastNotify = 0;
  let jobCounter = 0;

  function changed(force = true) {
    const t = now();
    if (force || t - lastNotify >= 500) { lastNotify = t; onChange(); }
  }

  // ---------- persistence ----------
  function ensureDir(path) {
    try { FileSystem.mkdir(path, {recursive: true}); } catch (error) { log('[store] mkdir', path, error.message); }
  }

  function persist() {
    try {
      ensureDir(ROOT);
      FileSystem.writeFile(`${STATE_PATH}.tmp`, JSON.stringify(state), {sync: true});
      FileSystem.rename(`${STATE_PATH}.tmp`, STATE_PATH);
    } catch (error) {
      log('[store] persist failed:', error.message);
    }
  }

  function load() {
    try {
      if (FileSystem.exists(STATE_PATH)) {
        const saved = JSON.parse(FileSystem.readFile(STATE_PATH));
        state = {...state, ...saved, feedCache: saved.feedCache || {}, settings: {...state.settings, ...(saved.settings || {})}};
      }
    } catch (error) {
      log('[store] state unreadable, starting fresh:', error.message);
    }
    reloadSources();
  }

  function reloadSources() {
    try {
      if (FileSystem.exists(SOURCES_PATH)) {
        const extra = parseSourcesText(FileSystem.readFile(SOURCES_PATH));
        hiddenIds = new Set(extra.filter(item => item && item.disabled).map(item => item.id));
        ownSources = mergeSources(BUILTIN_SOURCES, extra);
        sourcesNote = `built-in + ${extra.length} from sources.json`;
      } else {
        ownSources = mergeSources(BUILTIN_SOURCES, []);
        sourcesNote = 'built-in list';
      }
    } catch (error) {
      ownSources = mergeSources(BUILTIN_SOURCES, []);
      sourcesNote = `sources.json ignored: ${error.message}`;
      log('[store] sources.json ignored:', error.message);
    }
    rebuildCatalogue();
    changed();
    return sourcesNote;
  }

  // Feed entries join the catalogue: an entry whose repository is already a
  // source gives that source its version and file (no GitHub API call); the
  // others become sources of their own. Hidden ids in sources.json stay hidden.
  function rebuildCatalogue() {
    const byRepo = new Map(ownSources.filter(item => item.repo).map(item => [item.repo.toLowerCase(), item]));
    const ids = new Set(ownSources.map(item => item.id));
    const merged = ownSources.map(item => ({...item, feedItem: null}));
    const index = new Map(merged.map((item, i) => [item.id, i]));
    if (state.settings.feedsOn !== false) {
      for (const feed of state.settings.feeds || []) {
        for (const item of state.feedCache[feed.id]?.items || []) {
          const owner = item.repo ? byRepo.get(item.repo.toLowerCase()) : null;
          if (owner) {
            const target = merged[index.get(owner.id)];
            if (!target.feedItem) target.feedItem = item;
            continue;
          }
          if (ids.has(item.id) || hiddenIds.has(item.id)) continue;
          ids.add(item.id);
          index.set(item.id, merged.length);
          merged.push({id: item.id, name: item.name, repo: item.repo, category: item.category,
            description: item.description || `From ${feed.name}`, feedItem: item, fromFeed: feed.name});
        }
      }
    }
    sources = merged;
  }

  function feedRelease(item) {
    return {
      tag: item.version || 'latest', name: item.name, publishedAt: item.updated || '', prerelease: false, draft: false,
      notes: item.description || '',
      assets: [{name: item.filename, size: null, url: item.url, downloads: 0, sha256: normalizeSha256(item.checksum)}],
    };
  }

  async function refreshFeeds() {
    let fetched = 0;
    for (const feed of state.settings.feeds || []) {
      const cached = state.feedCache[feed.id];
      try {
        const headers = cached?.etag ? {'If-None-Match': cached.etag} : undefined;
        const response = await http.request(feed.url, {method: 'GET', headers, maxBytes: 4 * 1024 * 1024});
        if (response.status === 304 && cached) { state.feedCache[feed.id] = {...cached, fetchedAt: now(), error: null}; continue; }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const items = parseFeed(await response.json(), feed.id);
        state.feedCache[feed.id] = {etag: response.headers?.etag || null, items, fetchedAt: now(), error: null};
        fetched++;
        log('[store] feed', feed.id, items.length, 'entries');
      } catch (error) {
        state.feedCache[feed.id] = {...(cached || {items: []}), fetchedAt: now(), error: error.message};
        log('[store] feed', feed.id, 'failed:', error.message);
      }
    }
    rebuildCatalogue();
    persist();
    return fetched;
  }

  function importSourcesFromUsb() {
    let text;
    try { text = FileSystem.readFile(USB_SOURCES_PATH); } catch { throw new Error(`No ${USB_SOURCES_PATH} on the USB drive.`); }
    const list = parseSourcesText(text); // throws on bad JSON
    ensureDir(ROOT);
    FileSystem.writeFile(SOURCES_PATH, JSON.stringify(list, null, 2), {sync: true});
    log('[store] sources imported from USB:', list.length, 'entries');
    return reloadSources();
  }

  // ---------- catalogue ----------
  // What is in the payload folder, by file name (Payload Manager's own installs included).
  function libraryIndex() {
    const index = new Map();
    try { for (const item of library?.list?.() || []) if (!index.has(item.file || item.name)) index.set(item.file || item.name, item); } catch { /* no library */ }
    return index;
  }

  const sameVersion = (a, b) => {
    const norm = v => String(v || '').trim().toLowerCase().replace(/^v/, '');
    return !!norm(a) && norm(a) === norm(b);
  };

  function entryOf(source, index = null) {
    const cached = source.feedItem ? null : state.cache[source.id];
    const release = source.feedItem ? feedRelease(source.feedItem) : cached ? pickRelease(cached.releases, source) : null;
    const asset = release ? (source.feedItem ? {...release.assets[0], kind: kindOf(release.assets[0].name)} : pickAsset(release.assets, source)) : null;
    let installed = state.installed[source.id] || null;
    if (!installed && asset && library) {
      const known = library.versions()[asset.name];
      if (known) installed = {tag: known.version, asset: asset.name, kind: 'payload', target: 'payload folder', at: known.at};
    }
    // Installed by Payload Manager (or another tool): matched by file name, version from its meta.json.
    let managed = false;
    if (!installed && asset && library) {
      const found = (index || libraryIndex()).get(asset.name);
      if (found) {
        installed = {tag: found.version || '', asset: asset.name, kind: 'payload', target: found.name, at: found.modified || 0};
        managed = found.kind === 'repo';
      }
    }
    let status = 'unknown';
    if (cached?.error && !release) status = 'error';
    else if (!release) status = cached ? 'no-release' : 'unknown';
    else if (!asset) status = 'no-file';
    else if (!installed) status = 'new';
    else if (installed.tag === release.tag || sameVersion(installed.tag, release.tag)) status = 'installed';
    else status = managed ? 'managed' : 'update';
    const job = [...jobs].reverse().find(item => item.sourceId === source.id) || null;
    const range = source.feedItem?.firmware || parseFirmwareRange(source);
    const compat = compatibility(range, consoleFirmware());
    return {source, release, asset, installed, status, error: cached?.error || null, fetchedAt: cached?.fetchedAt || 0, job, range, compat};
  }

  /** Every entry; with `forConsole`, entries stated not to support this console's firmware are left out
   *  unless the owner turned "Show all firmwares" on. Untested ones stay. */
  function entries({forConsole = false} = {}) {
    const index = libraryIndex();
    const all = sources.map(source => entryOf(source, index));
    return forConsole && !state.settings.showIncompatible ? all.filter(item => item.compat !== 'no') : all;
  }

  function setShowIncompatible(on) {
    state.settings.showIncompatible = !!on;
    persist();
    changed();
  }

  function entry(id) {
    const source = sources.find(item => item.id === id);
    return source ? entryOf(source) : null;
  }

  function filesOf(id) {
    const current = entry(id);
    if (!current?.release) return [];
    if (current.source.feedItem) return current.release.assets.map(asset => ({...asset, kind: kindOf(asset.name), score: 0}));
    return rankAssets(current.release.assets, {...current.source, asset: null});
  }

  async function refresh({force = false} = {}) {
    if (refreshing) return refreshNote;
    refreshing = true;
    refreshNote = 'Checking GitHub...';
    changed();
    let checked = 0, updated = 0, failed = 0;
    try {
      if (state.settings.feedsOn !== false) {
        refreshNote = 'Reading payload catalogues...';
        changed();
        updated += await refreshFeeds();
      }
      for (const source of sources) {
        if (source.feedItem || !source.repo) continue;
        const cached = state.cache[source.id];
        if (!force && cached?.fetchedAt && now() - cached.fetchedAt < REFRESH_TTL_MS && !cached.error) continue;
        refreshNote = `Checking ${source.name}...`;
        changed();
        try {
          const result = await github.releases(source.repo, cached?.error ? null : cached);
          state.cache[source.id] = {repo: source.repo, etag: result.etag, releases: result.releases, schema: result.schema, fetchedAt: now(), error: null};
          if (!result.notModified) updated++;
        } catch (error) {
          failed++;
          state.cache[source.id] = {...(cached || {releases: []}), repo: source.repo, fetchedAt: now(), error: error.message};
          log('[store] refresh', source.id, 'failed:', error.message);
          if (error.rateLimited) { refreshNote = error.message; persist(); return refreshNote; }
        }
        checked++;
        persist();
        changed();
        await sleep(150);
      }
      state.lastRefresh = now();
      persist();
      writeUpdatesSummary();
      refreshNote = `${sources.length} projects · ${updated} changed${failed ? ` · ${failed} failed` : ''}`;
      log('[store] refresh done:', refreshNote);
      return refreshNote;
    } finally {
      refreshing = false;
      changed();
    }
  }

  // /data/j13ps-hb/updates.json: what the J13 Updates widget and the phone show.
  function writeUpdatesSummary() {
    try {
      const updates = entries().filter(item => item.status === 'update')
        .map(item => ({id: item.source.id, name: item.source.name, installed: item.installed?.tag || '', latest: item.release?.tag || ''}));
      ensureDir(ROOT);
      FileSystem.writeFile(`${ROOT}/updates.json`, JSON.stringify({checkedAt: now(), projects: sources.length, updates}), {sync: true});
    } catch (error) {
      log('[store] updates summary', error.message);
    }
  }

  function refreshIfStale() {
    if (now() - (state.lastRefresh || 0) >= REFRESH_TTL_MS) return refresh();
    return Promise.resolve(refreshNote);
  }

  // ---------- jobs ----------
  function enqueue(id, assetName = null, {loadAfter = false} = {}) {
    const current = entry(id);
    if (!current) throw new Error(`Unknown source ${id}`);
    if (!current.release) throw new Error('No release found for this project yet. Refresh first.');
    if (jobs.some(job => job.sourceId === id && ACTIVE_STATES.includes(job.state))) throw new Error(`${current.source.name} is already in the queue.`);
    const asset = assetName ? filesOf(id).find(item => item.name === assetName) : current.asset;
    if (!asset) throw new Error('This release has no file the console can use.');
    if (current.status === 'managed' && !assetName) throw new Error(`${current.source.name} was installed by Payload Manager: update it there, so there is only one copy.`);
    const job = {
      id: `${id}-${++jobCounter}`,
      sourceId: id,
      name: current.source.name,
      tag: current.release.tag,
      asset: {name: asset.name, size: asset.size, url: asset.url, kind: asset.kind || kindOf(asset.name), sha256: normalizeSha256(asset.sha256)},
      kind: actionKind(asset, current.source),
      saveAs: current.source.saveAs || null,
      loadAfter: !!loadAfter,
      state: 'queued',
      written: 0,
      total: asset.size || null,
      message: 'Waiting',
      target: null,
      error: null,
    };
    jobs.push(job);
    log('[store] queued', job.id, job.asset.name, job.kind);
    changed();
    pump();
    return job;
  }

  /** Queues every project with a newer version (that this console can run). Returns how many. */
  function updateAll() {
    let queued = 0;
    for (const item of entries({forConsole: true})) {
      if (item.status !== 'update') continue;
      try { enqueue(item.source.id); queued++; } catch (error) { log('[store] update all', item.source.id, error.message); }
    }
    return queued;
  }

  function cancel(jobId) {
    const job = jobs.find(item => item.id === jobId);
    if (!job) return;
    if (job.state === 'queued') { job.state = 'cancelled'; job.message = 'Cancelled'; changed(); return; }
    if (job === running && currentTask) {
      job.cancelRequested = true;
      try { currentTask.cancel(); } catch { /* already finished */ }
      job.message = job.state === 'installing' ? 'The console finishes an install it accepted' : 'Cancelling...';
      changed();
    }
  }

  function retry(jobId) {
    const job = jobs.find(item => item.id === jobId);
    if (!job || ACTIVE_STATES.includes(job.state)) return null;
    return enqueue(job.sourceId, job.asset.name);
  }

  function clearFinished() {
    for (let i = jobs.length - 1; i >= 0; i--) if (!ACTIVE_STATES.includes(jobs[i].state)) jobs.splice(i, 1);
    changed();
  }

  async function pump() {
    if (running) return;
    const next = jobs.find(job => job.state === 'queued');
    if (!next) { keepAwake(false); return; }
    running = next;
    keepAwake(true);
    try {
      await runJob(next);
    } catch (error) {
      if (next.cancelRequested || error?.name === 'AbortError') {
        next.state = 'cancelled';
        next.message = 'Cancelled';
      } else {
        next.state = 'failed';
        next.error = error.message;
        next.message = error.message;
      }
      log('[store] job', next.id, next.state, next.error || '');
    } finally {
      currentTask = null;
      running = null;
      changed();
      pump();
    }
  }

  function keepAwake(on) {
    try { Power?.keepAwake(on); } catch { /* optional */ }
  }

  function notify(title, sub) {
    try { Notifications?.show(title, sub); } catch { /* optional */ }
  }

  function freeBytes(path) {
    try { return FileSystem.diskUsage(path).free; } catch { return null; }
  }

  function rideTask(task, onSnapshot) {
    currentTask = task;
    const off = task.subscribe(snapshot => { onSnapshot(snapshot); changed(false); });
    return task.done.finally(off);
  }

  // Move a file or folder into place. An existing one is kept as "<name>.old"
  // (one generation), so an update never loses the copy that worked.
  function moveIntoPlace(from, to) {
    const old = `${to}.old`;
    if (FileSystem.exists(to)) {
      if (FileSystem.exists(old)) FileSystem.removeTree(old);
      FileSystem.rename(to, old);
    }
    FileSystem.rename(from, to);
    try { FileSystem.chmod(to, 0o777); } catch { /* best effort */ }
    return to;
  }

  async function removeQuietly(path) {
    try { if (FileSystem.exists(path)) await FileSystem.removeAsync(path); } catch (error) { log('[store] cleanup', path, error.message); }
  }

  async function runJob(job) {
    // 1. Download
    const folder = `${DOWNLOADS}/${job.id}`;
    const fileName = safeFileName(job.asset.name, `${job.sourceId}.bin`);
    const file = `${folder}/${fileName}`;
    const need = (job.asset.size || 0) * (job.kind === 'archive' ? 2.2 : 1.05) + SPACE_MARGIN;
    const free = freeBytes('/data');
    if (free !== null && free < need) throw new Error(`Not enough space on the console: ${formatBytes(need)} needed, ${formatBytes(free)} free.`);
    await removeQuietly(folder);
    ensureDir(folder);
    job.state = 'downloading';
    job.message = 'Downloading';
    changed();
    log('[store] job', job.id, 'download', job.asset.name, formatBytes(job.asset.size));
    // Integrity: when the publisher's SHA-256 is known (GitHub release digest
    // or a feed checksum) the downloader verifies the whole file before it is
    // published, so a corrupted or tampered payload never reaches the folder.
    job.verified = !!job.asset.sha256;
    const download = Downloads.enqueue({
      url: job.asset.url,
      destination: file,
      rejectHtml: true,
      connections: 4,
      ...(job.asset.size ? {expectedBytes: job.asset.size} : {}),
      ...(job.asset.sha256 ? {sha256: job.asset.sha256} : {}),
    });
    try {
      await rideTask(download, snapshot => {
        job.written = snapshot.completedBytes || snapshot.written || job.written;
        job.total = snapshot.total ?? job.total;
        job.speed = snapshot.bytesPerSecond || 0;
        if (snapshot.state === 'verifying') job.message = 'Verifying checksum';
      });
    } catch (error) {
      if (job.asset.sha256 && /sha|hash|digest|checksum|mismatch|integrity/i.test(error.message || '')) {
        await removeQuietly(folder);
        throw new Error('The file does not match the publisher\'s SHA-256, so it was not installed. Try again later.');
      }
      throw error;
    }
    job.written = job.total || job.written;
    log('[store] job', job.id, 'downloaded');

    // 2. Put it to use
    let target;
    if (job.kind === 'pkg') {
      await installPackage(job, file);
      target = 'installed';
      await removeQuietly(folder);
    } else if (job.kind === 'payload') {
      const placed = savePayload(job, file);
      target = placed.path;
      await removeQuietly(folder);
      const saved = placed.name;
      try { library?.recordVersion(saved, job.tag, job.sourceId); } catch (error) { log('[store] version record', error.message); }
      if (job.loadAfter && agent) {
        job.message = 'Loading';
        changed();
        try { await agent.load(saved); job.loaded = true; } catch (error) { job.loadError = error.message; }
      }
    } else if (job.kind === 'image') {
      ensureDir(HOMEBREW_DIR);
      job.state = 'moving';
      target = moveIntoPlace(file, `${HOMEBREW_DIR}/${fileName}`);
      await removeQuietly(folder);
    } else if (job.kind === 'archive') {
      target = await setUpArchive(job, file);
      await removeQuietly(folder);
    } else {
      target = file;
    }

    job.state = 'done';
    job.target = target;
    job.message = target === 'installed' ? 'Installed' : `Saved to ${target}${job.loaded ? ' and loaded' : job.loadError ? ` (load failed: ${job.loadError})` : ''}`;
    state.installed[job.sourceId] = {tag: job.tag, asset: job.asset.name, kind: job.kind, target, verified: !!job.verified, at: now()};
    persist();
    log('[store] job', job.id, 'done ->', target);
    notify(`${job.name} ${job.tag}`, job.message);
  }

  async function installPackage(job, path) {
    job.state = 'installing';
    job.message = 'Installing';
    job.written = 0;
    job.total = null;
    changed();
    const task = Packages.install({path, name: job.name});
    await rideTask(task, snapshot => {
      job.written = snapshot.written ?? job.written;
      job.total = snapshot.total ?? job.total;
      if (snapshot.status) job.message = `Installing: ${snapshot.status}`;
    });
    log('[store] job', job.id, 'package installed', path.split('/').pop());
  }

  function payloadDir() { return resolvePayloadDir(FileSystem, state.settings.payloadDir, DEFAULT_PAYLOAD_DIR); }

  /** Returns {path, name}; with Payload Manager the payload gets its own local/<name> folder. */
  function savePayload(job, file) {
    job.state = 'moving';
    const name = safeFileName(job.saveAs || job.asset.name, `${job.sourceId}.elf`);
    return placePayload(FileSystem, payloadDir(), file, name, now);
  }

  // Directories under `root` (depth <= 3) that hold an eboot.bin: app folders.
  function findAppFolders(root, depth = 0, found = []) {
    let list = [];
    try { list = FileSystem.readDir(root); } catch { return found; }
    if (list.some(item => item.isFile && item.name.toLowerCase() === 'eboot.bin')) { found.push(root); return found; }
    if (depth >= 3) return found;
    for (const item of list) if (item.isDirectory) findAppFolders(`${root}/${item.name}`, depth + 1, found);
    return found;
  }

  function findPayloads(root, depth = 0, found = []) {
    let list = [];
    try { list = FileSystem.readDir(root); } catch { return found; }
    for (const item of list) {
      const path = `${root}/${item.name}`;
      if (item.isFile && /\.(elf|bin)$/i.test(item.name) && item.name.toLowerCase() !== 'eboot.bin') found.push(path);
      else if (item.isDirectory && depth < 3) findPayloads(path, depth + 1, found);
    }
    return found;
  }

  async function setUpArchive(job, file) {
    const out = `${EXTRACT}/${job.id}`;
    await removeQuietly(out);
    ensureDir(EXTRACT);
    job.state = 'extracting';
    job.message = 'Extracting';
    job.written = 0;
    job.total = null;
    changed();
    const task = Archives.extract({sources: [file], destination: out, maxBytes: 64 * 1024 ** 3});
    const {artifacts = []} = await rideTask(task, snapshot => {
      job.written = snapshot.written ?? job.written;
      if (snapshot.state) job.message = `Extracting: ${snapshot.state}`;
    });
    const packages = artifacts.map(item => item.path || item).filter(path => /\.(f?pkg)$/i.test(path));
    if (packages.length) {
      for (const pkg of packages) await installPackage(job, pkg);
      await removeQuietly(out);
      return 'installed';
    }
    const apps = findAppFolders(out);
    if (apps.length) {
      ensureDir(HOMEBREW_DIR);
      job.state = 'moving';
      const placed = apps.map(folder => moveIntoPlace(folder, `${HOMEBREW_DIR}/${folder.split('/').pop()}`));
      await removeQuietly(out);
      return placed.join(', ');
    }
    const payloads = findPayloads(out);
    if (payloads.length) {
      job.state = 'moving';
      const placed = payloads.map(path => placePayload(FileSystem, payloadDir(), path, safeFileName(path.split('/').pop()), now).path);
      await removeQuietly(out);
      return placed.join(', ');
    }
    return out; // nothing recognised: leave the contents for the owner to look at
  }

  // ---------- settings ----------
  function setFeedsOn(on) {
    state.settings.feedsOn = !!on;
    rebuildCatalogue();
    persist();
    changed();
  }

  function feedStatus() {
    return (state.settings.feeds || []).map(feed => ({...feed, count: state.feedCache[feed.id]?.items?.length || 0,
      error: state.feedCache[feed.id]?.error || null, fetchedAt: state.feedCache[feed.id]?.fetchedAt || 0}));
  }

  function setPayloadDir(dir) {
    if (!/^\/(data|mnt\/usb\d)\/[A-Za-z0-9_./-]+$/.test(dir) || dir.includes('..')) throw new Error('Payload folder must be under /data or /mnt/usbN');
    state.settings.payloadDir = dir;
    persist();
    changed();
  }

  load();

  return {
    entries, entry, filesOf, refresh, refreshIfStale, reloadSources, importSourcesFromUsb,
    enqueue, updateAll, cancel, retry, clearFinished, setPayloadDir, setFeedsOn, feedStatus, setShowIncompatible,
    showIncompatible: () => !!state.settings.showIncompatible,
    feedsOn: () => state.settings.feedsOn !== false,
    jobs: () => jobs.map(job => ({...job})),
    busy: () => !!running,
    refreshing: () => refreshing,
    refreshNote: () => refreshNote,
    sourcesNote: () => sourcesNote,
    lastRefresh: () => state.lastRefresh,
    settings: () => ({...state.settings}),
    payloadDir,
    paths: {root: ROOT, sources: SOURCES_PATH, usbSources: USB_SOURCES_PATH, homebrew: HOMEBREW_DIR},
  };
}
