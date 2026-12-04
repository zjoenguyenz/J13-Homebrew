// J13PS Homebrew — in-app log (copied from the branch app).
//
// A timestamped ring buffer mirrored to the console log, with a
// one-press export to the app's data folder: the team pulls the file
// after a device round; the owner is never the courier. The buffer is
// the app's only diagnostic channel and carries no credentials — the
// resolver layer holds none to leak (the archive credential surface is
// HELD and unbuilt; no debrid fields exist in this app).

// The console runtime has no Date constructor (ER_JS_INTRINSIC_DATE:
// only Date.now() is built in — device-convicted 2026-12-03, the first
// branch boot died in this default). Format the ISO timestamp from the
// epoch number arithmetically instead.
function isoFromMs(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  let rem = totalSeconds - days * 86400;
  const hh = Math.floor(rem / 3600); rem -= hh * 3600;
  const mm = Math.floor(rem / 60);
  const ss = rem - mm * 60;
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const yBase = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const dd = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const mo = mp + (mp < 10 ? 3 : -9);
  const yr = mo <= 2 ? yBase + 1 : yBase;
  const p2 = (n) => String(n).padStart(2, "0");
  return `${yr}-${p2(mo)}-${p2(dd)}T${p2(hh)}:${p2(mm)}:${p2(ss)}.${String(ms % 1000).padStart(3, "0")}Z`;
}

export function createLog({ FileSystem, now = () => isoFromMs(Date.now()), capacity = 400 } = {}) {
  const buffer = [];

  function log(...parts) {
    const line = `${now()} ${parts.map((part) => String(part)).join(" ")}`;
    buffer.push(line);
    if (buffer.length > capacity) buffer.splice(0, buffer.length - capacity);
    console.log(line);
  }

  function recent(count = 60) {
    return buffer.slice(-count);
  }

  function exportLog() {
    const path = `${FileSystem.dataDir}/j13ps-homebrew-log.txt`;
    FileSystem.writeFile(path, buffer.join("\n") + "\n", { sync: true });
    return path;
  }

  return { log, recent, exportLog, size: () => buffer.length };
}
