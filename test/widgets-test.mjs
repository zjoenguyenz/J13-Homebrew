// Renders every J13 Hub widget with a fake Welcome Hub SDK (globalThis.__wh) and a fake
// J13PS Agent, and checks the lunar calendar against known dates.
// Run: NODE_PATH=<react> bun test/widgets-test.mjs
import React from 'react';
import {renderToString} from 'react-dom/server';
import {readFileSync, readdirSync} from 'node:fs';

let failures = 0;
const ok = (name, cond, extra = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${cond ? '' : ' ' + extra}`); if (!cond) failures++; };

const ALLOWED_SIZES = [72, 54, 45, 36, 30, 27, 24, 21, 18, 15];
const F = {Size3XLarge: 72, Size2XLarge: 54, SizeXLarge: 45, SizeLarge: 36, SizeNormal: 30, SizeSmall: 27, SizeXSmall: 24, Size2XSmall: 21, Size3XSmall: 18, Size4XSmall: 15};
function checkStyle(style) {
  const flat = [].concat(style || []).flat(5).filter(Boolean);
  for (const s of flat) if (s.fontSize !== undefined && !ALLOWED_SIZES.includes(s.fontSize)) throw new Error('Unsupported fontSize ' + s.fontSize);
}
const host = (tag) => (props) => { checkStyle(props.style); return React.createElement(tag, {'data-style': JSON.stringify(props.style || null)}, props.children); };
let registered = null;
const pressed = {};
const wh = {
  React, View: host('div'), Text: host('span'), Image: host('img'), Label: host('span'),
  Title: (p) => React.createElement('h3', null, p.children, p.badge ? ' [' + p.badge + ']' : ''),
  IconPS: host('i'), FontSizePS: F,
  StyleSheet: {create: (x) => x},
  Focusable: (p) => React.createElement('button', null, typeof p.children === 'function' ? p.children(false) : p.children),
  Button: {Cross: 'Enter', Square: 'Square', Up: 'Up', Down: 'Down'},
  onPressed: (b, fn) => { pressed[b] = fn; },
  logger: () => () => {}, playSound: () => true, notify: () => Promise.resolve(true), launch: () => Promise.resolve(true),
  AlertDialogPS: (p) => React.createElement('dialog', null, p.title),
  useGame: () => ({running: true, titleId: 'PPSA01325', name: 'Astro Bot'}),
  usePages: undefined,
  register: (c) => { registered = c; },
  __test: {},
};
globalThis.__wh = wh;
globalThis.fetch = () => new Promise(() => {});   // server render: effects do not run

// ---- lunar calendar against known dates
const dir = new URL('../widgets/', import.meta.url);
new Function(readFileSync(new URL('j13.lunar/widget.js', dir), 'utf8'))();
const L = wh.__test.lunar;
const known = [
  [[17, 2, 2026], [1, 1, 2026, 0], 'Tet Binh Ngo 2026'],
  [[29, 1, 2025], [1, 1, 2025, 0], 'Tet At Ty 2025'],
  [[10, 2, 2024], [1, 1, 2024, 0], 'Tet Giap Thin 2024'],
  [[25, 9, 2026], [15, 8, 2026, 0], 'Trung Thu 2026'],
  [[17, 9, 2024], [15, 8, 2024, 0], 'Trung Thu 2024'],
  [[6, 2, 2027], [1, 1, 2027, 0], 'Tet Dinh Mui 2027'],
  [[20, 7, 2023], [3, 6, 2023, 0], 'mid-year 2023'],
];
for (const [solar, lunar, name] of known) {
  const got = L.solarToLunar(...solar);
  ok('lunar ' + name, JSON.stringify(got) === JSON.stringify(lunar), JSON.stringify(got));
}
ok('leap month 2025 (6 nhuan)', L.solarToLunar(25, 7, 2025)[3] === 1, JSON.stringify(L.solarToLunar(25, 7, 2025)));
ok('next event from 2026-12-04', /Tết Dương lịch|Giáng sinh/.test((L.nextEvent({d: 4, m: 12, y: 2026}) || {}).name || ''));
ok('accents off', L.plain('Tết Trung Thu Đà Nẵng') === 'Tet Trung Thu Da Nang', L.plain('Tết Trung Thu Đà Nẵng'));

// ---- every widget: ASCII source, valid config, registers once, renders at each size
for (const id of readdirSync(dir)) {
  const src = readFileSync(new URL(id + '/widget.js', dir), 'utf8');
  const config = JSON.parse(readFileSync(new URL(id + '/config.json', dir), 'utf8'));
  ok(id + ' ascii source', /^[\x00-\x7f]*$/.test(src));
  ok(id + ' config id matches folder', config.id === id);
  registered = null;
  new Function(src)();
  ok(id + ' registers', typeof registered === 'function');
  const sizes = config.size === 0 ? [[null, 56]] : [[504, 152], [504, 328], [504, 504]];
  for (const [width, height] of sizes) {
    try {
      const settings = {};
      for (const s of config.settings || []) settings[s.id] = s.default;
      const html = renderToString(React.createElement(registered, {width, height, config, settings, focused: true, hubVisible: true,
        storage: {get: () => Promise.resolve(null), set: () => Promise.resolve()}, setVisible: () => {}}));
      ok(`${id} renders ${width}x${height}`, html.length > 20);
    } catch (e) {
      ok(`${id} renders ${width}x${height}`, false, e.message);
    }
  }
}
console.log(failures ? `\n${failures} FAILED` : '\nall widget checks passed');
process.exit(failures ? 1 : 0);
