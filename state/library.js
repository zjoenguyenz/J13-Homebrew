// J13PS Homebrew — the payload library on the console: the files in the
// payload folder, autoload.txt, and which version of each file we put there.
//
// Files: <payloadDir>/*.elf|bin|lua, <payloadDir>/autoload.txt,
// or, with itsPLK's Payload Manager (/data/pldmgr), one folder per payload:
// payloads/local/<folder>/ and payloads/repo/<folder>/ (the file named by its
// meta.json), named "local/<folder>" / "repo/<folder>" in autoload.txt and here.
// /data/j13ps-hb/payload-versions.json ({filename: {version, source, at}}),
// shared with J13PS Agent (the phone app writes it through the agent too).
import {parseAutoload, serializeAutoload, autoloadOrder, addToAutoload, removeFromAutoload, moveInAutoload} from './autoload.js';

export const VERSIONS_PATH = '/data/j13ps-hb/payload-versions.json';
export const PROFILES_DIR = '/data/j13ps-hb/profiles';
export const WATCH_PATH = '/data/j13ps-hb/watch.txt';
export const PINS_PATH = '/data/j13ps-hb/pins.txt';
const PAYLOAD_FILE = /\.(elf|bin|lua)$/i;

export const PLDMGR_DIR = '/data/pldmgr';

export function validPayloadName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._ ()+-]{0,120}$/.test(name) && PAYLOAD_FILE.test(name) && !name.includes('..');
}

/** "local/<folder>" or "repo/<folder>" (Payload Manager). */
export function validRef(name) {
  return typeof name === 'string' && /^(local|repo)\/[A-Za-z0-9_ ()+@-][A-Za-z0-9._ ()+@-]{0,99}$/.test(name) && !name.includes('..');
}

export function isPldmgr(FileSystem, dir) {
  try { return FileSystem.exists(`${dir}/payloads/local`) || FileSystem.exists(`${dir}/payloads/repo`); } catch { return false; }
}

/** The folder in use: the chosen one, except that the default gives way to Payload Manager when it is installed (as in J13PS Agent). */
export function resolvePayloadDir(FileSystem, chosen, defaultDir) {
  const dir = chosen || defaultDir;
  return dir === defaultDir && isPldmgr(FileSystem, PLDMGR_DIR) ? PLDMGR_DIR : dir;
}

function readMeta(FileSystem, folder) {
  try { return FileSystem.exists(`${folder}/meta.json`) ? JSON.parse(FileSystem.readFile(`${folder}/meta.json`)) || {} : {}; } catch { return {}; }
}

/** The payload file in a Payload Manager folder: meta.json's "filename", else the folder's only payload file. */
export function folderPayload(FileSystem, folder) {
  const meta = readMeta(FileSystem, folder);
  if (validPayloadName(meta.filename) && FileSystem.exists(`${folder}/${meta.filename}`)) return {file: meta.filename, meta};
  let items = [];
  try { items = FileSystem.readDir(folder); } catch { return null; }
  const files = items.filter(item => item.isFile && validPayloadName(item.name) && !/\.lua$/i.test(item.name));
  return files.length === 1 ? {file: files[0].name, meta} : null;
}

/**
 * Puts a downloaded payload `from` into the folder as `fileName` (an update keeps
 * the replaced file once as <file>.old). Returns {path, name}: name is what
 * autoload.txt and J13PS Agent call it.
 */
export function placePayload(FileSystem, dir, from, fileName, now = () => Date.now()) {
  const mkdir = path => FileSystem.mkdir(path, {recursive: true});
  let folder = dir, previous = null;
  if (isPldmgr(FileSystem, dir)) {
    const name = `local/${fileName.replace(/\.[^.]+$/, '')}`;
    if (!validRef(name)) throw new Error(`Cannot file ${fileName} for Payload Manager`);
    folder = `${dir}/payloads/${name}`;
    mkdir(folder);
    previous = folderPayload(FileSystem, folder)?.file || null;
  } else mkdir(dir);
  const to = `${folder}/${fileName}`, old = `${to}.old`;
  const replaced = previous && previous !== fileName ? `${folder}/${previous}` : to;
  if (FileSystem.exists(replaced)) {
    if (FileSystem.exists(old)) FileSystem.removeTree(old);
    FileSystem.rename(replaced, old);
  }
  FileSystem.rename(from, to);
  try { FileSystem.chmod(to, 0o777); } catch { /* best effort */ }
  if (folder === dir) return {path: to, name: fileName};
  const meta = {schema: 2, kind: 'local', filename: fileName, installed_at: new Date(now()).toISOString(), origin: 'j13ps'};
  FileSystem.writeFile(`${folder}/meta.json`, `${JSON.stringify(meta, null, 2)}\n`, {sync: true});
  return {path: to, name: folder.slice(dir.length + '/payloads/'.length)};
}

export function createLibrary({FileSystem, payloadDir, log = () => {}, now = () => Date.now()}) {
  const dir = () => payloadDir();
  const pldmgr = () => isPldmgr(FileSystem, dir());
  const validName = name => (pldmgr() ? validRef(name) : validPayloadName(name));
  /** The file a payload name loads, or null. */
  function pathOf(name) {
    if (!validName(name)) return null;
    if (!pldmgr()) return `${dir()}/${name}`;
    const found = folderPayload(FileSystem, `${dir()}/payloads/${name}`);
    return found ? `${dir()}/payloads/${name}/${found.file}` : null;
  }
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

  /** Payload Manager folders as {name, file, size, modified, hasOld, kind, title, metaVersion}. */
  function pldmgrItems() {
    const out = [];
    for (const kind of ['local', 'repo']) {
      let folders = [];
      try { folders = FileSystem.readDir(`${dir()}/payloads/${kind}`); } catch { continue; }
      for (const item of folders) {
        const name = `${kind}/${item.name}`;
        if (!item.isDirectory || !validRef(name)) continue;
        const folder = `${dir()}/payloads/${name}`;
        const found = folderPayload(FileSystem, folder);
        if (!found) continue;
        let files = [];
        try { files = FileSystem.readDir(folder); } catch { /* listed above */ }
        const own = files.find(f => f.name === found.file) || {};
        out.push({name, file: found.file, size: own.size, modified: own.modified, hasOld: files.some(f => f.name === `${found.file}.old`),
          kind, title: typeof found.meta.name === 'string' ? found.meta.name : '', metaVersion: typeof found.meta.version === 'string' ? found.meta.version : ''});
      }
    }
    return out;
  }

  /** [{name, file, size, modified, autoload (1-based or 0), version, pinned, watched, hasOld, kind, title}]: pinned first, then autoload order. */
  function list() {
    let items;
    if (pldmgr()) items = pldmgrItems();
    else {
      let files = [];
      try { files = FileSystem.readDir(dir()); } catch { return []; }
      const names = new Set(files.map(item => item.name));
      items = files.filter(item => item.isFile && PAYLOAD_FILE.test(item.name))
        .map(item => ({name: item.name, file: item.name, size: item.size, modified: item.modified, hasOld: names.has(`${item.name}.old`), kind: '', title: '', metaVersion: ''}));
    }
    const order = autoloadOrder(autoloadLines());
    const known = versions();
    const pins = new Set(nameLines(PINS_PATH));
    const watched = new Set(nameLines(WATCH_PATH).map(line => line.replace(/\s+notify$/, '')));
    return items
      .map(({metaVersion, ...item}) => ({
        ...item,
        autoload: order.indexOf(item.name) + 1,
        version: known[item.name]?.version || metaVersion || '',
        pinned: pins.has(item.name), watched: watched.has(item.name),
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
    const current = pathOf(name);
    if (!current) throw new Error(`Not a payload: ${name}`);
    const old = `${current}.old`, swap = `${current}.swap`;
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
    if (id === 'j13-boot') throw new Error('j13-boot is J13 boot\'s own list; turn J13 boot off in Settings instead');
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
    if (!validName(name)) throw new Error(`Not a payload: ${name}`);
    if (/elfldr|kstuff|j13ps-agent/i.test(name)) throw new Error(`${name} is part of the boot chain and is not deleted from here`);
    const path = pldmgr() ? `${dir()}/payloads/${name}` : `${dir()}/${name}`;
    if (autoloadOrder(autoloadLines()).includes(name)) setAutoload(name, false);
    FileSystem.removeTree(path);
    const all = versions();
    if (all[name]) { delete all[name]; writeAtomic(VERSIONS_PATH, JSON.stringify(all, null, 1)); }
    log('[library] deleted', name);
  }

  return {list, missing, setAutoload, move, remove, versions, recordVersion, autoloadPath, dir, pldmgr, pathOf,
    setPinned, setWatched, rollback, profiles, saveProfile, applyProfile, deleteProfile};
}
