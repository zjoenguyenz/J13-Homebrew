// J13PS Homebrew — the payload library on the console: the files in the
// payload folder, autoload.txt, and which version of each file we put there.
//
// Files: <payloadDir>/*.elf|bin|lua, <payloadDir>/autoload.txt,
// /data/j13ps-hb/payload-versions.json ({filename: {version, source, at}}),
// shared with J13PS Agent (the phone app writes it through the agent too).
import {parseAutoload, serializeAutoload, autoloadOrder, addToAutoload, removeFromAutoload, moveInAutoload} from './autoload.js';

export const VERSIONS_PATH = '/data/j13ps-hb/payload-versions.json';
export const PROFILES_DIR = '/data/j13ps-hb/profiles';
export const WATCH_PATH = '/data/j13ps-hb/watch.txt';
export const PINS_PATH = '/data/j13ps-hb/pins.txt';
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

  function nameLines(path) {
    return readText(path).split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  }

  /** [{name, size, modified, autoload (1-based or 0), version, pinned, watched, hasOld}]: pinned first, then autoload order. */
  function list() {
    let files = [];
    try { files = FileSystem.readDir(dir()); } catch { return []; }
    const names = new Set(files.map(item => item.name));
    const order = autoloadOrder(autoloadLines());
    const known = versions();
    const pins = new Set(nameLines(PINS_PATH));
    const watched = new Set(nameLines(WATCH_PATH).map(line => line.replace(/\s+notify$/, '')));
    return files
      .filter(item => item.isFile && PAYLOAD_FILE.test(item.name))
      .map(item => ({
        name: item.name, size: item.size, modified: item.modified,
        autoload: order.indexOf(item.name) + 1,
        version: known[item.name]?.version || '',
        pinned: pins.has(item.name), watched: watched.has(item.name), hasOld: names.has(`${item.name}.old`),
      }))
      .sort((a, b) => (b.pinned - a.pinned) || (a.autoload || 1e9) - (b.autoload || 1e9) || a.name.localeCompare(b.name));
  }

  function toggleLine(path, name, on) {
    const lines = readText(path).split('\n').map(line => line.trim()).filter(Boolean);
    const without = lines.filter(line => line.replace(/\s+notify$/, '') !== name);
    writeAtomic(path, [...without, ...(on ? [name] : [])].join('\n') + '\n');
  }

  function setPinned(name, on) { toggleLine(PINS_PATH, name, on); }

  /** Keep running: J13PS Agent loads the payload again if it stops on its own. */
  function setWatched(name, on) { toggleLine(WATCH_PATH, name, on); log('[library] keep running', on ? 'on' : 'off', name); }

  /** Swaps <name> and <name>.old (the copy the last update kept). */
  function rollback(name) {
    if (!validPayloadName(name)) throw new Error(`Not a payload file: ${name}`);
    const current = `${dir()}/${name}`, old = `${current}.old`, swap = `${current}.swap`;
    if (!FileSystem.exists(old)) throw new Error(`No previous version of ${name}`);
    if (FileSystem.exists(current)) FileSystem.rename(current, swap);
    FileSystem.rename(old, current);
    if (FileSystem.exists(swap)) FileSystem.rename(swap, old);
    try { FileSystem.chmod(current, 0o777); } catch { /* best effort */ }
    const all = versions();
    if (all[name]) { all[name] = {...all[name], version: `${all[name].version} (rolled back)`}; writeAtomic(VERSIONS_PATH, JSON.stringify(all, null, 1)); }
    log('[library] rolled back', name);
  }

  // ---- boot profiles: /data/j13ps-hb/profiles/<id>.txt in autoload.txt format, "# Name" first.
  function profiles() {
    let files = [];
    try { files = FileSystem.readDir(PROFILES_DIR); } catch { return []; }
    return files.filter(item => item.isFile && /^[A-Za-z0-9_-]{1,32}\.txt$/.test(item.name)).map(item => {
      const text = readText(`${PROFILES_DIR}/${item.name}`);
      const title = /^\s*#\s*(.+)$/m.exec(text);
      return {id: item.name.slice(0, -4), name: title ? title[1].trim() : item.name.slice(0, -4),
        payloads: autoloadOrder(parseAutoload(text))};
    }).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Saves the current autoload.txt as a profile. */
  function saveProfile(id, name) {
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(id) || id === 'autoload') throw new Error('Invalid profile id');
    const body = readText(autoloadPath()).split('\n').filter(line => !/^\s*#/.test(line)).join('\n').replace(/^\n+/, '');
    writeAtomic(`${PROFILES_DIR}/${id}.txt`, `# ${name}\n${body}`);
    log('[library] profile saved', id);
  }

  /** The profile becomes the boot set (autoload.txt; the previous one is kept as autoload.txt.bak). */
  function applyProfile(id) {
    const text = readText(`${PROFILES_DIR}/${id}.txt`, null);
    if (text === null) throw new Error('No such profile');
    const previous = readText(autoloadPath(), null);
    if (previous !== null) writeAtomic(`${autoloadPath()}.bak`, previous);
    writeAtomic(autoloadPath(), text);
    log('[library] profile applied', id);
  }

  function deleteProfile(id) {
    FileSystem.removeTree(`${PROFILES_DIR}/${id}.txt`);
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

  return {list, missing, setAutoload, move, remove, versions, recordVersion, autoloadPath, dir,
    setPinned, setWatched, rollback, profiles, saveProfile, applyProfile, deleteProfile};
}
