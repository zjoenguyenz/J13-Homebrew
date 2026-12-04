// J13PS Homebrew — the payload library on the console: the files in the
// payload folder, autoload.txt, and which version of each file we put there.
//
// Files: <payloadDir>/*.elf|bin|lua, <payloadDir>/autoload.txt,
// /data/j13ps-hb/payload-versions.json ({filename: {version, source, at}}),
// shared with J13PS Agent (the phone app writes it through the agent too).
import {parseAutoload, serializeAutoload, autoloadOrder, addToAutoload, removeFromAutoload, moveInAutoload} from './autoload.js';

export const VERSIONS_PATH = '/data/j13ps-hb/payload-versions.json';
const PAYLOAD_FILE = /\.(elf|bin|lua)$/i;

export function validPayloadName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._ ()+-]{0,120}$/.test(name) && PAYLOAD_FILE.test(name) && !name.includes('..');
}

export function createLibrary({FileSystem, payloadDir, log = () => {}, now = () => Date.now()}) {
  const dir = () => payloadDir();
  const autoloadPath = () => `${dir()}/autoload.txt`;

  function readText(path, fallback = '') {
    try { return FileSystem.exists(path) ? FileSystem.readFile(path) : fallback; } catch { return fallback; }
  }

  function writeAtomic(path, text) {
    FileSystem.mkdir(path.slice(0, path.lastIndexOf('/')), {recursive: true});
    FileSystem.writeFile(`${path}.tmp`, text, {sync: true});
    FileSystem.rename(`${path}.tmp`, path);
    try { FileSystem.chmod(path, 0o777); } catch { /* best effort */ }
  }

  function versions() {
    try { return JSON.parse(readText(VERSIONS_PATH, '{}')) || {}; } catch { return {}; }
  }

  function recordVersion(filename, version, source) {
    const all = versions();
    all[filename] = {version, source, at: now()};
    writeAtomic(VERSIONS_PATH, JSON.stringify(all, null, 1));
  }

  function autoloadLines() {
    return parseAutoload(readText(autoloadPath()));
  }

  function saveAutoload(lines) {
    writeAtomic(autoloadPath(), serializeAutoload(lines));
  }

  /** [{name, size, modified, autoload: position (1-based) or 0, version}] sorted: autoload order first. */
  function list() {
    let files = [];
    try { files = FileSystem.readDir(dir()); } catch { return []; }
    const order = autoloadOrder(autoloadLines());
    const known = versions();
    return files
      .filter(item => item.isFile && PAYLOAD_FILE.test(item.name))
      .map(item => ({
        name: item.name, size: item.size, modified: item.modified,
        autoload: order.indexOf(item.name) + 1,
        version: known[item.name]?.version || '',
      }))
      .sort((a, b) => (a.autoload || 1e9) - (b.autoload || 1e9) || a.name.localeCompare(b.name));
  }

  /** Names in autoload.txt with no file next to it (typos, deleted payloads). */
  function missing() {
    const present = new Set(list().map(item => item.name));
    return autoloadOrder(autoloadLines()).filter(name => !present.has(name));
  }

  function setAutoload(name, on) {
    const lines = autoloadLines();
    saveAutoload(on ? addToAutoload(lines, name) : removeFromAutoload(lines, name));
    log('[library] autoload', on ? 'on' : 'off', name);
  }

  function move(name, step) {
    saveAutoload(moveInAutoload(autoloadLines(), name, step));
  }

  function remove(name) {
    if (!validPayloadName(name)) throw new Error(`Not a payload file: ${name}`);
    const path = `${dir()}/${name}`;
    if (autoloadOrder(autoloadLines()).includes(name)) setAutoload(name, false);
    FileSystem.removeTree(path);
    const all = versions();
    if (all[name]) { delete all[name]; writeAtomic(VERSIONS_PATH, JSON.stringify(all, null, 1)); }
    log('[library] deleted', name);
  }

  return {list, missing, setAutoload, move, remove, versions, recordVersion, autoloadPath, dir};
}
