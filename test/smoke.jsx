// Renders every screen with fake console modules: catches runtime errors in the JSX.
// Run: bun test/smoke.jsx
import {plugin} from 'bun';
import React from 'react';
import {renderToString} from 'react-dom/server';

const files = new Map(); const dirs = new Set(['/', '/data', '/download0']);
const parent = p => p.slice(0, p.lastIndexOf('/')) || '/';
const rel = (tag, assets) => ({tag_name: tag, name: tag, published_at: '2026-11-30T10:00:00Z', body: '## Changes\n- Fixed **things** 🚀\n- More [link](http://x)', assets: assets.map(([n, s]) => ({name: n, size: s, browser_download_url: `https://github.com/a/b/releases/download/${tag}/${n}`}))});
globalThis.__mockNative = {
  FileSystem: {
    dataDir: '/download0',
    exists: p => files.has(p) || dirs.has(p), readFile: p => files.get(p), writeFile: (p, t) => files.set(p, t),
    mkdir: p => { let c = ''; for (const x of p.split('/').filter(Boolean)) { c += '/' + x; dirs.add(c); } },
    rename: (a, b) => { files.set(b, files.get(a)); files.delete(a); }, readDir: () => [], chmod() {}, removeTree: p => files.delete(p), removeAsync: async p => files.delete(p),
    diskUsage: () => ({total: 1e12, free: 5e11}),
  },
  Http: {request: async (url) => {
    const ok = url.includes('ftpsrv') ? [rel('v0.15', [['ftpsrv-ps5.elf', 120000], ['ftpsrv-ps4.elf', 110000]])]
      : url.includes('airpsx') ? [rel('1.2', [['AirPSX.pkg', 52000000]])] : null;
    return {status: ok ? 200 : 404, ok: !!ok, url, headers: {etag: '"x"'}, text: async () => '', json: async () => ok || {}};
  }},
  Downloads: {enqueue: () => ({subscribe: fn => { fn({state: 'downloading', written: 40000, total: 120000, bytesPerSecond: 900000}); return () => {}; }, done: new Promise(() => {}), cancel() {}})},
  Packages: {install: () => ({subscribe: () => () => {}, done: Promise.resolve()})},
  Archives: {extract: () => ({subscribe: () => () => {}, done: Promise.resolve({artifacts: []})})},
};

plugin({name: 'ps5-mocks', setup(build) {
  build.module('@ps5-react/core', async () => ({exports: await import('./mock/core.jsx'), loader: 'object'}));
  build.onResolve({filter: /\.wav$/}, args => ({path: args.path, namespace: 'wav'}));
  build.onLoad({filter: /.*/, namespace: 'wav'}, () => ({exports: {default: 'sound'}, loader: 'object'}));
}});

const ui = await import('../index.jsx');
const {store, log, library, agent} = ui.bootOnce(() => {});
const fsm = globalThis.__mockNative.FileSystem;
fsm.mkdir('/data/ps5_autoloader');
fsm.readDir = p => p === '/data/ps5_autoloader' ? [{name: 'kstuff.elf', isFile: true, size: 90000}, {name: 'ftpsrv-ps5.elf', isFile: true, size: 120000}, {name: 'ftpsrv-ps5.elf.old', isFile: true, size: 110000}] : p === '/data/j13ps-hb/profiles' ? [{name: 'game.txt', isFile: true}] : [];
fsm.writeFile('/data/j13ps-hb/profiles/game.txt', '# Game\n!1000\nkstuff.elf\n');
fsm.writeFile('/data/j13ps-hb/pins.txt', 'ftpsrv-ps5.elf\n');
fsm.writeFile('/data/j13ps-hb/watch.txt', 'kstuff.elf\n');
fsm.writeFile('/data/ps5_autoloader/autoload.txt', '!1000\nkstuff.elf\n');
fsm.writeFile('/data/j13ps-hb/agent-pin.txt', '4821');
const check = (label, element) => {
  const html = renderToString(element);
  if (!html || html.length < 50) throw new Error(`${label}: empty render`);
  console.log('render ok', label.padEnd(22), `${html.length} chars`);
  return html;
};

check('App (store tab)', React.createElement(ui.App));
await store.refresh({force: true});
let html = check('Store after refresh', React.createElement(ui.StorePage, {store, category: 'All', onOpen() {}}));
if (!html.includes('v0.15')) throw new Error('store page misses the release tag');
check('Store: Network filter', React.createElement(ui.StorePage, {store, category: 'Network', onOpen() {}}));
html = check('Detail ftpsrv', React.createElement(ui.DetailPage, {store, id: 'ftpsrv', onClose() {}, onMessage() {}}));
if (!html.includes('ftpsrv-ps5.elf') || !html.includes('/data/ps5_autoloader')) throw new Error('detail misses file/destination');
if (html.includes('🚀') || html.includes('**')) throw new Error('notes not cleaned');
check('Detail etahen (error)', React.createElement(ui.DetailPage, {store, id: 'etahen', onClose() {}, onMessage() {}}));
store.enqueue('ftpsrv');
await new Promise(r => setTimeout(r, 5));
html = check('Downloads (1 active)', React.createElement(ui.DownloadsPage, {store}));
if (!html.includes('Cancel') || !html.includes('width')) throw new Error('downloads page misses progress/cancel');
check('Detail while busy', React.createElement(ui.DetailPage, {store, id: 'ftpsrv', onClose() {}, onMessage() {}}));
check('Settings', React.createElement(ui.SettingsPage, {store, log, agent, onMessage() {}}));
html = check('Payloads', React.createElement(ui.PayloadsPage, {store, library, agent, onMessage() {}}));
for (const want of ['Auto #1', 'kstuff.elf', 'Load now', 'Load Game (1)', 'Boot with Game', 'Roll back to previous', 'keep running', '* ftpsrv-ps5.elf']) if (!html.includes(want)) throw new Error('payloads page lacks ' + want);
check('Downloads (empty)', React.createElement(ui.DownloadsPage, {store: {...store, jobs: () => []}}));
console.log('smoke ok');
