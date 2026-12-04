# J13PS Homebrew

Homebrew store and payload manager for a jailbroken PS5, in three parts:

| Part | Where | What it does |
| --- | --- | --- |
| **J13PS app** (PPSA99421, ps5-react) | PS5 home screen | Store for payloads and homebrew apps, Payloads tab (load now, autoload on/off and order, delete), Downloads queue, Settings |
| **J13PS Agent** (`native/agent/j13ps-agent.c`) | PS5, background payload, port 8891 | Loads payloads into the ELF loader (port 9021); HTTP API for the app and the phone |
| **J13PS for iPhone** (`ios/`, SwiftUI, Swift 6) | iPhone, iOS 17+ | Same catalogue; install payloads on the PS5, load now, autoload, delete |

## Catalogue

- 44 built-in projects (`state/sources.js`): enablers, loaders, network servers,
  file managers, tools, apps and emulators, each from its authors' own GitHub releases.
- Community payload catalogues (`state/feeds.js`): itsPLK/ps5-payloads-mirror and
  ps5-payloads-atlas, in ps5-payload-manager's repository format. One request each;
  a catalogue entry for a built-in project gives it its version and file without a
  GitHub API call. Entries that are not built in are added to the store.
- The owner can add, change or hide projects with `/data/j13ps-hb/sources.json`
  (or `j13ps-sources.json` on a USB drive, Settings > Import).

| File type | The PS5 app | The iPhone app |
| --- | --- | --- |
| `.elf` / `.bin` payload | saves to the payload folder (default `/data/ps5_autoloader`), optional "Get & Load now" | downloads, sends to the agent, optional load |
| `.lua` payload | saves it (loaded by the Lua loader, not port 9021) | same |
| `.pkg` / `.fpkg` | installs through the console's install service | — (PS5 app) |
| `.ffpkg` / `.exfat` | copies to `/data/homebrew` | — |
| `.zip` / `.7z` / `.rar` | extracts: installs a package inside, moves an app folder to `/data/homebrew`, or saves payloads | — |

Updates keep the previous file once as `<name>.old`. Versions of payloads put on the
console by either app are kept in `/data/j13ps-hb/payload-versions.json`.

## Boot and keeping payloads current

- **Boot profiles**: `/data/j13ps-hb/profiles/<id>.txt` in autoload.txt format, `# Name` first.
  Load one now (in order, with its waits; each failure is named), or make it the boot set
  (autoload.txt becomes the profile; the previous list stays as `autoload.txt.bak`).
- **Keep running**: payloads listed in `/data/j13ps-hb/watch.txt` are loaded again by the
  agent when they stop on their own (checked every 15 s, at most 3 reloads an hour, never
  after a Stop by the user). Events go to `watch-events.txt`.
- **Stop**: only processes that match a file in the payload folder; elfldr, the agent and
  every system process are refused.
- **Updates**: "Update all" (PS5 Store, iPhone Store); the iPhone checks overnight in the
  background and notifies with the release notes. Each update keeps the replaced file as
  `<name>.old`; "Roll back" swaps them.
- **Pins**: `/data/j13ps-hb/pins.txt`, shown first on the PS5, the iPhone and the widget.
- **Firmware filter**: projects whose catalogue entry or built-in source states a firmware
  range that excludes the console are hidden (Settings: show other firmwares); untested
  ones stay, marked.

## J13 Hub widgets (Welcome Hub)

`widgets/` holds seven widgets for geodox/ps5-wh-widgets (Welcome Hub Bridge, MIT), which
needs Welcome Hub Activator first. The J13PS app installs them into `/data/wh-widgets/`
(Settings > J13 Hub widgets). They talk to J13PS Agent on 127.0.0.1:8891.

| Widget | Size | |
| --- | --- | --- |
| J13 Payloads | large | load / stop (with confirmation), Square: autoload on/off |
| J13 Quick Start | default | run the autoload list or a profile now |
| J13 Homebrew Shelf | large | apps in /data/homebrew and USB, X starts one |
| J13 Updates | mini pill | appears only when updates are waiting |
| J13 iPhone Pairing | default | the agent's PIN and address |
| J13 Now Playing | default | running game, last game (X plays it) |
| J13 Lich Viet | default | clock, lunar date, can chi, next holiday countdown |

## autoload.txt

itsPLK's autoloader format: one file name per line, `!1000` waits 1000 ms, `@...`
directives and `#` comments are kept untouched; elfldr and kernel exploits are
refused (the autoloader loads them itself). Turning autoload on adds `!1000` + the
name at the end; "Earlier"/"Later" (PS5) or Edit (iPhone) move a payload with its wait.

## J13PS Agent API (port 8891)

Requests from the console itself are trusted. The phone pairs once with the 6-digit
PIN shown in J13PS > Settings (new on every agent start; 5 wrong PINs lock pairing
until the agent restarts) and then sends `Authorization: Bearer <token>`.

| Method | Path | |
| --- | --- | --- |
| GET | `/api/info` | version, address, payload folder, paired |
| POST | `/api/pair` | `{"pin":"123456"}` → `{"token":...}` |
| GET | `/api/payloads` | files in the payload folder |
| PUT / DELETE | `/api/payloads?name=x.elf` | upload (≤ 64 MB) / delete |
| POST | `/api/load?name=x.elf` | stream the file to 127.0.0.1:9021 |
| GET / PUT | `/api/autoload` | autoload.txt |
| GET / PUT | `/api/versions` | payload-versions.json |
| POST | `/api/quit` | console only: stop (the app restarts it with a new PIN) |

The app starts the agent through the framework's payload-loader path
(`native/apply-homebrew-patches.py`): `Packages.install('/data/j13ps-hb/agent/start.pkg')`
sends `j13ps-agent.elf` to port 9021. It can also go in autoload.txt.

## Build and test

- `node test/run-tests.mjs` — store, feeds, firmware, autoload, library, profiles, widgets install (30 tests).
- `node test/widgets-test.mjs` (with react installed) — the 7 widgets render at every size; lunar calendar against known dates.
- `NODE_PATH=<react> bun test/smoke.jsx` — renders every PS5 screen with a mock framework.
- `bash native/agent/test-agent.sh` — agent HTTP test on Linux with a fake ELF loader (57 checks, build with `-DWATCH_SECONDS=1`).
- `tools/wsl-build-homebrew.sh` — PS5 build in WSL (clean framework + agent patch).
- `.github/workflows/build.yml` — runs the tests and builds the iOS app (macos-26,
  Xcode 26.6, XcodeGen, Swift 6) as an unsigned IPA artifact.
- `node tools/export-sources.mjs` — copies the source list to the iOS app (CI checks it).

## Status (0.3.0, 2026-12-04)

Written and tested off-console. Not yet run on the PS5: the first device round checks
the GitHub API and catalogue URLs through the console's TLS stack, GitHub's download
redirect, each repository name, the agent start hook, Load through port 9021, and the
install/extract paths. The iOS app has not been compiled yet (first CI run).
