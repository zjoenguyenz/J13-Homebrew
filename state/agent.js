// J13PS Homebrew — client for J13PS Agent, the background payload that
// loads payloads into the console's ELF loader (port 9021) and serves the
// phone app. The app itself cannot open sockets (no raw sockets in the
// runtime), so "Load" goes through the agent over HTTP on localhost.
//
// Starting the agent: the app ships j13ps-agent.elf in its folder, and the
// framework patch (native/apply-homebrew-patches.py) makes
// Packages.install({path: '/data/j13ps-hb/agent/start.pkg'}) send that ELF
// to the payload loader, exactly as the framework sends pkg-installer.elf.
// Requests from 127.0.0.1 need no pairing; the PIN in /data/j13ps-hb/agent-pin.txt
// is for the phone.

export const AGENT_PORT = 8891;
export const AGENT_URL = `http://127.0.0.1:${AGENT_PORT}`;
const START_PATH = '/data/j13ps-hb/agent/start.pkg';
const PIN_PATH = '/data/j13ps-hb/agent-pin.txt';

export function createAgentClient({http, Packages, FileSystem, log = () => {}}) {
  let lastInfo = null;

  async function call(path, {method = 'GET', body} = {}) {
    const response = await http.request(`${AGENT_URL}${path}`, {method, body, maxBytes: 1024 * 1024, followRedirects: false});
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok) throw new Error(data?.error || `Agent: HTTP ${response.status}`);
    return data;
  }

  async function info() {
    try { lastInfo = await call('/api/info'); } catch { lastInfo = null; }
    return lastInfo;
  }

  /** Starts the agent if it does not answer; resolves to its info. */
  async function ensure() {
    const running = await info();
    if (running) return running;
    log('[agent] not running, starting it');
    try {
      FileSystem.mkdir('/data/j13ps-hb/agent', {recursive: true});
      FileSystem.writeFile(START_PATH, '');
    } catch { /* the path is only a key for the patched installer */ }
    const task = Packages.install({path: START_PATH, name: 'J13PS Agent'});
    await task.done;
    for (let i = 0; i < 10; i++) {
      const started = await info();
      if (started) { log('[agent] started', started.version || ''); return started; }
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    throw new Error('J13PS Agent did not start. Is an ELF loader running on port 9021?');
  }

  async function load(name) {
    await ensure();
    const result = await call(`/api/load?name=${encodeURIComponent(name)}`, {method: 'POST', body: ''});
    log('[agent] loaded', name);
    return result;
  }

  async function restart() {
    try { await call('/api/quit', {method: 'POST', body: ''}); } catch { /* it may already be gone */ }
    await new Promise(resolve => setTimeout(resolve, 500));
    lastInfo = null;
    return ensure();
  }

  /** Runs a boot profile ('autoload' = autoload.txt now): {results, loaded, failed}. */
  async function boot(profileId) {
    await ensure();
    const response = await http.request(`${AGENT_URL}/api/boot?profile=${encodeURIComponent(profileId)}`,
      {method: 'POST', body: '', maxBytes: 1024 * 1024, followRedirects: false});
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error || `Agent: HTTP ${response.status}`);
    return data;
  }

  async function stop(pid) {
    return call(`/api/stop?pid=${pid}`, {method: 'POST', body: ''});
  }

  async function running() {
    try { return (await call('/api/running'))?.items || []; } catch { return null; }
  }

  function pin() {
    try { return String(FileSystem.readFile(PIN_PATH) || '').trim(); } catch { return ''; }
  }

  // ---- J13 safe boot (the agent loads the boot list and stops after repeated hangs)
  /** {enabled, profile, phase, crashes, suspect, safeMode, agentInFolder, limit} or null. */
  async function safeBoot() {
    try { return await call('/api/safe-boot'); } catch { return null; }
  }
  async function setSafeBoot(on) {
    await ensure();
    return on ? call('/api/safe-boot?profile=autoload', {method: 'POST', body: ''}) : call('/api/safe-boot', {method: 'DELETE'});
  }
  /** Welcome Hub (agent 0.6+): {readable, known, users, rows, visible, enabled, bridge, widgetsDir, backup}, or null. */
  async function welcomeHub() {
    try { return await call('/api/welcome-hub'); } catch { return null; }
  }
  async function setWelcomeHub(on) {
    await ensure();
    return on ? call('/api/welcome-hub', {method: 'POST', body: ''}) : call('/api/welcome-hub', {method: 'DELETE'});
  }
  async function leaveSafeMode() {
    return call('/api/safe-boot/reset', {method: 'POST', body: ''});
  }

  // ---- backup / restore of the owner's configuration (text; no PIN, no tokens)
  async function backupText() {
    await ensure();
    const response = await http.request(`${AGENT_URL}/api/backup`, {method: 'GET', maxBytes: 1024 * 1024, followRedirects: false});
    if (!response.ok) throw new Error(`Agent: HTTP ${response.status}`);
    return response.text();
  }
  /** {ok, restored, skipped, missingPayloads[]} */
  async function restoreText(text) {
    await ensure();
    return call('/api/restore', {method: 'POST', body: text});
  }

  return {info, ensure, restart, load, boot, stop, running, pin, safeBoot, setSafeBoot, leaveSafeMode, welcomeHub, setWelcomeHub, backupText, restoreText, lastInfo: () => lastInfo};
}
