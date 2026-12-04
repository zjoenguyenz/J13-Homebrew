// J13PS Homebrew — a store for PS5 homebrew published on GitHub.
//
// Tabs: Store (cards per project), Payloads (what is in the payload folder:
// load now, autoload on/off and order, delete), Downloads (the job queue),
// Settings. J13PS Agent (native/agent) loads payloads and serves the phone app.
// A card opens the project's page: latest release, the file the console
// will take, what happens to it, and one button to get or update it.
//
// Controls: D-pad moves, X selects, O goes back, L1/R1 switch tabs,
// Square refreshes from GitHub, Triangle (Store) changes the category.
import {useEffect, useState} from 'react';
import {
  AppRegistry, View, Text, ScrollView, FocusScope, useFocus,
  Http, Downloads, FileSystem, Packages, Archives, Power, Notifications, DeviceInfo,
} from '@ps5-react/core';
import {useInterfaceSounds} from './sounds.js';
import {createHttpAdapter} from './state/http.js';
import {createLog} from './state/log.js';
import {createStore, DEFAULT_PAYLOAD_DIR} from './state/store.js';
import {createLibrary} from './state/library.js';
import {createAgentClient, AGENT_PORT} from './state/agent.js';
import {installWidgets, widgetList, WIDGETS_DIR} from './state/widgets.js';
import {CATEGORIES, iconOf} from './state/sources.js';
import {fwNumber} from './state/feeds.js';
import {KIND_INFO, formatBytes, ago} from './state/assets.js';
import {Button, PrimaryButton, Badge, Progress, Icon, Section, jobLine, plainText, hint, small, body} from './ui.jsx';

const VERSION = '0.2.0';
const PAYLOAD_DIRS = [DEFAULT_PAYLOAD_DIR, '/data/payloads', '/mnt/usb0/ps5_autoloader'];
const ACTIVE = ['queued', 'downloading', 'extracting', 'installing', 'moving'];

let boot = null;
function bootOnce(notify) {
  if (boot) return boot;
  const log = createLog({FileSystem});
  const http = createHttpAdapter(Http);
  let store = null;
  const library = createLibrary({FileSystem, payloadDir: () => store?.settings().payloadDir || DEFAULT_PAYLOAD_DIR, log: log.log});
  const agent = createAgentClient({http, Packages, FileSystem, log: log.log});
  // The console's firmware ("13.60"): the store hides projects stated not to support it,
  // and J13PS Agent / the phone read it from device.json.
  let firmware = null;
  try { firmware = DeviceInfo.get().firmware || null; } catch { firmware = null; }
  try {
    FileSystem.mkdir('/data/j13ps-hb', {recursive: true});
    FileSystem.writeFile('/data/j13ps-hb/device.json', JSON.stringify({firmware}), {sync: true});
  } catch (error) { log.log('[homebrew] device.json', error.message); }
  store = createStore({
    http, Downloads, FileSystem, Packages, Archives, Power, Notifications, library, agent,
    consoleFirmware: () => fwNumber(firmware),
    log: log.log, onChange: () => notify(),
  });
  log.log(`[homebrew] J13PS Homebrew ${VERSION} up, ${store.entries().length} sources (${store.sourcesNote()})`);
  boot = {log, store, library, agent, firmware};
  return boot;
}

const TABS = [['store', 'Store'], ['payloads', 'Payloads'], ['downloads', 'Downloads'], ['settings', 'Settings']];

function Tab({id, label, active, onFocus, onPress}) {
  return (
    <View focusKey={`tab:${id}`} selected={active} onFocus={onFocus} onPress={onPress}
      className="px-5 py-2 rounded-full border-2 border-transparent selected:bg-panel-focus focused:border-accent">
      <Text className={`font-inter text-base ${active ? 'text-white' : 'text-muted'}`}>{label}</Text>
    </View>
  );
}

// ---------------------------------------------------------------- Store
function Card({entry, onOpen}) {
  const {source, release, status, job} = entry;
  return (
    <View focusKey={`card:${source.id}`} onPress={() => onOpen(source.id)}
      className="w-[284px] h-[132px] p-4 justify-between rounded-2xl border-2 border-edge bg-panel
        focused:border-accent focused:bg-panel-focus focused:scale-105">
      <View className="flex-row gap-3 items-center">
        <Icon uri={iconOf(source)} />
        <View className="flex-1 gap-1">
          <Text className="font-inter text-lg text-white truncate">{source.name}</Text>
          <Text className={`font-inter text-xs truncate ${entry.compat === 'no' ? 'text-bad' : 'text-muted'}`}>
            {`${source.category}${entry.compat === 'yes' ? ' · works on this FW' : entry.compat === 'no' ? ' · not for this FW' : ''}`}
          </Text>
        </View>
      </View>
      <View className="flex-row items-center justify-between">
        <Text className="font-inter text-xs text-muted truncate">{release ? release.tag : '—'}</Text>
        <Badge status={status} job={job} />
      </View>
    </View>
  );
}

function StorePage({store, category, onOpen, onMessage = () => {}}) {
  const list = store.entries({forConsole: true}).filter(entry => category === 'All' || entry.source.category === category);
  const hidden = store.entries().length - store.entries({forConsole: true}).length;
  const updates = list.filter(entry => entry.status === 'update').length;
  return (
    <View className="flex-1 gap-4">
      {updates ? (
        <View className="flex-row gap-3 items-center">
          <PrimaryButton label={`Update all (${updates})`} onPress={() => onMessage(`${store.updateAll()} update(s) added to Downloads`)} />
        </View>
      ) : null}
      <Text style={small}>
        {`${category} · ${list.length} projects${updates ? ` · ${updates} update${updates > 1 ? 's' : ''}` : ''}${hidden ? ` · ${hidden} hidden (not for this firmware)` : ''}    Triangle: next category`}
      </Text>
      <ScrollView className="flex-1" revealInsets={{top: 12, bottom: 12, left: 12, right: 12}}>
        <View className="flex-row flex-wrap gap-4 p-2 pb-8">
          {list.map(entry => <Card key={entry.source.id} entry={entry} onOpen={onOpen} />)}
        </View>
      </ScrollView>
    </View>
  );
}

// ---------------------------------------------------------------- Detail
function destinationOf(kind, store) {
  if (kind === 'pkg') return 'installed on the console';
  if (kind === 'payload') return `saved to ${store.settings().payloadDir}`;
  if (kind === 'image') return `copied to ${store.paths.homebrew}`;
  if (kind === 'archive') return 'extracted, then installed or set up';
  return 'kept in the download folder';
}

function DetailPage({store, id, onClose, onMessage}) {
  const entry = store.entry(id);
  const [showFiles, setShowFiles] = useState(false);
  if (!entry) return null;
  const {source, release, asset, status, installed, job, error} = entry;
  const busy = job && ACTIVE.includes(job.state);
  const kind = asset ? (source.action && source.action !== 'auto' ? source.action : asset.kind) : null;
  const start = (name = null, loadAfter = false) => {
    try { store.enqueue(id, name, {loadAfter}); onMessage(`${source.name} added to Downloads`); }
    catch (err) { onMessage(err.message); }
  };
  const actionLabel = status === 'update' ? `Update to ${release.tag}` : status === 'installed' ? 'Reinstall' : asset ? KIND_INFO[kind]?.action || 'Get' : 'Get';
  const files = showFiles ? store.filesOf(id) : [];

  return (
    <FocusScope trap autoFocus onBack={() => { if (showFiles) { setShowFiles(false); return true; } onClose(); return true; }}>
      <View className="w-screen h-screen bg-ink px-12 py-10 gap-6">
        <View className="flex-row gap-6 items-center">
          <Icon uri={iconOf(source)} large />
          <View className="flex-1 gap-2">
            <Text className="font-inter text-3xl text-white">{source.name}</Text>
            <Text style={small}>{`${source.repo ? `github.com/${source.repo}` : source.fromFeed || 'catalogue'} · ${source.category}${source.feedItem ? ' · via catalogue' : ''}`}</Text>
            <View className="flex-row gap-3 items-center">
              <Badge status={status} job={job} />
              <Text style={small}>
                {release ? `${release.tag}${release.publishedAt ? ` · ${release.publishedAt.slice(0, 10)}` : ''}${release.prerelease ? ' · prerelease' : ''}` : 'No release information yet'}
              </Text>
              {installed ? <Text style={small}>{`· you have ${installed.tag}`}</Text> : null}
            </View>
          </View>
        </View>

        <Text style={body}>{source.description}</Text>
        {entry.range ? (
          <Text className={`font-inter text-sm ${entry.compat === 'no' ? 'text-bad' : 'text-ok'}`}>
            {`Firmware ${entry.range.min ? `${Math.floor(entry.range.min / 100)}.${String(entry.range.min % 100).padStart(2, '0')}` : '?'} – ${entry.range.max ? `${Math.floor(entry.range.max / 100)}.${String(entry.range.max % 100).padStart(2, '0')}` : 'newer'}${entry.compat === 'no' ? ' · not stated to work on this console' : ''}`}
          </Text>
        ) : (
          <Text style={small}>Firmware support not stated by the authors (untested on this console)</Text>
        )}

        <Section title="FILE">
          {asset ? (
            <Text style={body}>{`${asset.name} · ${formatBytes(asset.size)} · ${KIND_INFO[kind]?.label || 'File'} → ${destinationOf(kind, store)}`}</Text>
          ) : (
            <Text style={body}>{error || 'This release has no file for the PS5. Look at "Other files".'}</Text>
          )}
          {job ? (
            <View className="gap-2">
              <Text className={`font-inter text-sm ${job.state === 'failed' ? 'text-bad' : job.state === 'done' ? 'text-ok' : 'text-accent'}`}>{jobLine(job)}</Text>
              {busy ? <Progress value={job.written} total={job.total} /> : null}
            </View>
          ) : null}
        </Section>

        <View className="flex-row gap-4">
          {busy ? (
            <PrimaryButton label="Cancel" autoFocus focusKey="detail:main" onPress={() => store.cancel(job.id)} />
          ) : asset ? (
            <PrimaryButton label={actionLabel} autoFocus focusKey="detail:main" onPress={() => start()} />
          ) : (
            <PrimaryButton label="Check GitHub again" autoFocus focusKey="detail:main" onPress={() => store.refresh({force: true})} />
          )}
          {!busy && asset && kind === 'payload' && !/\.lua$/i.test(asset.name) ? <Button label="Get & Load now" onPress={() => start(null, true)} /> : null}
          {release ? <Button label={showFiles ? 'Hide files' : 'Other files'} onPress={() => setShowFiles(!showFiles)} /> : null}
          <Button label="Back" onPress={onClose} />
        </View>

        {showFiles ? (
          <ScrollView className="flex-1">
            <View className="gap-2 pb-4">
              {files.length === 0 ? <Text style={small}>No file in this release looks usable on a PS5.</Text> : null}
              {files.map(file => (
                <View key={file.name} onPress={() => start(file.name)}
                  className="px-5 py-3 rounded-xl border-2 border-edge bg-panel flex-row justify-between focused:border-accent focused:bg-panel-focus">
                  <Text className="font-inter text-base text-white flex-1 truncate">{file.name}</Text>
                  <Text style={small}>{`${formatBytes(file.size)} · ${KIND_INFO[file.kind]?.label || 'File'}`}</Text>
                </View>
              ))}
            </View>
          </ScrollView>
        ) : (
          <View className="flex-1 overflow-hidden gap-2">
            <Text style={hint}>RELEASE NOTES</Text>
            <Text className="font-inter text-sm text-slate-300 line-clamp-[10]">{plainText(release?.notes) || 'No notes.'}</Text>
          </View>
        )}
        <Text style={hint}>X: select    O: back</Text>
      </View>
    </FocusScope>
  );
}

// ---------------------------------------------------------------- Payloads
function PayloadRow({item, total, onLoad, onToggle, onMove, onDelete, onPin, onWatch, onRollback}) {
  return (
    <View className="px-5 py-3 gap-2 rounded-2xl border-2 border-edge bg-panel">
      <View className="flex-row items-center justify-between">
        <View className="flex-row items-center gap-3 flex-1">
          <Text className={`font-inter text-sm w-[72px] ${item.autoload ? 'text-ok' : 'text-muted'}`}>{item.autoload ? `Auto #${item.autoload}` : 'Manual'}</Text>
          <Text className="font-inter text-lg text-white flex-1 truncate">{`${item.pinned ? '* ' : ''}${item.name}`}</Text>
          {item.watched ? <Text className="font-inter text-xs text-accent">keep running</Text> : null}
        </View>
        <Text style={small}>{`${item.version ? `${item.version} · ` : ''}${formatBytes(item.size)}`}</Text>
      </View>
      <View className="flex-row gap-3">
        <Button label="Load now" onPress={() => onLoad(item.name)} />
        <Button label={item.autoload ? 'Autoload: on' : 'Autoload: off'} onPress={() => onToggle(item.name, !item.autoload)} />
        {item.autoload > 1 ? <Button label="Earlier" onPress={() => onMove(item.name, -1)} /> : null}
        {item.autoload && item.autoload < total ? <Button label="Later" onPress={() => onMove(item.name, 1)} /> : null}
        <Button label="Delete" onPress={() => onDelete(item.name)} />
      </View>
      <View className="flex-row gap-3">
        <Button label={item.pinned ? 'Unpin' : 'Pin to top'} onPress={() => onPin(item.name, !item.pinned)} />
        <Button label={item.watched ? 'Keep running: on' : 'Keep running: off'} onPress={() => onWatch(item.name, !item.watched)} />
        {item.hasOld ? <Button label="Roll back to previous" onPress={() => onRollback(item.name)} /> : null}
      </View>
    </View>
  );
}

const PROFILE_SLOTS = [['game', 'Game'], ['work', 'Work'], ['profile3', 'Profile 3']];

function ProfilesBar({library, agent, onMessage, onChange}) {
  const profiles = library.profiles();
  const runProfile = (id, name) => {
    onMessage(`Starting ${name}...`);
    agent.boot(id).then(result => {
      const bad = (result.results || []).filter(r => !r.ok).map(r => r.name);
      onMessage(`${name}: ${result.loaded} loaded${bad.length ? `, failed: ${bad.join(', ')}` : ''}`);
      onChange();
    }).catch(err => onMessage(err.message));
  };
  const act = (fn, done) => { try { fn(); onChange(); onMessage(done); } catch (err) { onMessage(err.message); } };
  return (
    <Section title="BOOT PROFILES">
      <View className="flex-row gap-3 flex-wrap">
        <PrimaryButton label="Load autoload list now" onPress={() => runProfile('autoload', 'Autoload list')} />
        {profiles.map(profile => (
          <Button key={profile.id} label={`Load ${profile.name} (${profile.payloads.length})`} onPress={() => runProfile(profile.id, profile.name)} />
        ))}
      </View>
      {profiles.length ? (
        <View className="flex-row gap-3 flex-wrap">
          {profiles.map(profile => (
            <Button key={profile.id} label={`Boot with ${profile.name}`}
              onPress={() => act(() => library.applyProfile(profile.id), `${profile.name} is now the autoload list (the old one is in autoload.txt.bak)`)} />
          ))}
        </View>
      ) : null}
      <View className="flex-row gap-3 flex-wrap">
        {PROFILE_SLOTS.map(([id, name]) => (
          <Button key={id} label={`Save autoload as ${name}`} onPress={() => act(() => library.saveProfile(id, name), `Saved the autoload list as ${name}`)} />
        ))}
      </View>
    </Section>
  );
}

function PayloadsPage({store, library, agent, onMessage}) {
  const [, bump] = useState(0);
  const [confirm, setConfirm] = useState(null);
  const items = library.list();
  const missing = library.missing();
  const total = items.filter(item => item.autoload).length;
  const act = (fn, done) => { try { fn(); bump(v => v + 1); if (done) onMessage(done); } catch (err) { onMessage(err.message); } };
  const load = name => {
    if (/\.lua$/i.test(name)) { onMessage('Lua payloads load through the Lua loader, not the ELF loader.'); return; }
    onMessage(`Loading ${name}...`);
    agent.load(name).then(() => onMessage(`${name} sent to the ELF loader`)).catch(err => onMessage(err.message));
  };

  if (confirm) {
    return (
      <FocusScope trap autoFocus onBack={() => { setConfirm(null); return true; }}>
        <View className="flex-1 items-center justify-center">
          <View className="w-[560px] p-8 gap-6 rounded-2xl border-2 border-bad bg-panel">
            <Text className="font-inter text-xl text-white">{`Delete ${confirm}?`}</Text>
            <Text style={small}>The file is removed from the payload folder and from autoload.txt. This cannot be undone.</Text>
            <View className="flex-row gap-4">
              <Button label="Cancel" autoFocus onPress={() => setConfirm(null)} />
              <Button label="Delete" onPress={() => act(() => { library.remove(confirm); setConfirm(null); }, `${confirm} deleted`)} />
            </View>
          </View>
        </View>
      </FocusScope>
    );
  }

  return (
    <View className="flex-1 gap-3">
      <Text style={small}>
        {`${library.dir()} · ${items.length} payloads · ${total} in autoload${missing.length ? ` · autoload.txt names ${missing.length} missing file(s): ${missing.join(', ')}` : ''}`}
      </Text>
      {items.length === 0 ? (
        <View focusable className="p-6 rounded-2xl border-2 border-edge bg-panel focused:border-accent">
          <Text style={body}>No payloads yet. Get some in the Store, or send them from the J13PS phone app.</Text>
        </View>
      ) : null}
      <ScrollView className="flex-1">
        <View className="gap-3 pb-6">
          <ProfilesBar library={library} agent={agent} onMessage={onMessage} onChange={() => bump(v => v + 1)} />
          {items.map(item => (
            <PayloadRow key={item.name} item={item} total={total} onLoad={load}
              onPin={(name, on) => act(() => library.setPinned(name, on), on ? `${name} pinned` : `${name} unpinned`)}
              onWatch={(name, on) => act(() => library.setWatched(name, on), on ? `J13PS Agent will reload ${name} if it stops` : `${name}: not watched`)}
              onRollback={name => act(() => library.rollback(name), `${name} is back to the previous version`)}
              onToggle={(name, on) => act(() => library.setAutoload(name, on), on ? `${name} loads at boot` : `${name} removed from autoload`)}
              onMove={(name, step) => act(() => library.move(name, step))}
              onDelete={name => setConfirm(name)} />
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

// ---------------------------------------------------------------- Downloads
function JobRow({store, job}) {
  const busy = ACTIVE.includes(job.state);
  return (
    <View className="p-4 gap-3 rounded-2xl border-2 border-edge bg-panel">
      <View className="flex-row justify-between items-center">
        <Text className="font-inter text-lg text-white">{`${job.name} ${job.tag}`}</Text>
        <Text style={small}>{job.asset.name}</Text>
      </View>
      <Text className={`font-inter text-sm ${job.state === 'failed' ? 'text-bad' : job.state === 'done' ? 'text-ok' : job.state === 'cancelled' ? 'text-muted' : 'text-accent'}`}>{jobLine(job)}</Text>
      {busy ? <Progress value={job.written} total={job.total} /> : null}
      <View className="flex-row gap-3">
        {busy ? <Button label="Cancel" onPress={() => store.cancel(job.id)} /> : null}
        {job.state === 'failed' || job.state === 'cancelled' ? <Button label="Retry" onPress={() => store.retry(job.id)} /> : null}
      </View>
    </View>
  );
}

function DownloadsPage({store}) {
  const jobs = store.jobs().slice().reverse();
  const finished = jobs.some(job => !ACTIVE.includes(job.state));
  return (
    <View className="flex-1 gap-4">
      {jobs.length === 0 ? (
        <View focusable className="p-6 rounded-2xl border-2 border-edge bg-panel focused:border-accent">
          <Text style={body}>Nothing here yet. Pick a project in the Store.</Text>
        </View>
      ) : null}
      <ScrollView className="flex-1">
        <View className="gap-4 pb-6">
          {jobs.map(job => <JobRow key={job.id} store={store} job={job} />)}
        </View>
      </ScrollView>
      {finished ? <View className="flex-row"><Button label="Clear finished" onPress={() => store.clearFinished()} /></View> : null}
    </View>
  );
}

// ---------------------------------------------------------------- Settings
function SettingsPage({store, log, agent, onMessage}) {
  const settings = store.settings();
  const [agentInfo, setAgentInfo] = useState(agent.lastInfo());
  const feeds = store.feedStatus();
  const run = fn => { try { onMessage(fn()); } catch (err) { onMessage(err.message); } };
  return (
    <ScrollView className="flex-1">
      <View className="gap-4 pb-8">
        <Section title="SOURCES">
          <Text style={body}>{`${store.entries().length} projects · ${store.sourcesNote()} · checked ${ago(store.lastRefresh())}`}</Text>
          <Text style={small}>{`Add or hide projects with ${store.paths.sources}, or put j13ps-sources.json on a USB drive and import it.`}</Text>
          <View className="flex-row gap-3">
            <Button label="Check GitHub now" onPress={() => { store.refresh({force: true}).then(onMessage); onMessage('Checking GitHub...'); }} />
            <Button label="Reload sources.json" onPress={() => run(() => store.reloadSources())} />
            <Button label="Import sources (USB)" onPress={() => run(() => store.importSourcesFromUsb())} />
          </View>
        </Section>
        <Section title="PAYLOAD CATALOGUES">
          {feeds.map(feed => (
            <Text key={feed.id} style={body}>{`${feed.name}: ${feed.error ? `error (${feed.error})` : `${feed.count} payloads`} · ${ago(feed.fetchedAt)}`}</Text>
          ))}
          <View className="flex-row gap-3">
            <Button label={store.showIncompatible() ? 'Other firmwares: shown' : 'Other firmwares: hidden'}
              onPress={() => run(() => { store.setShowIncompatible(!store.showIncompatible()); return store.showIncompatible() ? 'Showing every project' : 'Hiding projects not for this firmware'; })} />
            <Button label={store.feedsOn() ? 'Catalogues: on' : 'Catalogues: off'} onPress={() => run(() => { store.setFeedsOn(!store.feedsOn()); return store.feedsOn() ? 'Catalogues on' : 'Catalogues off'; })} />
          </View>
        </Section>
        <Section title="PHONE APP (J13PS AGENT)">
          <Text style={body}>{agentInfo ? `Agent ${agentInfo.version || ''} running on port ${AGENT_PORT} · ${agentInfo.address || ''}` : 'Agent not running'}</Text>
          <Text style={small}>{agent.pin() ? `Pairing PIN: ${agent.pin()}  (enter it in the J13PS iPhone app)` : 'Start the agent to get a pairing PIN.'}</Text>
          <View className="flex-row gap-3">
            <Button label={agentInfo ? 'Check agent' : 'Start agent'} onPress={() => {
              onMessage('Starting J13PS Agent...');
              agent.ensure().then(info => { setAgentInfo(info); onMessage('J13PS Agent is running'); }).catch(err => onMessage(err.message));
            }} />
            <Button label="Restart agent (new PIN)" onPress={() => {
              onMessage('Restarting J13PS Agent...');
              agent.restart().then(info => { setAgentInfo(info); onMessage('J13PS Agent restarted with a new PIN'); }).catch(err => onMessage(err.message));
            }} />
          </View>
        </Section>
        <Section title="J13 HUB WIDGETS (WELCOME HUB)">
          <Text style={body}>{`${widgetList().length} widgets: ${widgetList().map(w => w.title).join(', ')}`}</Text>
          <Text style={small}>{`Installs into ${WIDGETS_DIR}. They show on the Welcome Hub while Welcome Hub Bridge runs (Store > Welcome Hub Bridge), next to Welcome Hub Activator. Then Edit Widgets (R3) to place them.`}</Text>
          <View className="flex-row gap-3">
            <Button label="Install / update J13 widgets" onPress={() => run(() => {
              const result = installWidgets(FileSystem, log.log);
              return result.installed || result.updated ? `${result.installed} installed, ${result.updated} updated. Reload the Welcome Hub to see them.` : 'J13 widgets are up to date';
            })} />
          </View>
        </Section>
        <Section title="PAYLOAD FOLDER">
          <Text style={body}>{`Payloads are saved to ${settings.payloadDir}`}</Text>
          <Text style={small}>Point this at the folder your autoloader or Payload Manager reads.</Text>
          <View className="flex-row gap-3">
            {PAYLOAD_DIRS.map(dir => (
              <Button key={dir} label={dir === settings.payloadDir ? `• ${dir}` : dir}
                onPress={() => run(() => { store.setPayloadDir(dir); return `Payload folder: ${dir}`; })} />
            ))}
          </View>
        </Section>
        <Section title="LOG">
          <View className="flex-row gap-3">
            <Button label="Export log" onPress={() => run(() => `Log saved to ${log.exportLog()}`)} />
          </View>
          {log.recent(8).map((line, index) => <Text key={index} className="font-inter text-xs text-muted">{line}</Text>)}
        </Section>
        <Text style={hint}>{`J13PS Homebrew ${VERSION} · files come from each project's own GitHub releases`}</Text>
      </View>
    </ScrollView>
  );
}

// ---------------------------------------------------------------- App
function App() {
  useInterfaceSounds();
  const [, setVersion] = useState(0);
  const {log, store, library, agent} = bootOnce(() => setVersion(v => v + 1));
  const [tab, setTab] = useState('store');
  const [category, setCategory] = useState('All');
  const [open, setOpen] = useState(null);
  const [message, setMessage] = useState('');
  const {focusedKey, focus} = useFocus();
  const inTabs = focusedKey?.startsWith('tab:') ?? true;

  useEffect(() => { store.refreshIfStale().catch(error => setMessage(error.message)); }, []);

  const switchTab = step => {
    const index = TABS.findIndex(([id]) => id === tab);
    const next = TABS[(index + step + TABS.length) % TABS.length][0];
    setTab(next);
    focus(`tab:${next}`);
    return true;
  };
  const onAction = action => {
    if (action === 'l1') return switchTab(-1);
    if (action === 'r1') return switchTab(1);
    if (action === 'square') { setMessage('Checking GitHub...'); store.refresh({force: true}).then(setMessage); return true; }
    if (action === 'triangle' && tab === 'store') {
      setCategory(CATEGORIES[(CATEGORIES.indexOf(category) + 1) % CATEGORIES.length]);
      return true;
    }
    return false;
  };

  if (open) {
    return <DetailPage store={store} id={open} onMessage={setMessage}
      onClose={() => { const id = open; setOpen(null); setTimeout(() => focus(`card:${id}`), 0); }} />;
  }

  const status = store.refreshing() ? store.refreshNote() : message || store.refreshNote() || `Checked ${ago(store.lastRefresh())}`;
  const working = store.jobs().filter(job => ACTIVE.includes(job.state)).length;

  return (
    <FocusScope onAction={onAction}>
      <View className="w-screen h-screen bg-ink px-12 py-8 gap-5">
        <View className="flex-row items-center justify-between">
          <View className="gap-1">
            <Text className="font-inter text-xs text-accent tracking-widest">J13PS</Text>
            <Text className="font-inter text-2xl text-white">Homebrew</Text>
          </View>
          <FocusScope focusKey="tabs" autoFocus wrap>
            <View className="flex-row gap-2 p-1 rounded-full bg-panel border-2 border-edge">
              {TABS.map(([id, label]) => (
                <Tab key={id} id={id} label={id === 'downloads' && working ? `${label} (${working})` : label} active={tab === id}
                  onFocus={() => setTab(id)} onPress={() => focus('content')} />
              ))}
            </View>
          </FocusScope>
          <Text className="font-inter text-sm text-muted w-[300px] text-right truncate">{status}</Text>
        </View>

        <FocusScope focusKey="content" onBack={() => focus('tabs')}>
          <View className="flex-1">
            {tab === 'store' ? <StorePage store={store} category={category} onOpen={setOpen} onMessage={setMessage} /> : null}
            {tab === 'payloads' ? <PayloadsPage store={store} library={library} agent={agent} onMessage={setMessage} /> : null}
            {tab === 'downloads' ? <DownloadsPage store={store} /> : null}
            {tab === 'settings' ? <SettingsPage store={store} log={log} agent={agent} onMessage={setMessage} /> : null}
          </View>
        </FocusScope>

        <View className="border-t border-edge pt-3">
          <Text style={hint}>
            {inTabs ? 'L1/R1 or D-pad: switch tab    X / Down: enter    Square: check GitHub'
              : 'D-pad: move    X: select    O: back to tabs    L1/R1: tabs    Square: check GitHub'}
          </Text>
        </View>
      </View>
    </FocusScope>
  );
}

AppRegistry.registerComponent('j13ps-homebrew', () => App);

// Exported for the desktop smoke test (test/smoke.jsx); the console uses App.
export {App, StorePage, DetailPage, PayloadsPage, DownloadsPage, SettingsPage, bootOnce};
