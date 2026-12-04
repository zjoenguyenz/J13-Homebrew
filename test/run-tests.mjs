// Node tests for the store logic, with fake console modules.
// Run: node test/run-tests.mjs
import assert from 'node:assert/strict';
import {rankAssets, pickAsset, pickRelease, kindOf, safeFileName, ago, normalizeSha256} from '../state/assets.js';
import {mergeSources, BUILTIN_SOURCES, parseSourcesText, iconOf} from '../state/sources.js';
import {trimRelease, createGitHub, RELEASE_SCHEMA} from '../state/github.js';
import {createStore} from '../state/store.js';
import {parseFeed, repoOf, normalizeCategory, fwNumber, parseFirmwareRange, compatibility} from '../state/feeds.js';
import {parseAutoload, serializeAutoload, autoloadOrder, addToAutoload, removeFromAutoload, moveInAutoload} from '../state/autoload.js';
import {createLibrary, validPayloadName, validRef, resolvePayloadDir, PLDMGR_DIR} from '../state/library.js';
import {installWidgets, widgetList} from '../state/widgets.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('ok  ', name); }
  catch (error) { console.log('FAIL', name); console.log(error); process.exitCode = 1; }
}

// ---------------- fakes ----------------
function fakeFs() {
  const files = new Map(); // path -> text
  const dirs = new Set(['/', '/data', '/mnt', '/mnt/usb0']);
  const parent = p => p.slice(0, p.lastIndexOf('/')) || '/';
  const api = {
    dataDir: '/download0', files, dirs,
    exists: p => files.has(p) || dirs.has(p),
    stat: p => files.has(p) ? {isFile: true, isDirectory: false, size: files.get(p).length} : dirs.has(p) ? {isFile: false, isDirectory: true} : null,
    readFile: p => { if (!files.has(p)) throw new Error(`fs.readFile ${p}: No such file`); return files.get(p); },
    writeFile: (p, t) => { if (!dirs.has(parent(p))) throw new Error(`fs.writeFile ${p}: no dir`); files.set(p, String(t)); },
    mkdir: (p, {recursive} = {}) => { const parts = p.split('/').filter(Boolean); let cur = ''; for (const part of parts) { cur += '/' + part; dirs.add(cur); } },
    readDir: p => {
      if (!dirs.has(p)) throw new Error(`fs.readDir ${p}: No such directory`);
      const out = new Map();
      for (const f of files.keys()) if (parent(f) === p) out.set(f.split('/').pop(), {name: f.split('/').pop(), isFile: true, isDirectory: false});
      for (const d of dirs) if (d !== p && parent(d) === p) out.set(d.split('/').pop(), {name: d.split('/').pop(), isFile: false, isDirectory: true});
      return [...out.values()];
    },
    rename: (a, b) => {
      if (files.has(a)) { files.set(b, files.get(a)); files.delete(a); return; }
      if (!dirs.has(a)) throw new Error(`fs.rename ${a}: No such file`);
      for (const d of [...dirs]) if (d === a || d.startsWith(a + '/')) { dirs.delete(d); dirs.add(b + d.slice(a.length)); }
      for (const f of [...files.keys()]) if (f.startsWith(a + '/')) { files.set(b + f.slice(a.length), files.get(f)); files.delete(f); }
    },
    removeTree: p => { files.delete(p); for (const d of [...dirs]) if (d === p || d.startsWith(p + '/')) dirs.delete(d); for (const f of [...files.keys()]) if (f.startsWith(p + '/')) files.delete(f); },
    removeAsync: async p => api.removeTree(p),
    chmod: () => {},
    diskUsage: () => ({total: 800e9, free: api.free ?? 100e9}),
  };
  return api;
}

function task(result, snapshots = [], fail = null) {
  return {
    subscribe(fn) { for (const s of snapshots) fn(s); return () => {}; },
    done: fail ? Promise.reject(fail) : Promise.resolve(result),
    cancel() {},
  };
}

function release(tag, assets, extra = {}) {
  return {tag_name: tag, name: tag, published_at: '2026-11-30T10:00:00Z', prerelease: false, draft: false, body: 'notes',
    assets: assets.map(([name, size]) => ({name, size, browser_download_url: `https://github.com/x/y/releases/download/${tag}/${name}`})), ...extra};
}

function fakeHttp(routes) {
  const calls = [];
  return {
    calls,
    async request(url, options = {}) {
      calls.push({url, headers: options.headers || {}});
      const route = routes(url, options.headers || {});
      const body = route.body;
      return {status: route.status ?? 200, ok: (route.status ?? 200) < 300, url, headers: route.headers || {},
        text: async () => typeof body === 'string' ? body : JSON.stringify(body), json: async () => body};
    },
  };
}

function makeStore({fs = fakeFs(), routes, downloads, packages, archives} = {}) {
  const http = fakeHttp(routes || (() => ({status: 404, body: {}})));
  const installed = [];
  const store = createStore({
    FileSystem: fs, http,
    Downloads: downloads || {enqueue: opts => { fs.writeFile(opts.destination, 'BYTES'); return task({}, [{state: 'downloading', written: 5, total: 5}]); }},
    Packages: packages || {install: opts => { installed.push(opts.path); return task({}, [{status: 'playable'}]); }},
    Archives: archives || {extract: () => task({artifacts: []})},
    Power: {keepAwake() {}}, Notifications: {show() {}},
    sleep: async () => {},
  });
  return {store, fs, http, installed};
}

const until = async (fn, tries = 50) => { for (let i = 0; i < tries; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 1)); } throw new Error('timeout'); };

// ---------------- assets ----------------
await test('kindOf by extension', () => {
  assert.equal(kindOf('a.pkg'), 'pkg'); assert.equal(kindOf('a.fpkg'), 'pkg');
  assert.equal(kindOf('ftpsrv-ps5.elf'), 'payload'); assert.equal(kindOf('etaHEN.bin'), 'payload');
  assert.equal(kindOf('app.ffpkg'), 'image'); assert.equal(kindOf('x.zip'), 'archive'); assert.equal(kindOf('x.tar.gz'), 'archive');
  assert.equal(kindOf('readme.md'), 'other');
});

await test('pickAsset prefers the PS5 payload over PS4, PC builds and checksums', () => {
  const assets = trimRelease(release('v1', [['ftpsrv-ps4.elf', 1], ['ftpsrv-ps5.elf', 1], ['ftpsrv.posix.elf', 1], ['ftpsrv-ps5.elf.sha256', 1], ['tool-windows.zip', 9]])).assets;
  assert.equal(pickAsset(assets).name, 'ftpsrv-ps5.elf');
});

await test('pickAsset honours a source regex', () => {
  const assets = trimRelease(release('v1', [['Server.zip', 1], ['ps5_suite_server.elf', 1]])).assets;
  assert.equal(pickAsset(assets, {asset: 'server\\.elf$'}).name, 'ps5_suite_server.elf');
  assert.equal(pickAsset(assets, {asset: '(('}).name, 'ps5_suite_server.elf'); // bad regex ignored
});

await test('PC builds of a tool are never picked', () => {
  const assets = trimRelease(release('v1', [['PS5Upload-1.4-win-x64.zip', 9], ['PS5Upload-1.4-mac-arm64.dmg', 9], ['ps5upload-setup.exe', 9], ['ps5upload.elf', 1]])).assets;
  assert.equal(pickAsset(assets).name, 'ps5upload.elf');
  assert.equal(pickAsset(trimRelease(release('v1', [['ps5_suite_server.elf', 1], ['PS5-Suite.zip', 9]])).assets).name, 'ps5_suite_server.elf');
});

await test('no usable asset -> null', () => {
  assert.equal(pickAsset(trimRelease(release('v1', [['notes.txt', 1], ['app.exe', 1]])).assets), null);
});

await test('pickRelease skips drafts and prereleases unless allowed', () => {
  const list = [{tag: 'v3', draft: true}, {tag: 'v2', prerelease: true}, {tag: 'v1'}];
  assert.equal(pickRelease(list).tag, 'v1');
  assert.equal(pickRelease(list, {prerelease: true}).tag, 'v2');
  assert.equal(pickRelease([{tag: 'b1', prerelease: true}]).tag, 'b1');
});

await test('safeFileName and ago', () => {
  assert.equal(safeFileName('etaHEN (v2).bin'), 'etaHEN _v2_.bin');
  assert.equal(safeFileName('../x'), 'x'.includes('.') ? 'x' : 'download.bin');
  assert.equal(ago(1000, 1000 + 5 * 60000), '5 min ago');
});

// ---------------- sources ----------------
await test('mergeSources: replace, hide, add, reject bad', () => {
  const merged = mergeSources(BUILTIN_SOURCES, [
    {id: 'ftpsrv', name: 'FTP!'}, {id: 'etahen', disabled: true},
    {id: 'mine', name: 'Mine', repo: 'me/mine'}, {id: 'bad id!', name: 'x', repo: 'a/b'}, {id: 'norepo', name: 'x'},
  ]);
  assert.equal(merged.find(s => s.id === 'ftpsrv').name, 'FTP!');
  assert.equal(merged.find(s => s.id === 'ftpsrv').repo, 'ps5-payload-dev/ftpsrv');
  assert.ok(!merged.some(s => s.id === 'etahen'));
  assert.equal(merged.find(s => s.id === 'mine').category, 'Tools');
  assert.ok(!merged.some(s => s.id === 'norepo'));
  assert.equal(merged.length, BUILTIN_SOURCES.length); // -1 hidden +1 added
});

await test('parseSourcesText accepts array or {sources}', () => {
  assert.equal(parseSourcesText('[{"id":"a"}]').length, 1);
  assert.equal(parseSourcesText('{"sources":[]}').length, 0);
  assert.throws(() => parseSourcesText('{"x":1}'));
});

await test('built-in sources are well formed', () => {
  const ids = new Set();
  for (const s of BUILTIN_SOURCES) {
    assert.match(s.id, /^[a-z0-9-]+$/); assert.ok(!ids.has(s.id)); ids.add(s.id);
    assert.match(s.repo, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);
    if (s.asset) new RegExp(s.asset);
    assert.ok(iconOf(s).startsWith('https://'));
  }
});

// ---------------- store: refresh ----------------
const releasesFor = {
  'ps5-payload-dev/ftpsrv': [release('v0.15', [['ftpsrv-ps4.elf', 10], ['ftpsrv-ps5.elf', 12]])],
};
function githubRoutes(map, etag = '"e1"') {
  return (url, headers) => {
    const repo = url.replace('https://api.github.com/repos/', '').split('/releases')[0];
    if (!map[repo]) return {status: 404, body: {message: 'Not Found'}};
    if (headers['If-None-Match'] === etag) return {status: 304, body: ''};
    return {status: 200, headers: {etag}, body: map[repo]};
  };
}

await test('refresh caches releases, then uses 304 on the next refresh', async () => {
  const {store, http} = makeStore({routes: githubRoutes(releasesFor)});
  await store.refresh({force: true});
  const ftp = store.entry('ftpsrv');
  assert.equal(ftp.status, 'new');
  assert.equal(ftp.asset.name, 'ftpsrv-ps5.elf');
  assert.equal(store.entry('etahen').status, 'error');
  const before = http.calls.length;
  await store.refresh({force: true});
  const second = http.calls.slice(before).find(c => c.url.includes('ftpsrv'));
  assert.equal(second.headers['If-None-Match'], '"e1"');
  assert.equal(store.entry('ftpsrv').release.tag, 'v0.15');
});

await test('refresh stops on a rate limit and keeps the message', async () => {
  const {store, http} = makeStore({routes: () => ({status: 403, body: {message: 'API rate limit exceeded for 1.2.3.4'}})});
  const note = await store.refresh({force: true});
  assert.match(note, /rate limit/);
  assert.equal(http.calls.filter(c => c.url.includes('api.github.com')).length, 1);
});

await test('renamed repo: 301 is followed once', async () => {
  const {store} = makeStore({routes: (url) => url.includes('/repos/itsPLK/ps5-payload-manager/')
    ? {status: 301, headers: {location: 'https://api.github.com/repositories/42/releases?per_page=5'}, body: {}}
    : url.includes('/repositories/42/') ? {status: 200, headers: {etag: '"x"'}, body: [release('v0.4.2', [['pldmgr.elf', 3]])]} : {status: 404, body: {}}});
  await store.refresh({force: true});
  assert.equal(store.entry('payload-manager').asset.name, 'pldmgr.elf');
});

// ---------------- store: jobs ----------------
await test('payload job: download, move into payload dir, record install, keep .old on update', async () => {
  const {store, fs} = makeStore({routes: githubRoutes(releasesFor)});
  await store.refresh({force: true});
  store.enqueue('ftpsrv');
  await until(() => store.jobs()[0].state === 'done');
  assert.equal(fs.files.get('/data/ps5_autoloader/ftpsrv-ps5.elf'), 'BYTES');
  assert.equal(store.entry('ftpsrv').status, 'installed');
  assert.ok(![...fs.dirs].some(d => d.startsWith('/data/j13ps-hb/downloads/ftpsrv-')));
  // a newer release appears
  releasesFor['ps5-payload-dev/ftpsrv'] = [release('v0.16', [['ftpsrv-ps5.elf', 12]])];
  const {store: store2, fs: fs2} = makeStore({fs, routes: githubRoutes(releasesFor, '"e2"')});
  await store2.refresh({force: true});
  assert.equal(store2.entry('ftpsrv').status, 'update');
  const summary = JSON.parse(fs2.files.get('/data/j13ps-hb/updates.json'));
  assert.deepEqual(summary.updates.map(u => [u.id, u.installed, u.latest]), [['ftpsrv', 'v0.15', 'v0.16']]);
  store2.enqueue('ftpsrv');
  await until(() => store2.jobs()[0].state === 'done');
  assert.ok(fs2.files.has('/data/ps5_autoloader/ftpsrv-ps5.elf.old'));
  assert.equal(store2.entry('ftpsrv').status, 'installed');
});

const SHA = 'ab'.repeat(32);
await test('normalizeSha256 accepts GitHub digests and bare hex only', () => {
  assert.equal(normalizeSha256(`sha256:${SHA.toUpperCase()}`), SHA);
  assert.equal(normalizeSha256(SHA), SHA);
  assert.equal(normalizeSha256('sha1:abc'), '');
  assert.equal(normalizeSha256(''), '');
  assert.equal(trimRelease(release('v1', [['a.elf', 1]])).assets[0].sha256, '');
});

await test('payload job passes the release SHA-256 to the downloader and marks the job verified', async () => {
  const seen = [];
  const fs = fakeFs();
  const rel = release('v1', [['ftpsrv-ps5.elf', 5]]);
  rel.assets[0].digest = `sha256:${SHA}`;
  const {store} = makeStore({fs, routes: githubRoutes({'ps5-payload-dev/ftpsrv': [rel]}),
    downloads: {enqueue: o => { seen.push(o); fs.writeFile(o.destination, 'BYTES'); return task({}); }}});
  await store.refresh({force: true});
  store.enqueue('ftpsrv');
  await until(() => store.jobs()[0].state === 'done');
  assert.equal(seen[0].sha256, SHA);
  assert.equal(store.jobs()[0].verified, true);
});

await test('a SHA-256 mismatch fails the job with a clear message and installs nothing', async () => {
  const fs = fakeFs();
  const rel = release('v1', [['ftpsrv-ps5.elf', 5]]);
  rel.assets[0].digest = `sha256:${SHA}`;
  const {store} = makeStore({fs, routes: githubRoutes({'ps5-payload-dev/ftpsrv': [rel]}),
    downloads: {enqueue: () => task(null, [], new Error('sha256 mismatch'))}});
  await store.refresh({force: true});
  store.enqueue('ftpsrv');
  await until(() => store.jobs()[0].state === 'failed' || store.jobs()[0].state === 'error');
  assert.match(store.jobs()[0].message || store.jobs()[0].error || '', /SHA-256/);
  assert.ok(!fs.files.has('/data/ps5_autoloader/ftpsrv-ps5.elf'));
});

await test('a release cache without the sha256 schema is refetched without If-None-Match', async () => {
  const http = fakeHttp(() => ({status: 200, headers: {etag: '"n"'}, body: [release('v1', [['a.elf', 1]])]}));
  const gh = createGitHub({http});
  const old = await gh.releases('x/y', {etag: '"old"', releases: []});
  assert.equal(http.calls[0].headers?.['If-None-Match'], undefined);
  assert.equal(old.schema, RELEASE_SCHEMA);
  await gh.releases('x/y', old);
  assert.equal(http.calls[1].headers?.['If-None-Match'], '"n"');
});

await test('pkg job installs through Packages and cleans the download', async () => {
  const {store, installed, fs} = makeStore({routes: githubRoutes({'barisyild/airpsx': [release('1.0', [['AirPSX.pkg', 50]])]})});
  await store.refresh({force: true});
  store.enqueue('airpsx');
  await until(() => store.jobs()[0].state === 'done');
  assert.equal(installed.length, 1);
  assert.match(installed[0], /AirPSX\.pkg$/);
  assert.ok(!fs.files.has(installed[0]));
  assert.equal(store.jobs()[0].message, 'Installed');
});

await test('archive with an app folder goes to /data/homebrew', async () => {
  const fs = fakeFs();
  const {store} = makeStore({fs, routes: githubRoutes({'SynoPiia/PSXS5': [release('2.2.0', [['PSXS5-2.2.0.zip', 80]])]}),
    archives: {extract: ({destination}) => { fs.mkdir(`${destination}/PPSA97510/sce_sys`); fs.writeFile(`${destination}/PPSA97510/eboot.bin`, 'E'); return task({artifacts: []}); }}});
  await store.refresh({force: true});
  store.enqueue('psxs5');
  await until(() => ['done', 'failed'].includes(store.jobs()[0].state));
  assert.equal(store.jobs()[0].state, 'done', store.jobs()[0].error);
  assert.equal(fs.files.get('/data/homebrew/PPSA97510/eboot.bin'), 'E');
});

await test('archive with a pkg artifact installs it', async () => {
  const fs = fakeFs();
  const {store, installed} = makeStore({fs, routes: githubRoutes({'SynoPiia/PSXS5': [release('2.2.0', [['PSXS5.zip', 80]])]}),
    archives: {extract: ({destination}) => { fs.mkdir(destination); fs.writeFile(`${destination}/x.pkg`, 'P'); return task({artifacts: [{path: `${destination}/x.pkg`}]}); }}});
  await store.refresh({force: true});
  store.enqueue('psxs5');
  await until(() => store.jobs()[0].state === 'done');
  assert.equal(installed.length, 1);
});

await test('not enough space fails before downloading', async () => {
  const fs = fakeFs(); fs.free = 10;
  let enqueued = 0;
  const {store} = makeStore({fs, routes: githubRoutes(releasesFor), downloads: {enqueue: () => { enqueued++; return task({}); }}});
  await store.refresh({force: true});
  store.enqueue('ftpsrv');
  await until(() => store.jobs()[0].state === 'failed');
  assert.match(store.jobs()[0].error, /Not enough space/);
  assert.equal(enqueued, 0);
});

await test('download failure marks the job failed; retry queues again; duplicates refused', async () => {
  let n = 0;
  const fs = fakeFs();
  const {store} = makeStore({fs, routes: githubRoutes(releasesFor), downloads: {enqueue: (o) => { n++; if (n === 1) return task(null, [], new Error('provider denied the file')); fs.writeFile(o.destination, 'B'); return task({}); }}});
  await store.refresh({force: true});
  const job = store.enqueue('ftpsrv');
  await until(() => store.jobs()[0].state === 'failed');
  store.retry(job.id);
  assert.throws(() => store.enqueue('ftpsrv'), /already in the queue/);
  await until(() => store.jobs()[1].state === 'done');
});

await test('sources.json from USB is imported and merged', async () => {
  const fs = fakeFs();
  fs.writeFile('/mnt/usb0/j13ps-sources.json', JSON.stringify([{id: 'mine', name: 'Mine', repo: 'me/mine', category: 'Tool'}]));
  const {store} = makeStore({fs});
  const note = store.importSourcesFromUsb();
  assert.match(note, /1 from sources.json/);
  assert.ok(store.entries().some(e => e.source.id === 'mine'));
  assert.ok(fs.files.has('/data/j13ps-hb/sources.json'));
});

await test('state survives a restart', async () => {
  const fs = fakeFs();
  const {store} = makeStore({fs, routes: githubRoutes(releasesFor)});
  await store.refresh({force: true});
  const {store: again} = makeStore({fs, routes: () => { throw new Error('no network'); }});
  assert.equal(again.entry('ftpsrv').release.tag, store.entry('ftpsrv').release.tag);
});

// ---------------- feeds ----------------
await test('parseFeed: bare array, mixed field names, skips entries without URL, unique ids', () => {
  const items = parseFeed([
    {name: 'elfldr', version: 'v0.28', url: 'https://github.com/ps5-payload-dev/elfldr/releases/download/v0.28/elfldr-ps5.elf', description: 'ELF loader', category: 'Kernel'},
    {title: 'BFpilot', tag: 'v0.4.4', download_url: 'https://github.com/ItsBlurf/BFpilot/releases/download/v0.4.4/BFpilot.elf', source: 'https://github.com/ItsBlurf/BFpilot', filename: 'BFpilot.elf'},
    {name: 'broken'},
    {name: 'garlic', url: 'https://git.etawen.dev/earthonion/garlic/garlic.elf'},
  ], 'f');
  assert.equal(items.length, 3);
  assert.equal(items[0].repo, 'ps5-payload-dev/elfldr'); assert.equal(items[0].filename, 'elfldr-ps5.elf'); assert.equal(items[0].category, 'Enabler');
  assert.equal(items[1].name, 'BFpilot'); assert.equal(items[1].version, 'v0.4.4'); assert.equal(items[1].repo, 'ItsBlurf/BFpilot');
  assert.equal(items[2].repo, null); assert.equal(items[2].id, 'garlic');
  assert.equal(parseFeed({payloads: [{name: 'x', url: 'https://a/b/x.elf'}]}).length, 1);
  assert.equal(repoOf('owner/repo.git'), 'owner/repo'); assert.equal(normalizeCategory('FTP server'), 'Network');
});

await test('feed entries join the catalogue; matching repos use the feed version without an API call', async () => {
  const feed = [
    {name: 'ftpsrv', version: 'v0.22', url: 'https://github.com/ps5-payload-dev/ftpsrv/releases/download/v0.22/ftpsrv-ps5.elf'},
    {name: 'Brand New', version: '1.0', url: 'https://github.com/someone/brand-new/releases/download/1.0/new.elf', description: 'New payload'},
  ];
  const {store, http} = makeStore({routes: url => url.includes('payloads.json') ? {status: 200, headers: {etag: '"f"'}, body: url.includes('itsPLK') ? feed : []} : {status: 404, body: {}}});
  await store.refresh({force: true});
  assert.equal(store.entry('ftpsrv').release.tag, 'v0.22');
  assert.equal(store.entry('ftpsrv').asset.name, 'ftpsrv-ps5.elf');
  assert.ok(!http.calls.some(c => c.url.includes('/repos/ps5-payload-dev/ftpsrv/')));
  assert.equal(store.entry('brand-new').source.name, 'Brand New');
  assert.equal(store.entry('brand-new').status, 'new');
  store.setFeedsOn(false);
  assert.equal(store.entry('brand-new'), null);
});

// ---------------- autoload ----------------
await test('autoload: parse, add with wait, keep foreign lines, move, remove with its wait', () => {
  let lines = parseAutoload('# mine\n@sync\n!5000\nftpsrv-ps5.elf\n!1000\nkstuff.elf\n');
  assert.deepEqual(autoloadOrder(lines), ['ftpsrv-ps5.elf', 'kstuff.elf']);
  lines = addToAutoload(lines, 'BFpilot.elf');
  assert.deepEqual(autoloadOrder(lines), ['ftpsrv-ps5.elf', 'kstuff.elf', 'BFpilot.elf']);
  assert.equal(addToAutoload(lines, 'BFpilot.elf'), lines);
  assert.throws(() => addToAutoload(lines, 'elfldr-ps5.elf'), /autoloader itself/);
  lines = moveInAutoload(lines, 'BFpilot.elf', -1);
  assert.deepEqual(autoloadOrder(lines), ['ftpsrv-ps5.elf', 'BFpilot.elf', 'kstuff.elf']);
  lines = removeFromAutoload(lines, 'ftpsrv-ps5.elf');
  const text = serializeAutoload(lines);
  assert.ok(text.startsWith('# mine\n@sync\n'));
  assert.ok(!text.includes('!5000'));
  assert.ok(text.includes('!1000\nkstuff.elf'));
  assert.ok(text.endsWith('\n'));
});

// ---------------- library ----------------
await test('library: lists payloads in autoload order, toggles, records versions, deletes', () => {
  const fs = fakeFs();
  const dir = '/data/ps5_autoloader';
  fs.mkdir(dir);
  fs.writeFile(`${dir}/a.elf`, 'A'); fs.writeFile(`${dir}/b.bin`, 'BB'); fs.writeFile(`${dir}/notes.txt`, 'x');
  fs.writeFile(`${dir}/autoload.txt`, '!1000\nb.bin\nghost.elf\n');
  const lib = createLibrary({FileSystem: fs, payloadDir: () => dir});
  assert.deepEqual(lib.list().map(i => [i.name, i.autoload]), [['b.bin', 1], ['a.elf', 0]]);
  assert.deepEqual(lib.missing(), ['ghost.elf']);
  lib.setAutoload('a.elf', true);
  assert.equal(lib.list().find(i => i.name === 'a.elf').autoload, 3);
  lib.recordVersion('a.elf', 'v2', 'x');
  assert.equal(lib.list().find(i => i.name === 'a.elf').version, 'v2');
  lib.remove('a.elf');
  assert.ok(!fs.files.has(`${dir}/a.elf`));
  assert.ok(!fs.files.get(`${dir}/autoload.txt`).includes('a.elf'));
  assert.ok(validPayloadName('kstuff-lite-1.11.elf')); assert.ok(!validPayloadName('../x.elf')); assert.ok(!validPayloadName('a.txt'));
});

await test('payload job records the version and can load after download', async () => {
  const fs = fakeFs();
  const loaded = [];
  const lib = createLibrary({FileSystem: fs, payloadDir: () => '/data/ps5_autoloader'});
  const http = fakeHttp(githubRoutes(releasesFor));
  const store = createStore({FileSystem: fs, http, library: lib, agent: {load: async name => loaded.push(name)},
    Downloads: {enqueue: o => { fs.writeFile(o.destination, 'E'); return task({}); }}, Packages: {}, Archives: {}, sleep: async () => {}});
  await store.refresh({force: true});
  store.enqueue('ftpsrv', null, {loadAfter: true});
  await until(() => store.jobs()[0].state === 'done');
  assert.deepEqual(loaded, ['ftpsrv-ps5.elf']);
  assert.match(store.jobs()[0].message, /and loaded/);
  assert.equal(lib.versions()['ftpsrv-ps5.elf'].version, store.entry('ftpsrv').release.tag);
});

// ---------------- Payload Manager (itsPLK) layout ----------------
function pldmgrFs() {
  const fs = fakeFs();
  const P = '/data/pldmgr/payloads';
  fs.mkdir(`${P}/local/kstuff-ng`); fs.mkdir(`${P}/repo/elfldr@e8`); fs.mkdir(`${P}/repo/multi@e8`);
  fs.writeFile(`${P}/local/kstuff-ng/kstuff-ng-1.0.2.elf`, 'K');
  fs.writeFile(`${P}/local/kstuff-ng/meta.json`, '{"schema":2,"kind":"local","filename":"kstuff-ng-1.0.2.elf"}');
  fs.writeFile(`${P}/repo/elfldr@e8/elfldr_v0.28.elf`, 'E');
  fs.writeFile(`${P}/repo/elfldr@e8/meta.json`, '{"schema":2,"kind":"repo","filename":"elfldr_v0.28.elf","name":"elfldr","version":"v0.28"}');
  fs.writeFile(`${P}/repo/multi@e8/a.elf`, 'A'); fs.writeFile(`${P}/repo/multi@e8/b.elf`, 'B');
  fs.writeFile('/data/pldmgr/autoload.txt', 'local/kstuff-ng\n!1000\nrepo/elfldr@e8\n');
  return fs;
}

await test('Payload Manager: folder names, meta.json files, the default folder gives way', () => {
  const fs = pldmgrFs();
  assert.equal(resolvePayloadDir(fs, '/data/ps5_autoloader', '/data/ps5_autoloader'), PLDMGR_DIR);
  assert.equal(resolvePayloadDir(fs, '/data/payloads', '/data/ps5_autoloader'), '/data/payloads');
  assert.equal(resolvePayloadDir(fakeFs(), '/data/ps5_autoloader', '/data/ps5_autoloader'), '/data/ps5_autoloader');
  assert.ok(validRef('repo/elfldr@e8cce5d1')); assert.ok(!validRef('local/../x')); assert.ok(!validRef('kstuff.elf'));
  const lib = createLibrary({FileSystem: fs, payloadDir: () => PLDMGR_DIR});
  const items = lib.list();
  assert.deepEqual(items.map(item => item.name), ['local/kstuff-ng', 'repo/elfldr@e8']);   // multi@e8 is ambiguous
  assert.equal(items[0].file, 'kstuff-ng-1.0.2.elf'); assert.equal(items[0].autoload, 1);
  assert.equal(items[1].version, 'v0.28'); assert.equal(items[1].title, 'elfldr'); assert.equal(items[1].kind, 'repo');
  assert.deepEqual(lib.missing(), []);
  assert.throws(() => lib.remove('repo/elfldr@e8'), /boot chain/);
  assert.throws(() => lib.remove('local/kstuff-ng'), /boot chain/);
  // A repository payload the owner does not want: its whole folder goes, and its autoload line.
  fs.mkdir('/data/pldmgr/payloads/repo/nanodns@e8'); fs.writeFile('/data/pldmgr/payloads/repo/nanodns@e8/nanodns.elf', 'N');
  fs.writeFile('/data/pldmgr/autoload.txt', 'local/kstuff-ng\n!1000\nrepo/nanodns@e8\nrepo/elfldr@e8\n');
  lib.remove('repo/nanodns@e8');
  assert.ok(!fs.exists('/data/pldmgr/payloads/repo/nanodns@e8'));
  assert.equal(fs.readFile('/data/pldmgr/autoload.txt'), 'local/kstuff-ng\nrepo/elfldr@e8\n');   // with its own wait line
});

await test('Payload Manager: a store download gets its own local folder with meta.json', async () => {
  const fs = pldmgrFs();
  const loaded = [];
  const lib = createLibrary({FileSystem: fs, payloadDir: () => resolvePayloadDir(fs, '/data/ps5_autoloader', '/data/ps5_autoloader')});
  const http = fakeHttp(githubRoutes(releasesFor));
  const store = createStore({FileSystem: fs, http, library: lib, agent: {load: async name => loaded.push(name)},
    Downloads: {enqueue: o => { fs.writeFile(o.destination, 'E'); return task({}); }}, Packages: {}, Archives: {}, sleep: async () => {}});
  await store.refresh({force: true});
  store.enqueue('ftpsrv', null, {loadAfter: true});
  await until(() => store.jobs()[0].state === 'done');
  const folder = '/data/pldmgr/payloads/local/ftpsrv-ps5';
  assert.equal(fs.readFile(`${folder}/ftpsrv-ps5.elf`), 'E');
  assert.equal(JSON.parse(fs.readFile(`${folder}/meta.json`)).filename, 'ftpsrv-ps5.elf');
  assert.deepEqual(loaded, ['local/ftpsrv-ps5']);
  assert.equal(lib.versions()['local/ftpsrv-ps5'].version, store.entry('ftpsrv').release.tag);
  assert.ok(!fs.exists('/data/ps5_autoloader/ftpsrv-ps5.elf'));
  store.enqueue('ftpsrv', null, {});
  await until(() => store.jobs().filter(job => job.state === 'done').length === 2);
  assert.ok(fs.exists(`${folder}/ftpsrv-ps5.elf.old`));
  lib.rollback('local/ftpsrv-ps5');
  assert.ok(lib.list().find(item => item.name === 'local/ftpsrv-ps5').hasOld);
});

await test('Payload Manager: the store counts its own installs (same version = Installed, older = Payload Mgr)', async () => {
  const fs = pldmgrFs();
  const lib = createLibrary({FileSystem: fs, payloadDir: () => PLDMGR_DIR});
  const http = fakeHttp(githubRoutes(releasesFor));
  const store = createStore({FileSystem: fs, http, library: lib, Downloads: {}, Packages: {}, Archives: {}, sleep: async () => {}});
  await store.refresh({force: true});
  const tag = store.entry('ftpsrv').release.tag;
  const folder = '/data/pldmgr/payloads/repo/ftpsrv-drakmor@d8';
  fs.mkdir(folder); fs.writeFile(`${folder}/ftpsrv-ps5.elf`, 'F');
  fs.writeFile(`${folder}/meta.json`, JSON.stringify({kind: 'repo', filename: 'ftpsrv-ps5.elf', version: tag.replace(/^v/, '')}));
  assert.equal(store.entry('ftpsrv').status, 'installed');
  fs.writeFile(`${folder}/meta.json`, JSON.stringify({kind: 'repo', filename: 'ftpsrv-ps5.elf', version: '0.0.1'}));
  assert.equal(store.entry('ftpsrv').status, 'managed');
  assert.throws(() => store.enqueue('ftpsrv'), /Payload Manager/);
  assert.equal(store.updateAll(), 0);
});

// ---------------- firmware ----------------
await test('firmware numbers and ranges', () => {
  assert.equal(fwNumber('13.60'), 1360); assert.equal(fwNumber('13.6'), 1360); assert.equal(fwNumber('13600007'), 1360);
  assert.equal(fwNumber('FW 7.61'), 761); assert.equal(fwNumber(''), null);
  assert.deepEqual(parseFirmwareRange({fw: '10.00-13.60'}), {min: 1000, max: 1360});
  assert.deepEqual(parseFirmwareRange({fw: ['11.20', '13.40', '13.60']}), {min: 1120, max: 1360});
  assert.deepEqual(parseFirmwareRange({min_fw: '3.00', max_fw: '7.61'}), {min: 300, max: 761});
  assert.deepEqual(parseFirmwareRange({firmware: '7.00+'}), {min: 700, max: null});
  assert.equal(parseFirmwareRange({name: 'x'}), null);
  assert.equal(compatibility({min: 1000, max: 1360}, 1360), 'yes');
  assert.equal(compatibility({min: 300, max: 602}, 1360), 'no');
  assert.equal(compatibility(null, 1360), 'unknown');
  assert.equal(compatibility({min: 300, max: 602}, null), 'unknown');
});

await test('the store hides projects stated not to support the console firmware', async () => {
  const feed = [
    {name: 'Old Only', version: '1', url: 'https://github.com/a/old-only/releases/download/1/old.elf', fw_min: '3.00', fw_max: '7.61'},
    {name: 'Fits', version: '1', url: 'https://github.com/a/fits/releases/download/1/fits.elf', fw: '7.00-13.60'},
  ];
  const fs = fakeFs();
  const http = fakeHttp(url => url.includes('itsPLK') ? {status: 200, body: feed} : {status: 404, body: {}});
  const store = createStore({FileSystem: fs, http, consoleFirmware: () => 1360, Downloads: {}, Packages: {}, Archives: {}, sleep: async () => {}});
  await store.refresh({force: true});
  const shown = store.entries({forConsole: true}).map(e => e.source.id);
  assert.ok(shown.includes('fits')); assert.ok(!shown.includes('old-only'));
  assert.ok(!shown.includes('ps5-linux-loader'));      // built-in fw 3.00-6.02
  assert.ok(shown.includes('welcome-hub'));            // built-in fw 10.00-13.60
  assert.ok(shown.includes('ftpsrv'));                 // not stated: kept (untested)
  assert.equal(store.entry('fits').compat, 'yes'); assert.equal(store.entry('ftpsrv').compat, 'unknown');
  store.setShowIncompatible(true);
  assert.ok(store.entries({forConsole: true}).some(e => e.source.id === 'old-only'));
});

await test('library: pins, keep running, rollback, profiles', () => {
  const fs = fakeFs();
  const dir = '/data/ps5_autoloader';
  fs.mkdir(dir);
  fs.writeFile(`${dir}/a.elf`, 'NEW'); fs.writeFile(`${dir}/a.elf.old`, 'OLD'); fs.writeFile(`${dir}/b.elf`, 'B');
  fs.writeFile(`${dir}/autoload.txt`, '!1000\na.elf\n');
  const lib = createLibrary({FileSystem: fs, payloadDir: () => dir});
  lib.setPinned('b.elf', true);
  assert.equal(lib.list()[0].name, 'b.elf');                       // pinned first
  assert.equal(lib.list().find(i => i.name === 'a.elf').hasOld, true);
  lib.setWatched('a.elf', true);
  assert.equal(lib.list().find(i => i.name === 'a.elf').watched, true);
  lib.setWatched('a.elf', false);
  assert.equal(fs.files.get('/data/j13ps-hb/watch.txt').trim(), '');
  lib.rollback('a.elf');
  assert.equal(fs.files.get(`${dir}/a.elf`), 'OLD'); assert.equal(fs.files.get(`${dir}/a.elf.old`), 'NEW');
  assert.throws(() => lib.rollback('b.elf'), /No previous version/);
  lib.saveProfile('game', 'Game');
  assert.deepEqual(lib.profiles().map(p => [p.id, p.name, p.payloads]), [['game', 'Game', ['a.elf']]]);
  fs.writeFile(`${dir}/autoload.txt`, 'b.elf\n');
  lib.applyProfile('game');
  assert.equal(fs.files.get(`${dir}/autoload.txt`), '# Game\n!1000\na.elf\n');
  assert.equal(fs.files.get(`${dir}/autoload.txt.bak`), 'b.elf\n');
  assert.throws(() => lib.saveProfile('autoload', 'x'), /Invalid/);
});

await test('J13 Hub widgets install into /data/wh-widgets and keep settings', () => {
  const fs = fakeFs();
  fs.mkdir('/data/wh-widgets/j13.lunar'); fs.writeFile('/data/wh-widgets/j13.lunar/.settings.json', '{"accents":false}');
  const first = installWidgets(fs);
  assert.equal(first.installed, widgetList().length);
  assert.ok(fs.files.get('/data/wh-widgets/j13.payloads/widget.js').includes('wh.register'));
  assert.equal(fs.files.get('/data/wh-widgets/j13.lunar/.settings.json'), '{"accents":false}');
  assert.deepEqual(installWidgets(fs), {installed: 0, updated: 0});
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
