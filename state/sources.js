// J13PS Homebrew — the list of homebrew projects the store follows.
//
// Every entry is a GitHub repository whose authors publish PS5 builds on
// their own Releases page; the store only ever downloads those files.
//
// Fields:
//   id          stable key (letters, digits, dashes)
//   name        shown on the card
//   repo        "owner/repo" on GitHub
//   category    Enabler | Loader | Network | Files | Tools | Apps | Emulators
//   description one or two lines for the card and the detail page
//   asset       optional regex: only release files whose name matches
//   action      optional: auto (by file type) | payload | pkg | image | archive
//   prerelease  optional: offer prereleases too
//   icon        optional image URL (default: the owner's GitHub avatar)
//   fw          optional firmware range the authors state, e.g. "10.00-13.60" or ["11.20", "13.60"]
//
// The owner can add, change or hide entries without a rebuild: put a
// sources.json (an array of entries; {"id": "...", "disabled": true} hides
// one) in /data/j13ps-hb/, or press "Import sources (USB)" in Settings with
// /mnt/usb0/j13ps-sources.json on the stick.

export const BUILTIN_SOURCES = [
  // ---- Enablers and kernel helpers
  {id: 'etahen', name: 'etaHEN', repo: 'etaHEN/etaHEN', category: 'Enabler',
    description: 'All-in-one homebrew enabler: toolbox, FTP, klog, plugin loader.'},
  {id: 'onionhen', name: 'OnionHEN', repo: 'aydencharles/onionHEN', category: 'Enabler',
    description: 'Homebrew enabler and toolbox built on etaHEN, with cheats and overlays.'},
  {id: 'kstuff-lite', name: 'kstuff-lite', repo: 'EchoStretch/kstuff-lite', category: 'Enabler',
    description: 'Lite kstuff: fake signed ELF and package support for homebrew.'},
  {id: 'lapy-jb-daemon', name: 'Lapy JB Daemon', repo: 'itsPLK/PS5-Lapy-JB-Daemon', category: 'Enabler',
    description: 'Jailbreak daemon with an etaHEN-style jailbreak-on-demand API for apps.'},
  {id: 'shadowmountplus', name: 'ShadowMountPlus', repo: 'drakmor/ShadowMountPlus', category: 'Enabler',
    description: 'Background auto-mounter; homebrew apps in /data/homebrew rely on it.'},
  // ---- Loaders and payload management
  {id: 'elfldr', name: 'ELF Loader', repo: 'ps5-payload-dev/elfldr', category: 'Loader',
    description: 'ELF loader that accepts payloads on port 9021.'},
  {id: 'payload-manager', name: 'Payload Manager', repo: 'itsPLK/ps5-payload-manager', category: 'Loader',
    description: 'Web dashboard to manage, import and autoload payloads.'},
  {id: 'webkit-autoloader', name: 'WebKit Autoloader', repo: 'itsPLK/ps5-webkit-autoloader', category: 'Loader',
    description: 'Installs the WebKit autoloader on the home screen.'},
  {id: 'chronicloader', name: 'ChronicLoader', repo: 'ItsDeidara/ChronicLoader-PS5-Payload', category: 'Loader',
    description: 'Keeps autoloader payloads up to date from their GitHub releases.'},
  {id: 'pkg-manager', name: 'PKG Manager', repo: 'itsPLK/ps5-pkg-manager', category: 'Loader',
    description: 'Browse and install packages from USB, disc or SMB shares.'},
  // ---- Network servers
  {id: 'ftpsrv', name: 'FTP Server', repo: 'ps5-payload-dev/ftpsrv', category: 'Network',
    description: 'FTP server on port 2121.'},
  {id: 'ftpsrv-drakmor', name: 'FTP Server (drakmor)', repo: 'drakmor/ftpsrv', category: 'Network',
    description: "drakmor's fork of ftpsrv."},
  {id: 'zftpd', name: 'zftpd', repo: 'seregonwar/zftpd', category: 'Network',
    description: 'Zero-copy FTP and HTTP server.'},
  {id: 'websrv', name: 'Web Server', repo: 'ps5-payload-dev/websrv', category: 'Network',
    description: 'Web server on port 8080 and homebrew launcher back end.'},
  {id: 'shsrv', name: 'Shell Server', repo: 'ps5-payload-dev/shsrv', category: 'Network',
    description: 'Telnet-like shell on port 2323.'},
  {id: 'klogsrv', name: 'Kernel Log Server', repo: 'ps5-payload-dev/klogsrv', category: 'Network',
    description: 'Streams /dev/klog on port 3232.'},
  {id: 'gdbsrv', name: 'GDB Server', repo: 'ps5-payload-dev/gdbsrv', category: 'Network',
    description: 'GDB server for debugging homebrew.'},
  {id: 'smbd', name: 'SMB Server', repo: 'Marice/ps5-smbd', category: 'Network',
    description: 'Shares console folders as a Windows network drive (SMB 3).'},
  {id: 'nanodns', name: 'nanoDNS', repo: 'drakmor/nanoDNS', category: 'Network',
    description: 'Local DNS proxy server.'},
  {id: 'ps5upload', name: 'PS5 Upload', repo: 'phantomptr/ps5upload', category: 'Network',
    description: 'Console side of PS5 Upload: fast transfers from a PC.'},
  {id: 'ps5-upload-suite', name: 'PS5 Upload Suite', repo: 'manos555555/PS5-Upload-Suite', category: 'Network',
    description: 'Upload server for the PS5 Upload Suite desktop and Android apps.'},
  {id: 'ps5-suite', name: 'PS5 Suite', repo: 'manos555555/PS5-Suite', category: 'Network',
    description: 'On-console server for the PS5 Suite PC tool.'},
  {id: 'ps5-exporter', name: 'PS5 Exporter', repo: 'Marice/ps5-exporter', category: 'Network',
    description: 'Prometheus metrics: temperatures, uptime, storage.'},
  {id: 'ps5-homeassistant', name: 'Home Assistant', repo: 'Marice/ps5-homeassistant', category: 'Network',
    description: 'Your PS5 as a Home Assistant device.'},
  {id: 'ps5-signal', name: 'PS5 Signal', repo: 'Marice/ps5-signal', category: 'Network',
    description: 'Beep tunes and LED patterns for homebrew through a small HTTP API.'},
  // ---- Files
  {id: 'bfpilot', name: 'BFpilot', repo: 'ItsBlurf/BFpilot', category: 'Files',
    description: 'Lightweight file manager in the browser.'},
  {id: 'web-file-manager', name: 'Web File Manager', repo: 'owendswang/ps5-web-file-manager', category: 'Files',
    description: 'File manager with a web UI.'},
  {id: 'ps5-file-explorer', name: 'PS5 File Explorer', repo: 'juma-sayeh/ps5-file-explorer', category: 'Files',
    description: 'Browser-based file explorer.'},
  {id: 'airpsx', name: 'AirPSX', repo: 'barisyild/airpsx', category: 'Files',
    description: 'Remote file manager and console management from a browser.'},
  {id: 'ps5save', name: 'PS5Save', repo: 'heni0xyz/PS5Save', category: 'Files',
    description: 'Back up your saves to USB.'},
  // ---- Tools
  {id: 'ps5debug-ng', name: 'ps5debug-NG', repo: 'Pharaoh2k/ps5debug-NG', category: 'Tools',
    description: 'Debugger server inside SceShellCore, wire-compatible with ps5debug.'},
  {id: 'cheatrunner', name: 'CheatRunner', repo: 'notmaj0r/CheatRunner', category: 'Tools',
    description: 'Web-based cheat trainer for your games.'},
  {id: 'date-time-sync', name: 'Date & Time Sync', repo: 'kerrdec97/ps5-date-time-sync', category: 'Tools',
    description: 'Restores the system clock from public NTP servers.'},
  {id: 'welcome-hub', name: 'Welcome Hub Activator', repo: 'ghost1372/WelcomeHubActivator', category: 'Tools', fw: '10.00-13.60',
    description: 'Enables the PS5 Welcome Hub (fake sign-in needed first).'},
  {id: 'wh-bridge', name: 'Welcome Hub Bridge', repo: 'geodox/ps5-wh-widgets', category: 'Tools', asset: 'wh_bridge\\.elf$', fw: ['11.20', '13.60'],
    description: 'Custom widgets on the Welcome Hub and in the Control Center (J13 Hub widgets run on it).'},
  {id: 'liveshell', name: 'LiveShell', repo: 'ZiZc3/LiveShell', category: 'Tools',
    description: 'Animated backgrounds for the home screen.'},
  {id: 'neoenabler', name: 'NeoEnabler', repo: 'gasb07/NeoEnabler', category: 'Tools',
    description: 'Lets PS4 games use their PS5/Pro resolution patches.'},
  {id: 'kabuki', name: 'Kabuki', repo: 'stupiditytries/kabuki-ps5', category: 'Tools',
    description: 'Control-centre overlay that homebrew can add tiles to.'},
  {id: 'ps5console', name: 'PS5 Console', repo: 'junleb/ps5console', category: 'Tools',
    description: 'All-in-one control centre: FTP, fan control, ELF manager in one web UI.'},
  {id: 'ps5-linux-loader', name: 'PS5 Linux Loader', repo: 'ps5-linux/ps5-linux-loader', category: 'Tools', fw: '3.00-6.02',
    description: 'Boots Linux on supported consoles (see its README for firmwares).'},
  // ---- Apps and emulators
  {id: 'nativehbl', name: 'Native Homebrew Launcher', repo: 'Rufidj/Nativehbl', category: 'Apps',
    description: 'Native launcher for homebrew apps, built on websrv.'},
  {id: 'psxs5', name: 'PSXS5', repo: 'SynoPiia/PSXS5', category: 'Emulators',
    description: 'PlayStation 1 emulator app; installs to /data/homebrew.'},
  {id: 'xpsemu', name: 'XPSemu', repo: 'ZiZc3/XPSemu', category: 'Emulators',
    description: 'Original Xbox emulator (xemu) as a native app.'},
  {id: 'ps5x360', name: 'PS5X360', repo: 'BrinooTk/PS5X360', category: 'Emulators',
    description: 'Xbox 360 emulator app.'},
  {id: 'porpoise', name: 'Porpoise', repo: 'elripalda/Porpoise', category: 'Emulators',
    description: 'Retro front end built on the PS5 RetroArch port.'},
];

export const CATEGORIES = ['All', 'Enabler', 'Loader', 'Network', 'Files', 'Tools', 'Apps', 'Emulators'];

function validEntry(entry) {
  return entry && typeof entry.id === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(entry.id);
}

/** Built-in entries, then the owner's file: same id replaces, disabled hides, new ids append. */
export function mergeSources(builtin, extra) {
  const byId = new Map(builtin.map(entry => [entry.id, {...entry}]));
  for (const entry of Array.isArray(extra) ? extra : []) {
    if (!validEntry(entry)) continue;
    if (entry.disabled) { byId.delete(entry.id); continue; }
    const merged = {...(byId.get(entry.id) || {}), ...entry};
    if (!merged.repo || !merged.name) continue;
    byId.set(entry.id, {category: 'Tools', description: '', ...merged});
  }
  return [...byId.values()];
}

export function parseSourcesText(text) {
  const parsed = JSON.parse(text);
  const list = Array.isArray(parsed) ? parsed : parsed?.sources;
  if (!Array.isArray(list)) throw new Error('sources file must hold an array of entries');
  return list;
}

export function iconOf(source) {
  if (source.icon) return source.icon;
  const owner = String(source.repo || '').split('/')[0];
  return owner ? `https://avatars.githubusercontent.com/${owner}?s=128` : null;
}
