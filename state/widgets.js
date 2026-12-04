// J13PS Homebrew — installs the J13 Hub widgets (widgets/, bundled by
// tools/embed-widgets.mjs) into /data/wh-widgets/<id>/, where Welcome Hub Bridge
// (geodox/ps5-wh-widgets) loads them. A widget's saved settings (.settings.json) are kept.
import {J13_WIDGETS} from './widgets-bundle.js';

export const WIDGETS_DIR = '/data/wh-widgets';

export function widgetList() {
  return Object.keys(J13_WIDGETS).map(id => {
    let title = id;
    try { title = JSON.parse(J13_WIDGETS[id].config).title || id; } catch { /* keep id */ }
    return {id, title};
  });
}

/** Returns {installed, updated} counts. */
export function installWidgets(FileSystem, log = () => {}) {
  let installed = 0, updated = 0;
  for (const [id, files] of Object.entries(J13_WIDGETS)) {
    const folder = `${WIDGETS_DIR}/${id}`;
    const existed = FileSystem.exists(`${folder}/widget.js`);
    if (existed) {
      try { if (FileSystem.readFile(`${folder}/widget.js`) === files.widget && FileSystem.readFile(`${folder}/config.json`) === files.config) continue; } catch { /* rewrite */ }
    }
    FileSystem.mkdir(folder, {recursive: true});
    FileSystem.writeFile(`${folder}/config.json`, files.config, {sync: true});
    FileSystem.writeFile(`${folder}/widget.js`, files.widget, {sync: true});
    try { FileSystem.chmod(folder, 0o777); FileSystem.chmod(`${folder}/config.json`, 0o666); FileSystem.chmod(`${folder}/widget.js`, 0o666); } catch { /* best effort */ }
    if (existed) updated++; else installed++;
  }
  log('[widgets] installed', installed, 'updated', updated);
  return {installed, updated};
}
