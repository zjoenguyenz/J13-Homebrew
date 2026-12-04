// J13PS Agent (Claude, 2026-12-04) — background payload for jailbroken PS5s.
//
// Serves a small HTTP API on port 8891 so the J13PS app on the console and
// the J13PS iPhone app can manage payloads:
//   - list, upload, delete payload files in the payload folder
//   - read and write autoload.txt and payload-versions.json
//   - load a payload now: stream the file to the ELF loader on 127.0.0.1:9021
//
// Started by the J13PS app through the payload loader (framework patch:
// Packages.install('/data/j13ps-hb/agent/start.pkg') sends this ELF with the
// request lines "AGENT1" and the port). It answers in the installer's line
// protocol ("started ...", "ok"), then detaches and keeps serving. It can also
// be put in autoload.txt; without request lines on stdin it simply starts.
//
// Security: requests from the console itself (127.0.0.1) are trusted. Every
// other client must pair once: POST /api/pair with the 6-digit PIN that the
// app shows in Settings (also in /data/j13ps-hb/agent-pin.txt, new on every
// start), and then send "Authorization: Bearer <token>". Five wrong PINs lock
// pairing until the agent restarts. Tokens live in agent-tokens.txt (0600).
//
// Build for the PS5 with the payload SDK (tools/build_ps5.py, patched by
// native/apply-homebrew-patches.py). On Linux, for tests:
//   cc -DAGENT_ROOT='"/tmp/agentroot"' -DLOADER_PORT=19021 -o agent j13ps-agent.c
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <time.h>
#include <unistd.h>
#include <dirent.h>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <ctype.h>
#include <stddef.h>
#include "sqlite/sqlite3.h"
#if defined(__FreeBSD__) || defined(__PROSPERO__) || defined(__ORBIS__)
#include <sys/sysctl.h>
#include <sys/user.h>
#define J13_BSD_PROCS 1
#endif

#ifndef AGENT_ROOT
#define AGENT_ROOT "/data"
#endif
#ifndef LOADER_PORT
#define LOADER_PORT 9021
#endif
#define AGENT_VERSION "0.6.2"
#define DEFAULT_PORT 8891
#define HB_DIR AGENT_ROOT "/j13ps-hb"
#define DEFAULT_PAYLOAD_DIR AGENT_ROOT "/ps5_autoloader"
// itsPLK Payload Manager: one folder per payload under payloads/local and
// payloads/repo (the .elf named by its meta.json), autoload.txt lists folders.
#define PLDMGR_DIR AGENT_ROOT "/pldmgr"
#define AGENT_REF "local/j13ps-agent"
#define PIN_PATH HB_DIR "/agent-pin.txt"
#define TOKENS_PATH HB_DIR "/agent-tokens.txt"
#define VERSIONS_PATH HB_DIR "/payload-versions.json"
#define UPDATES_PATH HB_DIR "/updates.json"
#define PROFILES_DIR HB_DIR "/profiles"
#define WATCH_PATH HB_DIR "/watch.txt"
#define WATCH_EVENTS_PATH HB_DIR "/watch-events.txt"
#define PINS_PATH HB_DIR "/pins.txt"
#define HOMEBREW_DIR AGENT_ROOT "/homebrew"
#define STATE_PATH HB_DIR "/state.json"
#define SAFEBOOT_PATH HB_DIR "/safe-boot.txt"
#define BOOTSTATE_PATH HB_DIR "/boot-state.txt"
#define AGENT_FILE "j13ps-agent.elf"
#define SAFE_CRASHES 2
#ifndef SETTLE_SECONDS
#define SETTLE_SECONDS 90
#endif
#ifndef BOOT_WINDOW_SECONDS
#define BOOT_WINDOW_SECONDS 300
#endif
#define MAX_UPLOAD (64L * 1024 * 1024)
#define MAX_TEXT (256 * 1024)
#define MAX_TOKENS 8
#ifndef WATCH_SECONDS
#define WATCH_SECONDS 15
#endif

static char g_pin[8];
static char g_ip[INET_ADDRSTRLEN] = "0.0.0.0";
static int g_port = DEFAULT_PORT;
static int g_bad_pins = 0;
static void user_stopped(const char *file, int pid);
static void watch_event(const char *line);
static int json_string_after(const char *text, const char *key, char *out, size_t cap);
static void title_name(const char *param, char *out, size_t cap);
static int g_loader_wait = 0;   // seconds load_payload keeps retrying the ELF loader (safe boot)

// ---------------------------------------------------------------- small helpers
static int write_all(int fd, const void *buf, size_t n) {
  const char *p = buf;
  while (n) {
    ssize_t w = write(fd, p, n);
    if (w < 0 && errno == EINTR) continue;
    if (w <= 0) return -1;
    p += w; n -= (size_t)w;
  }
  return 0;
}

static void say(const char *s) { write_all(STDOUT_FILENO, s, strlen(s)); }

static int read_line_fd(int fd, char *buf, size_t cap, int timeout_s) {
  size_t i = 0;
  while (i + 1 < cap) {
    fd_set rs; FD_ZERO(&rs); FD_SET(fd, &rs);
    struct timeval tv = {timeout_s, 0};
    if (select(fd + 1, &rs, 0, 0, &tv) <= 0) return 0;
    char c;
    if (read(fd, &c, 1) != 1) return 0;
    if (c == '\n') break;
    if (c != '\r') buf[i++] = c;
  }
  buf[i] = 0;
  return 1;
}

static void mkdirs(const char *path) {
  char tmp[512];
  snprintf(tmp, sizeof tmp, "%s", path);
  for (char *p = tmp + 1; *p; p++) if (*p == '/') { *p = 0; mkdir(tmp, 0777); *p = '/'; }
  mkdir(tmp, 0777);
}

static unsigned rnd(unsigned bound) {
  unsigned v = 0;
  int fd = open("/dev/urandom", O_RDONLY);
  if (fd >= 0) { if (read(fd, &v, sizeof v) != sizeof v) v = 0; close(fd); }
  if (!v) { struct timeval tv; gettimeofday(&tv, 0); v = (unsigned)(tv.tv_usec * 2654435761u) ^ (unsigned)getpid(); }
  return v % bound;
}

static char *read_file(const char *path, size_t max, size_t *len) {
  int fd = open(path, O_RDONLY);
  if (fd < 0) return 0;
  char *buf = malloc(max + 1);
  size_t got = 0; ssize_t r;
  while (buf && got < max && (r = read(fd, buf + got, max - got)) > 0) got += (size_t)r;
  close(fd);
  if (!buf) return 0;
  buf[got] = 0;
  if (len) *len = got;
  return buf;
}

// Writes `path` through "<path>.tmp" + rename, so a reader never sees half a file.
static int write_file_atomic(const char *path, const char *data, size_t len, int mode) {
  char tmp[600];
  snprintf(tmp, sizeof tmp, "%s.tmp", path);
  int fd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC, mode);
  if (fd < 0) return -1;
  int ok = write_all(fd, data, len) == 0 && fsync(fd) == 0;
  close(fd);
  if (!ok || rename(tmp, path)) { unlink(tmp); return -1; }
  chmod(path, (mode_t)mode);
  return 0;
}

// The payload folder the app uses: "payloadDir" in the app's state.json, else the default.
// The PS5 libc has no memmem: a bounded search for "..".
static int has_dotdot(const char *s, size_t n) {
  for (size_t i = 0; i + 1 < n; i++) if (s[i] == '.' && s[i + 1] == '.') return 1;
  return 0;
}

static int is_dir(const char *p) { struct stat st; return !stat(p, &st) && S_ISDIR(st.st_mode); }
static int is_file(const char *p) { struct stat st; return !stat(p, &st) && S_ISREG(st.st_mode); }

// A Payload Manager root: <dir>/payloads/local or <dir>/payloads/repo exists.
static int pldmgr_layout(const char *dir) {
  char p[600];
  snprintf(p, sizeof p, "%s/payloads/local", dir);
  if (is_dir(p)) return 1;
  snprintf(p, sizeof p, "%s/payloads/repo", dir);
  return is_dir(p);
}

// The app's chosen folder wins, except the app's default: when Payload Manager
// is installed the owner's payloads live there.
static void payload_dir(char *out, size_t cap) {
  snprintf(out, cap, "%s", DEFAULT_PAYLOAD_DIR);
  char *state = read_file(STATE_PATH, 1 << 20, 0);
  if (state) {
    char *k = strstr(state, "\"payloadDir\":\"");
    if (k) {
      k += 14;
      char *end = strchr(k, '"');
      if (end && end - k > 1 && (size_t)(end - k) < cap && k[0] == '/' && !has_dotdot(k, (size_t)(end - k))) {
        memcpy(out, k, (size_t)(end - k)); out[end - k] = 0;
      }
    }
    free(state);
  }
  if (!strcmp(out, DEFAULT_PAYLOAD_DIR) && pldmgr_layout(PLDMGR_DIR)) snprintf(out, cap, "%s", PLDMGR_DIR);
}

static int valid_name(const char *name) {
  size_t n = strlen(name);
  if (n < 5 || n > 120 || name[0] == '.' || strstr(name, "..")) return 0;
  for (const char *p = name; *p; p++) {
    char c = *p;
    if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || strchr("._ ()+-", c))) return 0;
  }
  const char *dot = strrchr(name, '.');
  return dot && (!strcasecmp(dot, ".elf") || !strcasecmp(dot, ".bin") || !strcasecmp(dot, ".lua"));
}

// Payload Manager names: "local/<folder>" or "repo/<folder>" (e.g. repo/elfldr@e8cce5d1).
static int valid_ref(const char *ref) {
  const char *f = !strncmp(ref, "local/", 6) ? ref + 6 : !strncmp(ref, "repo/", 5) ? ref + 5 : 0;
  if (!f) return 0;
  size_t n = strlen(f);
  if (!n || n > 100 || f[0] == '.' || strstr(f, "..")) return 0;
  for (const char *p = f; *p; p++) {
    char c = *p;
    if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || strchr("._ ()+-@", c))) return 0;
  }
  return 1;
}

static int is_lua(const char *name) { const char *d = strrchr(name, '.'); return d && !strcasecmp(d, ".lua"); }

// The payload file in a Payload Manager folder: meta.json's "filename", else
// the folder's only payload file.
static int folder_payload(const char *folder, char *file, size_t cap) {
  char mp[700]; snprintf(mp, sizeof mp, "%s/meta.json", folder);
  char *meta = read_file(mp, 64 * 1024, 0);
  if (meta) {
    char fn[160] = "", p[900];
    int got = json_string_after(meta, "filename", fn, sizeof fn) && valid_name(fn);
    free(meta);
    snprintf(p, sizeof p, "%s/%s", folder, fn);
    if (got && is_file(p)) { snprintf(file, cap, "%s", fn); return 1; }
  }
  DIR *d = opendir(folder);
  if (!d) return 0;
  int count = 0; struct dirent *e;
  while ((e = readdir(d))) {
    char p[900];
    if (!valid_name(e->d_name) || is_lua(e->d_name)) continue;
    snprintf(p, sizeof p, "%s/%s", folder, e->d_name);
    if (!is_file(p)) continue;
    if (!count) snprintf(file, cap, "%.120s", e->d_name);
    count++;
  }
  closedir(d);
  return count == 1;
}

static int valid_payload_name(const char *dir, const char *name) { return pldmgr_layout(dir) ? valid_ref(name) : valid_name(name); }

// The file a payload name loads: <dir>/<name>, or the file in <dir>/payloads/<ref>/.
static int payload_path(const char *dir, const char *name, char *path, size_t cap) {
  if (pldmgr_layout(dir)) {
    if (!valid_ref(name)) return 0;
    char folder[600], file[160];
    snprintf(folder, sizeof folder, "%s/payloads/%s", dir, name);
    if (!folder_payload(folder, file, sizeof file)) return 0;
    snprintf(path, cap, "%s/%s", folder, file);
    return 1;
  }
  if (!valid_name(name)) return 0;
  snprintf(path, cap, "%s/%s", dir, name);
  return 1;
}

static const char *agent_name(const char *dir) { return pldmgr_layout(dir) ? AGENT_REF : AGENT_FILE; }
static int is_agent_line(const char *l) { return !strcasecmp(l, AGENT_FILE) || !strcmp(l, AGENT_REF); }

// Every payload in the folder: name (what lists and the API use), file, path.
typedef struct { char name[128]; char file[128]; char path[600]; } pentry_t;
#define MAX_ENTRIES 512
static pentry_t *payload_entries(const char *dir, int *count) {
  *count = 0;
  pentry_t *out = malloc(sizeof *out * MAX_ENTRIES);
  if (!out) return 0;
  int n = 0;
  if (pldmgr_layout(dir)) {
    static const char *kinds[] = {"local", "repo"};
    for (int k = 0; k < 2; k++) {
      char kd[600]; snprintf(kd, sizeof kd, "%s/payloads/%s", dir, kinds[k]);
      DIR *d = opendir(kd);
      if (!d) continue;
      struct dirent *e;
      while (n < MAX_ENTRIES && (e = readdir(d))) {
        char ref[200], folder[800], file[160];
        if (e->d_name[0] == '.') continue;
        snprintf(ref, sizeof ref, "%s/%.120s", kinds[k], e->d_name);
        if (!valid_ref(ref) || strlen(ref) >= sizeof out[n].name) continue;
        snprintf(folder, sizeof folder, "%.600s/%.120s", kd, e->d_name);
        if (!is_dir(folder) || !folder_payload(folder, file, sizeof file)) continue;
        snprintf(out[n].name, sizeof out[n].name, "%.127s", ref);
        snprintf(out[n].file, sizeof out[n].file, "%.127s", file);
        snprintf(out[n].path, sizeof out[n].path, "%.400s/%.127s", folder, file);
        n++;
      }
      closedir(d);
    }
  } else {
    DIR *d = opendir(dir);
    if (d) {
      struct dirent *e;
      while (n < MAX_ENTRIES && (e = readdir(d))) {
        if (!valid_name(e->d_name)) continue;
        char p[600]; snprintf(p, sizeof p, "%.400s/%.120s", dir, e->d_name);
        if (!is_file(p)) continue;
        snprintf(out[n].name, sizeof out[n].name, "%.127s", e->d_name);
        snprintf(out[n].file, sizeof out[n].file, "%.127s", e->d_name);
        snprintf(out[n].path, sizeof out[n].path, "%s", p);
        n++;
      }
      closedir(d);
    }
  }
  *count = n;
  return out;
}

static int hexval(char c) { return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1; }

static void urldecode(char *s) {
  char *o = s;
  for (; *s; s++) {
    if (*s == '+') *o++ = ' ';
    else if (*s == '%' && hexval(s[1]) >= 0 && hexval(s[2]) >= 0) { *o++ = (char)(hexval(s[1]) * 16 + hexval(s[2])); s += 2; }
    else *o++ = *s;
  }
  *o = 0;
}

static int query_param(const char *query, const char *key, char *out, size_t cap) {
  size_t klen = strlen(key);
  for (const char *p = query; p && *p;) {
    const char *amp = strchr(p, '&');
    size_t len = amp ? (size_t)(amp - p) : strlen(p);
    if (len > klen && !strncmp(p, key, klen) && p[klen] == '=') {
      size_t v = len - klen - 1;
      if (v >= cap) return 0;
      memcpy(out, p + klen + 1, v); out[v] = 0; urldecode(out);
      return 1;
    }
    p = amp ? amp + 1 : 0;
  }
  return 0;
}

// Appends `s` to `out` as JSON string content (without quotes).
static size_t json_escape(char *out, size_t cap, const char *s) {
  size_t o = 0;
  for (; *s && o + 7 < cap; s++) {
    unsigned char c = (unsigned char)*s;
    if (c == '"' || c == '\\') { out[o++] = '\\'; out[o++] = (char)c; }
    else if (c < 0x20) o += (size_t)snprintf(out + o, cap - o, "\\u%04x", c);
    else out[o++] = (char)c;
  }
  out[o] = 0;
  return o;
}

// ---------------------------------------------------------------- HTTP replies
static void reply(int fd, int status, const char *type, const char *body, size_t len) {
  const char *text = status == 200 ? "OK" : status == 400 ? "Bad Request" : status == 401 ? "Unauthorized" :
    status == 403 ? "Forbidden" : status == 404 ? "Not Found" : status == 409 ? "Conflict" : status == 413 ? "Payload Too Large" :
    status == 422 ? "Unprocessable Content" : status == 429 ? "Too Many Requests" : status == 503 ? "Service Unavailable" : status == 502 ? "Bad Gateway" : "Internal Server Error";
  char head[256];
  int n = snprintf(head, sizeof head, "HTTP/1.1 %d %s\r\nContent-Type: %s\r\nContent-Length: %zu\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
    status, text, type, len);
  write_all(fd, head, (size_t)n);
  if (len) write_all(fd, body, len);
}

static void reply_json(int fd, int status, const char *json) { reply(fd, status, "application/json", json, strlen(json)); }

static void reply_error(int fd, int status, const char *message) {
  char body[512], esc[400];
  json_escape(esc, sizeof esc, message);
  snprintf(body, sizeof body, "{\"error\":\"%s\"}", esc);
  reply_json(fd, status, body);
}

// ---------------------------------------------------------------- pairing
static int token_known(const char *token) {
  if (strlen(token) != 32) return 0;
  char *all = read_file(TOKENS_PATH, 4096, 0);
  if (!all) return 0;
  int found = 0;
  for (char *line = strtok(all, "\n"); line; line = strtok(0, "\n")) if (!strcmp(line, token)) { found = 1; break; }
  free(all);
  return found;
}

static int new_token(char *out) {
  static const char hex[] = "0123456789abcdef";
  for (int i = 0; i < 32; i++) out[i] = hex[rnd(16)];
  out[32] = 0;
  // Keep the newest MAX_TOKENS - 1 old tokens plus this one.
  char *all = read_file(TOKENS_PATH, 4096, 0);
  char buf[MAX_TOKENS * 34 + 1] = "";
  size_t used = 0;
  if (all) {
    char *lines[64]; int n = 0;
    for (char *line = strtok(all, "\n"); line && n < 64; line = strtok(0, "\n")) if (strlen(line) == 32) lines[n++] = line;
    for (int i = n > MAX_TOKENS - 1 ? n - (MAX_TOKENS - 1) : 0; i < n; i++) used += (size_t)snprintf(buf + used, sizeof buf - used, "%s\n", lines[i]);
    free(all);
  }
  snprintf(buf + used, sizeof buf - used, "%s\n", out);
  return write_file_atomic(TOKENS_PATH, buf, strlen(buf), 0600);
}

// ---------------------------------------------------------------- actions
// A ".elf" file must start with the ELF magic; anything else is a damaged or
// wrong download, and the loader is never handed it. (".bin" is not checked:
// some loaders accept raw payloads under that extension.)
static int elf_name(const char *name) {
  size_t n = strlen(name);
  return n > 4 && !strcasecmp(name + n - 4, ".elf");
}

static int elf_magic_ok(const unsigned char *head, size_t n) {
  return n >= 4 && head[0] == 0x7F && head[1] == 'E' && head[2] == 'L' && head[3] == 'F';
}

static int load_payload(const char *path, char *err, size_t errcap) {
  int file = open(path, O_RDONLY);
  if (file < 0) { snprintf(err, errcap, "cannot open %s", path); return -1; }
  if (elf_name(path)) {
    unsigned char head[4]; ssize_t hn = read(file, head, sizeof head);
    if (!elf_magic_ok(head, hn > 0 ? (size_t)hn : 0)) {
      snprintf(err, errcap, "%s is not an ELF file (damaged download?)", strrchr(path, '/') ? strrchr(path, '/') + 1 : path);
      close(file);
      return -1;
    }
    lseek(file, 0, SEEK_SET);
  }
  int s = socket(AF_INET, SOCK_STREAM, 0);
  struct sockaddr_in a; memset(&a, 0, sizeof a);
  a.sin_family = AF_INET; a.sin_port = htons(LOADER_PORT); a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  // At boot the loader may still be starting: retry for g_loader_wait seconds.
  int connected = s >= 0 && !connect(s, (struct sockaddr *)&a, sizeof a);
  for (int tries = 0; !connected && s >= 0 && tries < g_loader_wait * 2; tries++) {
    close(s); usleep(500000);
    s = socket(AF_INET, SOCK_STREAM, 0);
    connected = s >= 0 && !connect(s, (struct sockaddr *)&a, sizeof a);
  }
  if (!connected) {
    snprintf(err, errcap, "no ELF loader answers on port %d", LOADER_PORT);
    if (s >= 0) close(s);
    close(file);
    return -1;
  }
  char buf[65536]; ssize_t r; int rc = 0;
  while ((r = read(file, buf, sizeof buf)) > 0) if (write_all(s, buf, (size_t)r)) { snprintf(err, errcap, "the ELF loader closed the connection"); rc = -1; break; }
  shutdown(s, SHUT_WR);
  close(s);
  close(file);
  return rc;
}

static void list_payloads(int fd) {
  char dir[256]; payload_dir(dir, sizeof dir);
  int pl = pldmgr_layout(dir), n = 0;
  pentry_t *ents = payload_entries(dir, &n);
  size_t cap = 512 * 1024, o = 0;
  char *out = malloc(cap);
  if (!out || !ents) { free(out); free(ents); reply_error(fd, 500, "out of memory"); return; }
  char esc[600];
  json_escape(esc, sizeof esc, dir);
  o += (size_t)snprintf(out + o, cap - o, "{\"dir\":\"%s\",\"layout\":\"%s\",\"items\":[", esc, pl ? "pldmgr" : "flat");
  for (int i = 0; i < n && o + 1200 < cap; i++) {
    struct stat st;
    if (stat(ents[i].path, &st)) continue;
    char oldp[620], en[300], ef[300], extra[600] = "";
    snprintf(oldp, sizeof oldp, "%s.old", ents[i].path);
    json_escape(en, sizeof en, ents[i].name);
    json_escape(ef, sizeof ef, ents[i].file);
    if (pl) {
      // Title and version from the folder's meta.json (repo payloads carry both).
      char mp[620], title[120] = "", version[60] = "", et[260], ev[140];
      snprintf(mp, sizeof mp, "%s/payloads/%s/meta.json", dir, ents[i].name);
      char *meta = read_file(mp, 64 * 1024, 0);
      if (meta) { json_string_after(meta, "name", title, sizeof title); json_string_after(meta, "version", version, sizeof version); free(meta); }
      json_escape(et, sizeof et, title); json_escape(ev, sizeof ev, version);
      snprintf(extra, sizeof extra, ",\"kind\":\"%s\",\"title\":\"%s\",\"version\":\"%s\"", strncmp(ents[i].name, "repo/", 5) ? "local" : "repo", et, ev);
    }
    o += (size_t)snprintf(out + o, cap - o, "%s{\"name\":\"%s\",\"file\":\"%s\",\"size\":%lld,\"mtime\":%lld,\"hasOld\":%s%s}", i ? "," : "", en, ef,
      (long long)st.st_size, (long long)st.st_mtime * 1000LL, is_file(oldp) ? "true" : "false", extra);
  }
  snprintf(out + o, cap - o, "]}");
  reply_json(fd, 200, out);
  free(out); free(ents);
}


// ---------------------------------------------------------------- running payloads
// A process counts as a payload only when its name matches a payload file in
// the payload folder (by file name or by name without the extension; process
// names are cut at 19 characters). System processes, the ELF loader and the
// agent itself never count, so "Stop" can only ever end a payload.
typedef struct { int pid; char name[64]; long long rss_kb; } proc_t;

static void lower(char *s) { for (; *s; s++) *s = (char)tolower((unsigned char)*s); }

static int protected_name(const char *lname) {
  static const char *keep[] = {"elfldr", "j13ps-agent", "pldmgr", "kstuff", "kernel", "init", "idle", "mini-syscore", "shellui", "shellcore", "syscore", 0};
  if (!strncmp(lname, "sce", 3)) return 1;
  for (int i = 0; keep[i]; i++) if (strstr(lname, keep[i])) return 1;
  return 0;
}

// Fills `out` with every process (pid > 1). Returns the count.
static int list_procs(proc_t *out, int cap) {
  int n = 0;
#ifdef J13_BSD_PROCS
  int mib[4] = {CTL_KERN, KERN_PROC, KERN_PROC_PROC, 0};
  size_t len = 0;
  if (sysctl(mib, 3, 0, &len, 0, 0) || !len) return 0;
  len += len / 4;
  struct kinfo_proc *kp = malloc(len);
  if (!kp) return 0;
  if (sysctl(mib, 3, kp, &len, 0, 0)) { free(kp); return 0; }
  // Step by the kernel's own record size: on the PS5 it differs from the SDK
  // header's sizeof(struct kinfo_proc) (found on 13.60: every record after the
  // first was misread).
  size_t stride = kp->ki_structsize >= (int)offsetof(struct kinfo_proc, ki_comm) && (size_t)kp->ki_structsize <= len
                    ? (size_t)kp->ki_structsize : sizeof *kp;
  for (size_t off = 0; off + stride <= len && n < cap; off += stride) {
    const struct kinfo_proc *p = (const struct kinfo_proc *)((const char *)kp + off);
    if (p->ki_pid <= 1) continue;
    out[n].pid = p->ki_pid;
    snprintf(out[n].name, sizeof out[n].name, "%.19s", p->ki_comm);
    out[n].rss_kb = (long long)p->ki_rssize * (getpagesize() / 1024);
    n++;
  }
  free(kp);
#else
  DIR *d = opendir("/proc");
  if (!d) return 0;
  struct dirent *e;
  while ((e = readdir(d)) && n < cap) {
    int pid = atoi(e->d_name);
    if (pid <= 1) continue;
    char path[64], comm[64] = "";
    snprintf(path, sizeof path, "/proc/%d/comm", pid);
    int fd = open(path, O_RDONLY);
    if (fd < 0) continue;
    ssize_t r = read(fd, comm, sizeof comm - 1);
    close(fd);
    if (r <= 0) continue;
    comm[r] = 0; comm[strcspn(comm, "\n")] = 0;
    out[n].pid = pid;
    snprintf(out[n].name, sizeof out[n].name, "%s", comm);
    out[n].rss_kb = 0;
    n++;
  }
  closedir(d);
#endif
  return n;
}

// The payload a process belongs to (its name in `name`), or 0. On the PS5 a
// payload names its own process, usually "<short name>.elf" ("kstuff.elf" for
// kstuff-ng-1.0.2.elf, "ftpsrv.elf" for ftpsrv-ps5.elf), cut at 19 characters.
// Compared with the payload's file name and, for Payload Manager, its folder
// name (without "@hash"), each without extension: exact matches first, then
// the process name as a prefix that ends at a separator ("kstuff" -> kstuff-ng)
// or a cut 19-character name. Processes named just "payload" never match.
static int name_fits(const char *proc, const char *cand, int exact) {
  if (!cand[0]) return 0;
  if (exact) return !strcmp(proc, cand);
  size_t pl = strlen(proc);
  if (strncmp(cand, proc, pl)) return 0;
  if (pl >= 18) return 1;                                   // cut by the kernel
  return pl >= 4 && cand[pl] && strchr("-_.@ ", cand[pl]);
}

static int payload_for(const char *procname, const pentry_t *ents, int n, char *name, size_t cap) {
  char lname[64];
  snprintf(lname, sizeof lname, "%s", procname);
  lower(lname);
  size_t ll = strlen(lname);
  if (ll > 4 && !strcmp(lname + ll - 4, ".elf")) lname[ll - 4] = 0;
  if (!lname[0] || !strcmp(lname, "payload") || protected_name(lname)) return 0;
  for (int exact = 1; exact >= 0; exact--) {
    for (int i = 0; i < n; i++) {
      char cands[2][160];
      snprintf(cands[0], sizeof cands[0], "%s", ents[i].file);
      char *dot = strrchr(cands[0], '.'); if (dot) *dot = 0;
      const char *slash = strchr(ents[i].name, '/');
      snprintf(cands[1], sizeof cands[1], "%s", slash ? slash + 1 : "");
      char *at = strchr(cands[1], '@'); if (at) *at = 0;
      lower(cands[0]); lower(cands[1]);
      if (protected_name(cands[0]) || protected_name(cands[1])) continue;
      if (name_fits(lname, cands[0], exact) || name_fits(lname, cands[1], exact)) {
        snprintf(name, cap, "%s", ents[i].name);
        return 1;
      }
    }
  }
  return 0;
}

static void list_running(int fd) {
  char dir[256]; payload_dir(dir, sizeof dir);
  static proc_t procs[2048];
  int n = list_procs(procs, 2048), ne = 0;
  pentry_t *ents = payload_entries(dir, &ne);
  size_t cap = 128 * 1024, o = 0;
  char *out = malloc(cap);
  if (!out || !ents) { free(out); free(ents); reply_error(fd, 500, "out of memory"); return; }
  o += (size_t)snprintf(out + o, cap - o, "{\"items\":[");
  int first = 1;
  for (int i = 0; i < n && o + 600 < cap; i++) {
    char file[256];
    if (procs[i].pid == getpid() || !payload_for(procs[i].name, ents, ne, file, sizeof file)) continue;
    char en[160], ef[300];
    json_escape(en, sizeof en, procs[i].name);
    json_escape(ef, sizeof ef, file);
    o += (size_t)snprintf(out + o, cap - o, "%s{\"pid\":%d,\"name\":\"%s\",\"file\":\"%s\",\"memoryKb\":%lld}",
      first ? "" : ",", procs[i].pid, en, ef, procs[i].rss_kb);
    first = 0;
  }
  snprintf(out + o, cap - o, "]}");
  reply_json(fd, 200, out);
  free(out); free(ents);
}

static int stop_payload(int pid, char *err, size_t errcap) {
  char dir[256]; payload_dir(dir, sizeof dir);
  static proc_t procs[2048];
  int n = list_procs(procs, 2048), ne = 0;
  pentry_t *ents = payload_entries(dir, &ne);
  if (!ents) { snprintf(err, errcap, "out of memory"); return 500; }
  int status = 404;
  snprintf(err, errcap, "no process %d", pid);
  for (int i = 0; i < n; i++) {
    if (procs[i].pid != pid) continue;
    char file[256];
    if (pid == getpid() || !payload_for(procs[i].name, ents, ne, file, sizeof file)) {
      snprintf(err, errcap, "process %d is not a payload; only payloads can be stopped", pid);
      status = 403;
    } else if (kill(pid, SIGKILL)) { snprintf(err, errcap, "cannot stop process %d (%s)", pid, strerror(errno)); status = 500; }
    else { user_stopped(file, pid); status = 200; }
    break;
  }
  free(ents);
  return status;
}

// ---------------------------------------------------------------- homebrew shelf
// App folders in /data/homebrew and /mnt/usbN/homebrew with sce_sys/param.json.
static int json_string_after(const char *text, const char *key, char *out, size_t cap) {
  char pat[64]; snprintf(pat, sizeof pat, "\"%s\"", key);
  const char *k = strstr(text, pat);
  if (!k) return 0;
  k = strchr(k + strlen(pat), ':'); if (!k) return 0;
  while (*++k == ' ' || *k == '\t' || *k == '\n' || *k == '\r') {}
  if (*k != '"') return 0;
  k++;
  size_t o = 0;
  while (*k && *k != '"' && o + 1 < cap) { if (*k == '\\' && k[1]) k++; out[o++] = *k++; }
  out[o] = 0;
  return o > 0;
}

static void add_shelf_dir(const char *root, char *out, size_t cap, size_t *o, int *first) {
  DIR *d = opendir(root);
  if (!d) return;
  struct dirent *e;
  while ((e = readdir(d)) && *o + 800 < cap) {
    if (e->d_name[0] == '.') continue;
    char path[512];
    snprintf(path, sizeof path, "%s/%s/sce_sys/param.json", root, e->d_name);
    char *param = read_file(path, 256 * 1024, 0);
    if (!param) continue;
    char tid[32] = "", name[200] = "";
    json_string_after(param, "titleId", tid, sizeof tid);
    json_string_after(param, "titleName", name, sizeof name);
    free(param);
    if (strncmp(tid, "PPSA", 4) && strncmp(tid, "CUSA", 4)) continue;
    char et[64], en[400], ep[600];
    json_escape(et, sizeof et, tid);
    json_escape(en, sizeof en, name[0] ? name : e->d_name);
    snprintf(path, sizeof path, "%s/%s", root, e->d_name);
    json_escape(ep, sizeof ep, path);
    *o += (size_t)snprintf(out + *o, cap - *o, "%s{\"titleId\":\"%s\",\"name\":\"%s\",\"path\":\"%s\"}", *first ? "" : ",", et, en, ep);
    *first = 0;
  }
  closedir(d);
}

static void list_homebrew(int fd) {
  size_t cap = 128 * 1024, o = 0;
  char *out = malloc(cap);
  if (!out) { reply_error(fd, 500, "out of memory"); return; }
  int first = 1;
  o += (size_t)snprintf(out + o, cap - o, "{\"items\":[");
  add_shelf_dir(HOMEBREW_DIR, out, cap, &o, &first);
  for (int u = 0; u < 8; u++) {
    char root[64]; snprintf(root, sizeof root, AGENT_ROOT "/../mnt/usb%d/homebrew", u);
#ifdef J13_BSD_PROCS
    snprintf(root, sizeof root, "/mnt/usb%d/homebrew", u);
#endif
    add_shelf_dir(root, out, cap, &o, &first);
  }
  snprintf(out + o, cap - o, "]}");
  reply_json(fd, 200, out);
  free(out);
}

// ---------------------------------------------------------------- boot profiles
// /data/j13ps-hb/profiles/<id>.txt in autoload.txt format; the first "# " line is
// the profile's name. Running one loads its payloads in order with its waits.
static int valid_profile_id(const char *id) {
  size_t n = strlen(id);
  if (!n || n > 32) return 0;
  for (const char *p = id; *p; p++) if (!isalnum((unsigned char)*p) && *p != '-' && *p != '_') return 0;
  return 1;
}

static void list_profiles(int fd) {
  size_t cap = 64 * 1024, o = 0;
  char *out = malloc(cap);
  if (!out) { reply_error(fd, 500, "out of memory"); return; }
  o += (size_t)snprintf(out + o, cap - o, "{\"items\":[");
  DIR *d = opendir(PROFILES_DIR);
  int first = 1;
  if (d) {
    struct dirent *e;
    while ((e = readdir(d)) && o + 800 < cap) {
      size_t len = strlen(e->d_name);
      if (len < 5 || strcmp(e->d_name + len - 4, ".txt")) continue;
      char id[40]; if (len - 4 >= sizeof id) continue;
      memcpy(id, e->d_name, len - 4); id[len - 4] = 0;
      if (!valid_profile_id(id)) continue;
      char path[512]; snprintf(path, sizeof path, "%s/%s", PROFILES_DIR, e->d_name);
      char *text = read_file(path, 64 * 1024, 0);
      if (!text) continue;
      char name[160] = ""; int count = 0;
      for (char *line = strtok(text, "\n"); line; line = strtok(0, "\n")) {
        while (*line == ' ' || *line == '\t') line++;
        line[strcspn(line, "\r")] = 0;
        if (line[0] == '#' && !name[0]) { char *v = line + 1; while (*v == ' ') v++; snprintf(name, sizeof name, "%s", v); }
        else if (line[0] && line[0] != '#' && line[0] != '!' && line[0] != '@') count++;
      }
      free(text);
      char ei[80], en[400];
      json_escape(ei, sizeof ei, id);
      json_escape(en, sizeof en, name[0] ? name : id);
      o += (size_t)snprintf(out + o, cap - o, "%s{\"id\":\"%s\",\"name\":\"%s\",\"payloads\":%d}", first ? "" : ",", ei, en, count);
      first = 0;
    }
    closedir(d);
  }
  snprintf(out + o, cap - o, "]}");
  reply_json(fd, 200, out);
  free(out);
}

static void run_profile(int fd, const char *id) {
  char dir[256]; payload_dir(dir, sizeof dir);
  // "autoload" runs the payload folder's own autoload.txt now.
  char path[512];
  if (!strcmp(id, "autoload")) snprintf(path, sizeof path, "%s/autoload.txt", dir);
  else snprintf(path, sizeof path, "%s/%s.txt", PROFILES_DIR, id);
  char *text = read_file(path, 64 * 1024, 0);
  if (!text) { reply_error(fd, 404, "no such profile"); return; }
  size_t cap = 32 * 1024, o = 0;
  char *out = malloc(cap);
  if (!out) { free(text); reply_error(fd, 500, "out of memory"); return; }
  o += (size_t)snprintf(out + o, cap - o, "{\"results\":[");
  int first = 1, ok = 0, failed = 0;
  long waited = 0;
  char *save = 0;
  for (char *line = strtok_r(text, "\n", &save); line && o + 600 < cap; line = strtok_r(0, "\n", &save)) {
    while (*line == ' ' || *line == '\t') line++;
    line[strcspn(line, "\r")] = 0;
    if (!line[0] || line[0] == '#' || line[0] == '@') continue;
    if (line[0] == '!') {
      long ms = atol(line + 1);
      if (ms > 0 && ms <= 30000 && waited + ms <= 50000) { usleep((useconds_t)ms * 1000); waited += ms; }
      continue;
    }
    char err[200] = "", fp[512], en[300];
    int good = valid_payload_name(dir, line);
    if (!good) snprintf(err, sizeof err, "not a payload name");
    else if (!payload_path(dir, line, fp, sizeof fp)) { good = 0; snprintf(err, sizeof err, "no such payload"); }
    else if (is_lua(fp)) { good = 0; snprintf(err, sizeof err, "not an ELF payload"); }
    else good = !load_payload(fp, err, sizeof err);
    if (good) ok++; else failed++;
    json_escape(en, sizeof en, line);
    char ee[300]; json_escape(ee, sizeof ee, err);
    o += (size_t)snprintf(out + o, cap - o, "%s{\"name\":\"%s\",\"ok\":%s%s%s%s}", first ? "" : ",", en, good ? "true" : "false",
      good ? "" : ",\"error\":\"", good ? "" : ee, good ? "" : "\"");
    first = 0;
  }
  snprintf(out + o, cap - o, "],\"loaded\":%d,\"failed\":%d}", ok, failed);
  free(text);
  reply_json(fd, 200, out);
  free(out);
}


// ---------------------------------------------------------------- text buffer
typedef struct { char *p; size_t n, cap; int bad; } sbuf_t;
static void sb_add(sbuf_t *b, const char *s, size_t n) {
  if (b->bad) return;
  if (b->n + n + 1 > b->cap) {
    size_t cap = b->cap ? b->cap * 2 : 16384;
    while (cap < b->n + n + 1) cap *= 2;
    char *np = realloc(b->p, cap);
    if (!np) { b->bad = 1; return; }
    b->p = np; b->cap = cap;
  }
  memcpy(b->p + b->n, s, n); b->n += n; b->p[b->n] = 0;
}
static void sb_str(sbuf_t *b, const char *s) { sb_add(b, s, strlen(s)); }

// ---------------------------------------------------------------- safe boot
// Opt-in "J13 boot": autoload.txt holds only j13ps-agent.elf, and the agent
// loads the boot list itself, journaling each step in boot-state.txt. A boot
// that never reached "done" (the console hung or crashed while loading, or
// within SETTLE_SECONDS after) counts as unfinished; after SAFE_CRASHES
// unfinished boots in a row the agent skips the list (safe mode), keeps the
// payload that was loading as the suspect, and waits for the owner.
typedef struct { char phase[16]; int crashes; char current[128]; char suspect[128]; long at; } bootstate_t;
static bootstate_t g_boot;
static time_t g_settle_until = 0;

static void boot_read(bootstate_t *b) {
  memset(b, 0, sizeof *b);
  snprintf(b->phase, sizeof b->phase, "done");
  char *text = read_file(BOOTSTATE_PATH, 4096, 0);
  if (!text) return;
  char *save = 0;
  for (char *line = strtok_r(text, "\n", &save); line; line = strtok_r(0, "\n", &save)) {
    char *eq = strchr(line, '=');
    if (!eq) continue;
    *eq = 0; const char *v = eq + 1;
    if (!strcmp(line, "phase")) snprintf(b->phase, sizeof b->phase, "%.15s", v);
    else if (!strcmp(line, "crashes")) b->crashes = atoi(v);
    else if (!strcmp(line, "current")) snprintf(b->current, sizeof b->current, "%.127s", v);
    else if (!strcmp(line, "suspect")) snprintf(b->suspect, sizeof b->suspect, "%.127s", v);
    else if (!strcmp(line, "at")) b->at = atol(v);
  }
  free(text);
}

static void boot_write(const bootstate_t *b) {
  char text[600];
  int n = snprintf(text, sizeof text, "phase=%s\ncrashes=%d\ncurrent=%s\nsuspect=%s\nat=%ld\n",
                   b->phase, b->crashes, b->current, b->suspect, (long)time(0));
  mkdirs(HB_DIR);
  write_file_atomic(BOOTSTATE_PATH, text, (size_t)n, 0644);
}

static int safe_boot_profile(char *id, size_t cap) {
  char *text = read_file(SAFEBOOT_PATH, 128, 0);
  if (!text) return 0;
  text[strcspn(text, "\r\n ")] = 0;
  int ok = valid_profile_id(text) && strcmp(text, "autoload");
  if (ok) snprintf(id, cap, "%s", text);
  free(text);
  return ok;
}

static double uptime_seconds(void) {
  struct timespec ts;
  if (clock_gettime(CLOCK_MONOTONIC, &ts)) return 1e9;
  return (double)ts.tv_sec;
}

// Called once at agent start when the agent was started by the autoloader
// (not by the app): runs the J13 boot list with the journal.
static void safe_boot_run(void) {
  char id[40];
  if (!safe_boot_profile(id, sizeof id)) return;
  if (uptime_seconds() > BOOT_WINDOW_SECONDS) return;  // started by hand later, not at boot
  boot_read(&g_boot);
  char line[400];
  if (strcmp(g_boot.phase, "done") && strcmp(g_boot.phase, "safe")) {
    g_boot.crashes++;
    snprintf(g_boot.suspect, sizeof g_boot.suspect, "%s", g_boot.current);
  } else if (!strcmp(g_boot.phase, "done")) {
    g_boot.crashes = 0;
    g_boot.suspect[0] = 0;
  }
  if (!strcmp(g_boot.phase, "safe") || g_boot.crashes >= SAFE_CRASHES) {
    snprintf(g_boot.phase, sizeof g_boot.phase, "safe");
    boot_write(&g_boot);
    snprintf(line, sizeof line, "safe boot: boot list skipped after %d unfinished boots%s%.127s",
             g_boot.crashes, g_boot.suspect[0] ? "; last payload loading: " : "", g_boot.suspect);
    watch_event(line);
    return;
  }
  char dir[256], path[512];
  payload_dir(dir, sizeof dir);
  snprintf(path, sizeof path, "%s/%s.txt", PROFILES_DIR, id);
  char *text = read_file(path, 64 * 1024, 0);
  if (!text) { watch_event("safe boot: boot profile missing, nothing loaded"); return; }
  snprintf(g_boot.phase, sizeof g_boot.phase, "booting");
  g_boot.current[0] = 0;
  boot_write(&g_boot);
  long waited = 0;
  int ok = 0, failed = 0;
  char *save = 0;
  g_loader_wait = 30;   // the boot list may start before elfldr listens
  for (char *l = strtok_r(text, "\n", &save); l; l = strtok_r(0, "\n", &save)) {
    while (*l == ' ' || *l == '\t') l++;
    l[strcspn(l, "\r")] = 0;
    if (!l[0] || l[0] == '#' || l[0] == '@') continue;
    if (l[0] == '!') {
      long ms = atol(l + 1);
      if (ms > 0 && ms <= 30000 && waited + ms <= 50000) { usleep((useconds_t)ms * 1000); waited += ms; }
      continue;
    }
    char fp[700], err[200];
    if (is_agent_line(l)) continue;
    if (!payload_path(dir, l, fp, sizeof fp)) { failed++; snprintf(line, sizeof line, "safe boot: %.127s not found", l); watch_event(line); continue; }
    if (is_lua(fp)) continue;
    snprintf(g_boot.current, sizeof g_boot.current, "%.127s", l);
    boot_write(&g_boot);  // journaled BEFORE the load: a hang here names the suspect
    if (load_payload(fp, err, sizeof err)) { failed++; snprintf(line, sizeof line, "safe boot: %.127s failed: %.200s", l, err); watch_event(line); }
    else ok++;
  }
  free(text);
  g_loader_wait = 0;
  snprintf(g_boot.phase, sizeof g_boot.phase, "settling");
  boot_write(&g_boot);
  g_settle_until = time(0) + SETTLE_SECONDS;
  snprintf(line, sizeof line, "safe boot: loaded %d, failed %d", ok, failed);
  watch_event(line);
}

static void safe_boot_tick(void) {
  if (!g_settle_until || time(0) < g_settle_until) return;
  g_settle_until = 0;
  boot_read(&g_boot);
  if (!strcmp(g_boot.phase, "settling")) {
    snprintf(g_boot.phase, sizeof g_boot.phase, "done");
    g_boot.crashes = 0;
    g_boot.current[0] = 0;
    boot_write(&g_boot);
  }
}

static void safe_boot_status(int fd) {
  char id[40] = "", dir[256], path[520];
  int enabled = safe_boot_profile(id, sizeof id);
  boot_read(&g_boot);
  payload_dir(dir, sizeof dir);
  int agent_in_folder = payload_path(dir, agent_name(dir), path, sizeof path) && is_file(path);
  char eid[90], ep[40], es[300];
  json_escape(eid, sizeof eid, id); json_escape(ep, sizeof ep, g_boot.phase); json_escape(es, sizeof es, g_boot.suspect);
  char body[760];
  snprintf(body, sizeof body,
           "{\"enabled\":%s,\"profile\":\"%s\",\"phase\":\"%s\",\"crashes\":%d,\"suspect\":\"%s\",\"safeMode\":%s,\"agentInFolder\":%s,\"limit\":%d,\"layout\":\"%s\"}",
           enabled ? "true" : "false", eid, ep, g_boot.crashes, es, !strcmp(g_boot.phase, "safe") ? "true" : "false",
           agent_in_folder ? "true" : "false", SAFE_CRASHES, pldmgr_layout(dir) ? "pldmgr" : "flat");
  reply_json(fd, 200, body);
}

// The app's files are mounted at /mnt/sandbox/<TITLE>_000/app0 while it runs
// (TO VERIFY on the console). The app cannot copy a binary file itself (its
// FileSystem is text only), so the agent copies its own ELF into the payload
// folder, where the autoloader can start it.
#ifndef SANDBOX_ROOT
#define SANDBOX_ROOT "/mnt/sandbox"
#endif
static int copy_file(const char *from, const char *to) {
  int in = open(from, O_RDONLY);
  if (in < 0) return -1;
  char part[600]; snprintf(part, sizeof part, "%s.part", to);
  int out = open(part, O_WRONLY | O_CREAT | O_TRUNC, 0777);
  if (out < 0) { close(in); return -1; }
  char buf[65536]; ssize_t r; int ok = 1;
  while ((r = read(in, buf, sizeof buf)) > 0) if (write_all(out, buf, (size_t)r)) { ok = 0; break; }
  ok = ok && r == 0 && fsync(out) == 0;
  close(in); close(out);
  if (!ok || rename(part, to)) { unlink(part); return -1; }
  chmod(to, 0777);
  return 0;
}

// Payload Manager gets its own kind of entry: payloads/local/j13ps-agent/ with a meta.json.
static void write_local_meta(const char *folder, const char *file, const char *origin) {
  char mp[700], meta[600];
  snprintf(mp, sizeof mp, "%s/meta.json", folder);
  int n = snprintf(meta, sizeof meta, "{\n  \"schema\": 2,\n  \"kind\": \"local\",\n  \"filename\": \"%s\",\n  \"installed_at\": \"%ld\",\n  \"origin\": \"%s\"\n}\n",
                   file, (long)time(0), origin);
  write_file_atomic(mp, meta, (size_t)n, 0666);
}

static int install_self(const char *dir) {
  char to[600], folder[520];
  if (pldmgr_layout(dir)) {
    snprintf(folder, sizeof folder, "%s/payloads/%s", dir, AGENT_REF);
    mkdirs(folder);
    snprintf(to, sizeof to, "%s/%s", folder, AGENT_FILE);
  } else snprintf(to, sizeof to, "%s/%s", dir, AGENT_FILE);
  DIR *d = opendir(SANDBOX_ROOT);
  if (!d) return -1;
  struct dirent *e; int rc = -1;
  while (rc && (e = readdir(d))) {
    if (e->d_name[0] == '.') continue;
    char from[600]; struct stat st;
    snprintf(from, sizeof from, "%s/%s/app0/%s", SANDBOX_ROOT, e->d_name, AGENT_FILE);
    if (stat(from, &st) || !S_ISREG(st.st_mode)) continue;
    unsigned char head[4] = {0}; int f = open(from, O_RDONLY);
    if (f < 0) continue;
    ssize_t hn = read(f, head, 4); close(f);
    if (!elf_magic_ok(head, hn > 0 ? (size_t)hn : 0)) continue;
    rc = copy_file(from, to);
  }
  closedir(d);
  if (!rc && pldmgr_layout(dir)) write_local_meta(folder, AGENT_FILE, "j13ps");
  return rc;
}

// Turn J13 boot on. The boot list (autoload.txt or a profile) is split after its
// ELF loader line (elfldr): everything up to there stays in autoload.txt, since
// the agent itself loads through elfldr, followed by the agent; the rest becomes
// profile "j13-boot", which the agent loads with the journal. A list without an
// elfldr line keeps only the agent in autoload.txt (an autoloader that loads
// elfldr itself). Payload Manager always needs the elfldr line. The owner's own
// autoload.txt is kept once as autoload.txt.j13bak.
static int loader_line(const char *l) {
  char low[200]; snprintf(low, sizeof low, "%.199s", l); lower(low);
  return low[0] != '#' && low[0] != '!' && low[0] != '@' && strstr(low, "elfldr") != 0;
}

static void safe_boot_enable(int fd, const char *dir, const char *id) {
  char path[700], al[520], bak[530], prof[520];
  int pl = pldmgr_layout(dir);
  if (!(payload_path(dir, agent_name(dir), path, sizeof path) && is_file(path)) && install_self(dir)) {
    reply_error(fd, 409, "turn this on while the J13PS app is open on the PS5 (the agent copies j13ps-agent.elf from it into the payload folder)");
    return;
  }
  snprintf(al, sizeof al, "%s/autoload.txt", dir);
  snprintf(bak, sizeof bak, "%s.j13bak", al);
  char src[520];
  if (!strcmp(id, "autoload")) snprintf(src, sizeof src, "%s", al);
  else snprintf(src, sizeof src, "%s/%s.txt", PROFILES_DIR, id);
  char *list = read_file(src, 64 * 1024, 0);
  if (!list) { reply_error(fd, 404, "no such profile"); return; }
  char id_now[40];
  if (!strcmp(id, "autoload") && safe_boot_profile(id_now, sizeof id_now)) { free(list); reply_error(fd, 409, "J13 boot is already on"); return; }
  // Split after the last line of the leading part that loads elfldr.
  sbuf_t head = {0}, tail = {0};
  int split = 0, in_head = 1;
  for (char *l = list; *l;) {
    char *nl = strchr(l, '\n');
    size_t n = nl ? (size_t)(nl - l) : strlen(l);
    char line[300]; snprintf(line, sizeof line, "%.*s", (int)(n < 299 ? n : 299), l);
    line[strcspn(line, "\r")] = 0;
    char *t = line; while (*t == ' ' || *t == '\t') t++;
    if (!is_agent_line(t) && strncmp(t, "# J13 boot", 10)) {
      sbuf_t *b = in_head ? &head : &tail;
      sb_add(b, l, n); sb_str(b, "\n");
      if (in_head && loader_line(t)) { split = 1; in_head = 0; }
    }
    l = nl ? nl + 1 : l + n;
  }
  free(list);
  if (!split) {   // no elfldr line: the whole list is the agent's
    if (pl) { free(head.p); free(tail.p); reply_error(fd, 409, "the boot list must load elfldr: J13PS Agent loads payloads through it"); return; }
    sbuf_t t = tail; tail = head; head = t;
  }
  mkdirs(PROFILES_DIR);
  snprintf(prof, sizeof prof, "%s/j13-boot.txt", PROFILES_DIR);
  if (write_file_atomic(prof, tail.p ? tail.p : "", tail.n, 0644)) { free(head.p); free(tail.p); reply_error(fd, 500, "cannot save the boot list"); return; }
  if (!is_file(bak)) {  // keep the owner's own autoload.txt once
    size_t blen = 0; char *prev = read_file(al, 64 * 1024, &blen);
    if (prev) { write_file_atomic(bak, prev, blen, 0777); free(prev); }
  }
  sbuf_t out = {0};
  // Payload Manager's own parser is not known to take comment lines: none there.
  if (!pl) sb_str(&out, "# J13 boot: J13PS Agent loads the rest of the boot list (profile j13-boot) itself.\n");
  if (head.p) sb_add(&out, head.p, head.n);
  sb_str(&out, agent_name(dir)); sb_str(&out, "\n");
  free(head.p); free(tail.p);
  int rc = out.bad || write_file_atomic(al, out.p, out.n, 0777);
  free(out.p);
  if (rc) { reply_error(fd, 500, "cannot write autoload.txt"); return; }
  write_file_atomic(SAFEBOOT_PATH, "j13-boot\n", 9, 0644);
  memset(&g_boot, 0, sizeof g_boot);
  snprintf(g_boot.phase, sizeof g_boot.phase, "done");
  boot_write(&g_boot);
  reply_json(fd, 200, "{\"ok\":true,\"profile\":\"j13-boot\"}");
}

// Turn J13 boot off: autoload.txt keeps its leading part (minus the agent and
// the J13 note) and gets the rest of the boot list back, so the autoloader loads
// exactly what J13 boot was loading.
static void safe_boot_disable(int fd, const char *dir) {
  char id[40], prof[520], al[520];
  if (!safe_boot_profile(id, sizeof id)) { reply_json(fd, 200, "{\"ok\":true}"); return; }
  snprintf(prof, sizeof prof, "%s/%s.txt", PROFILES_DIR, id);
  snprintf(al, sizeof al, "%s/autoload.txt", dir);
  size_t len = 0;
  char *list = read_file(prof, 64 * 1024, &len);
  if (!list) { reply_error(fd, 500, "the boot list is missing; autoload.txt was left as it is"); return; }
  sbuf_t out = {0};
  char *cur = read_file(al, 64 * 1024, 0);
  for (char *l = cur; l && *l;) {
    char *nl = strchr(l, '\n');
    size_t n = nl ? (size_t)(nl - l) : strlen(l);
    char line[300]; snprintf(line, sizeof line, "%.*s", (int)(n < 299 ? n : 299), l);
    line[strcspn(line, "\r")] = 0;
    char *t = line; while (*t == ' ' || *t == '\t') t++;
    if (!is_agent_line(t) && strncmp(t, "# J13 boot", 10)) { sb_add(&out, l, n); sb_str(&out, "\n"); }
    l = nl ? nl + 1 : l + n;
  }
  free(cur);
  sb_add(&out, list, len);
  free(list);
  int rc = out.bad || write_file_atomic(al, out.p ? out.p : "", out.n, 0777);
  free(out.p);
  if (rc) { reply_error(fd, 500, "cannot write autoload.txt"); return; }
  unlink(SAFEBOOT_PATH);
  reply_json(fd, 200, "{\"ok\":true}");
}

// ---------------------------------------------------------------- rollback
// "<name>.old" is the copy an update kept. Rolling back swaps the two, so a second
// rollback returns to the newer file.
static int rollback(const char *dir, const char *name, char *err, size_t errcap) {
  char cur[700], old[720], tmp[730];
  if (!payload_path(dir, name, cur, sizeof cur)) { snprintf(err, errcap, "no such payload"); return 404; }
  snprintf(old, sizeof old, "%s.old", cur);
  snprintf(tmp, sizeof tmp, "%s.swap", cur);
  struct stat st;
  if (stat(old, &st)) { snprintf(err, errcap, "no previous version of %s", name); return 404; }
  if (!stat(cur, &st) && rename(cur, tmp)) { snprintf(err, errcap, "cannot move %s (%s)", name, strerror(errno)); return 500; }
  if (rename(old, cur)) { rename(tmp, cur); snprintf(err, errcap, "cannot restore %s.old (%s)", name, strerror(errno)); return 500; }
  rename(tmp, old);
  chmod(cur, 0777);
  return 200;
}

// ---------------------------------------------------------------- keep running (watchdog)
// watch.txt: one payload file name per line, optionally followed by " notify" (only
// record that it stopped) - otherwise the agent loads it again. A payload is reloaded
// only after it was seen running and then disappeared, at most 3 times an hour, and
// never after the user stopped it through the agent.
#define MAX_WATCH 32
typedef struct { char name[128]; int notify_only; int seen; int reloads; time_t window; } watch_t;
static watch_t g_watch[MAX_WATCH];
static int g_nwatch = 0;
static time_t g_watch_mtime = 0;
static char g_user_stopped[MAX_WATCH][128];
static int g_user_stopped_pid[MAX_WATCH];
static int g_nstopped = 0;

static void watch_event(const char *line) {
  char buf[300];
  time_t now = time(0);
  int n = snprintf(buf, sizeof buf, "%lld %s\n", (long long)now * 1000LL, line);
  int fd = open(WATCH_EVENTS_PATH, O_WRONLY | O_CREAT | O_APPEND, 0666);
  if (fd >= 0) { write_all(fd, buf, (size_t)n); close(fd); }
  struct stat st;
  if (!stat(WATCH_EVENTS_PATH, &st) && st.st_size > 64 * 1024) {   // keep the newest part
    size_t len = 0;
    char *all = read_file(WATCH_EVENTS_PATH, 128 * 1024, &len);
    if (all) { char *cut = strchr(all + len / 2, '\n'); if (cut) write_file_atomic(WATCH_EVENTS_PATH, cut + 1, strlen(cut + 1), 0666); free(all); }
  }
}

static void watch_reload_config(void) {
  struct stat st;
  if (stat(WATCH_PATH, &st)) { g_nwatch = 0; g_watch_mtime = 0; return; }
  if (st.st_mtime == g_watch_mtime) return;
  g_watch_mtime = st.st_mtime;
  char *text = read_file(WATCH_PATH, 16 * 1024, 0);
  watch_t next[MAX_WATCH]; int n = 0;
  if (text) {
    char *save = 0;
    for (char *line = strtok_r(text, "\n", &save); line && n < MAX_WATCH; line = strtok_r(0, "\n", &save)) {
      while (*line == ' ') line++;
      line[strcspn(line, "\r")] = 0;
      if (!line[0] || line[0] == '#') continue;
      char *flag = strstr(line, " notify");
      int notify_only = flag != 0;
      if (flag) *flag = 0;
      if (!valid_name(line) && !valid_ref(line)) continue;
      memset(&next[n], 0, sizeof next[n]);
      snprintf(next[n].name, sizeof next[n].name, "%s", line);
      next[n].notify_only = notify_only;
      for (int i = 0; i < g_nwatch; i++) if (!strcmp(g_watch[i].name, line)) { next[n].seen = g_watch[i].seen; next[n].reloads = g_watch[i].reloads; next[n].window = g_watch[i].window; }
      n++;
    }
    free(text);
  }
  memcpy(g_watch, next, sizeof next[0] * (size_t)n);
  g_nwatch = n;
}

// The stopped pid is kept with the mark: a killed process can still be listed
// for a moment (until it is reaped), and that must not count as "running again"
// - otherwise the mark was cleared and the watchdog reloaded what the user stopped.
static void user_stopped(const char *file, int pid) {
  for (int i = 0; i < g_nstopped; i++) if (!strcmp(g_user_stopped[i], file)) { g_user_stopped_pid[i] = pid; return; }
  if (g_nstopped < MAX_WATCH) { g_user_stopped_pid[g_nstopped] = pid; snprintf(g_user_stopped[g_nstopped++], 128, "%.127s", file); }
}

static void watch_tick(void) {
  watch_reload_config();
  if (!g_nwatch) return;
  char dir[256]; payload_dir(dir, sizeof dir);
  static proc_t procs[2048];
  int n = list_procs(procs, 2048), ne = 0;
  pentry_t *ents = payload_entries(dir, &ne);
  if (!ents) return;
  for (int w = 0; w < g_nwatch; w++) {
    int running = 0, running_pid = 0;
    for (int i = 0; i < n && !running; i++) {
      char file[256];
      if (payload_for(procs[i].name, ents, ne, file, sizeof file) && !strcmp(file, g_watch[w].name)) { running = 1; running_pid = procs[i].pid; }
    }
    if (running) {
      int lingering = 0;
      for (int i = 0; i < g_nstopped; i++) {
        if (strcmp(g_user_stopped[i], g_watch[w].name)) continue;
        if (g_user_stopped_pid[i] == running_pid) lingering = 1;          // the stopped process, not yet reaped
        else g_user_stopped[i][0] = 0;                                    // started again: watch it again
      }
      if (!lingering) g_watch[w].seen = 1;
      continue;
    }
    if (!g_watch[w].seen) continue;
    g_watch[w].seen = 0;
    int stopped_by_user = 0;
    for (int i = 0; i < g_nstopped; i++) if (!strcmp(g_user_stopped[i], g_watch[w].name)) stopped_by_user = 1;
    if (stopped_by_user) continue;
    char line[600];
    if (g_watch[w].notify_only) { snprintf(line, sizeof line, "stopped %.200s", g_watch[w].name); watch_event(line); continue; }
    time_t now = time(0);
    if (now - g_watch[w].window > 3600) { g_watch[w].window = now; g_watch[w].reloads = 0; }
    if (g_watch[w].reloads >= 3) { snprintf(line, sizeof line, "stopped %.200s (not reloaded: 3 reloads this hour)", g_watch[w].name); watch_event(line); continue; }
    g_watch[w].reloads++;
    char path[700], err[200];
    if (!payload_path(dir, g_watch[w].name, path, sizeof path)) snprintf(line, sizeof line, "stopped %.200s, reload failed: no such payload", g_watch[w].name);
    else if (load_payload(path, err, sizeof err)) snprintf(line, sizeof line, "stopped %.200s, reload failed: %.200s", g_watch[w].name, err);
    else snprintf(line, sizeof line, "stopped %.200s, reloaded", g_watch[w].name);
    watch_event(line);
  }
  free(ents);
}

// ---------------------------------------------------------------- game art for the Hub widgets
// The Welcome Hub loads images only from Welcome Hub Bridge (127.0.0.1:8098), flat in a
// widget's folder, .png up to 1 MB. /api/art copies a title's icon0.png (installed games:
// /user/appmeta/<id>/, homebrew: /data/homebrew/<id>/sce_sys/) into
// /data/wh-widgets/j13.nowplaying/art-<id>.png once, and answers its URL and name.
#ifndef APPMETA_ROOT
#define APPMETA_ROOT "/user/appmeta"
#endif
#define ART_DIR AGENT_ROOT "/wh-widgets/j13.nowplaying"
#define ART_MAX (1024 * 1024)
#define ART_KEEP 48

static int valid_title(const char *t) {
  if (strlen(t) != 9) return 0;
  for (int i = 0; i < 4; i++) if (t[i] < 'A' || t[i] > 'Z') return 0;
  for (int i = 4; i < 9; i++) if (t[i] < '0' || t[i] > '9') return 0;
  return 1;
}

// Keeps the newest ART_KEEP art files.
static void art_prune(void) {
  DIR *d = opendir(ART_DIR);
  if (!d) return;
  char names[256][24]; time_t when[256]; int n = 0;
  struct dirent *e;
  while ((e = readdir(d)) && n < 256) {
    if (strncmp(e->d_name, "art-", 4) || strlen(e->d_name) >= 24) continue;
    char p[300]; struct stat st;
    snprintf(p, sizeof p, "%s/%s", ART_DIR, e->d_name);
    if (stat(p, &st)) continue;
    snprintf(names[n], 24, "%s", e->d_name); when[n++] = st.st_mtime;
  }
  closedir(d);
  while (n > ART_KEEP) {
    int oldest = 0;
    for (int i = 1; i < n; i++) if (when[i] < when[oldest]) oldest = i;
    char p[300]; snprintf(p, sizeof p, "%s/%s", ART_DIR, names[oldest]); unlink(p);
    names[oldest][0] = 0; when[oldest] = when[n - 1]; memcpy(names[oldest], names[n - 1], 24); n--;
  }
}

static void game_art(int fd, const char *title) {
  if (!valid_title(title)) { reply_error(fd, 400, "missing or invalid ?title="); return; }
  char src[200] = "", meta[200] = "", dst[300], name[160] = "";
  const char *roots[2][2] = {{APPMETA_ROOT, ""}, {HOMEBREW_DIR, "/sce_sys"}};
  struct stat st;
  for (int i = 0; i < 2 && !src[0]; i++) {
    char p[200]; snprintf(p, sizeof p, "%s/%s%s/icon0.png", roots[i][0], title, roots[i][1]);
    if (!stat(p, &st) && S_ISREG(st.st_mode)) {
      snprintf(src, sizeof src, "%s", p);
      snprintf(meta, sizeof meta, "%s/%s%s/param.json", roots[i][0], title, roots[i][1]);
    }
  }
  if (!src[0]) { reply_error(fd, 404, "no icon0.png for this title"); return; }
  if (st.st_size <= 0 || st.st_size > ART_MAX) { reply_error(fd, 413, "the title's icon is over 1 MB"); return; }
  char *param = read_file(meta, 256 * 1024, 0);
  if (param) { title_name(param, name, sizeof name); free(param); }
  snprintf(dst, sizeof dst, "%s/art-%s.png", ART_DIR, title);
  struct stat ds;
  if (stat(dst, &ds) || ds.st_size != st.st_size) {
    mkdirs(ART_DIR);
    if (copy_file(src, dst)) { reply_error(fd, 500, "cannot copy the icon"); return; }
    art_prune();
  }
  char en[340], body[600];
  json_escape(en, sizeof en, name);
  snprintf(body, sizeof body, "{\"titleId\":\"%s\",\"name\":\"%s\",\"url\":\"http://127.0.0.1:8098/j13.nowplaying/art-%s.png\"}", title, en, title);
  reply_json(fd, 200, body);
}

// A title's name from param.json: English (en-US, then en-GB) when it has one, else the
// default language's, else the first titleName in the file.
static const char *json_key(const char *text, const char *quoted) {   // "key" followed by ':'
  for (const char *at = strstr(text, quoted); at; at = strstr(at + 1, quoted)) {
    const char *k = at + strlen(quoted);
    while (*k == ' ' || *k == '\t' || *k == '\r' || *k == '\n') k++;
    if (*k == ':') return at;
  }
  return 0;
}

static void title_name(const char *param, char *out, size_t cap) {
  static const char *langs[] = {"\"en-US\"", "\"en-GB\"", 0};
  out[0] = 0;
  for (int i = 0; langs[i] && !out[0]; i++) {
    const char *at = json_key(param, langs[i]);
    if (at) json_string_after(at, "titleName", out, cap);
  }
  if (!out[0]) {
    char def[16] = "", pat[24];
    if (json_string_after(param, "defaultLanguage", def, sizeof def) && def[0]) {
      snprintf(pat, sizeof pat, "\"%s\"", def);
      const char *at = json_key(param, pat);
      if (at) json_string_after(at, "titleName", out, cap);
    }
  }
  if (!out[0]) json_string_after(param, "titleName", out, cap);
}

// A number field ("key": 123) of a JSON text, or -1.
static long json_number_after(const char *text, const char *key) {
  char pat[64]; snprintf(pat, sizeof pat, "\"%s\"", key);
  const char *k = strstr(text, pat);
  if (!k) return -1;
  k += strlen(pat);
  while (*k == ' ' || *k == ':' || *k == '\t') k++;
  return (*k >= '0' && *k <= '9') ? atol(k) : -1;
}

// A real game: category 0 (apps such as YouTube are 65536 and up) built with Sony's SDK
// (homebrew packages carry sdkVersion 0x0000000000000000).
static int is_game(const char *param) {
  char sdk[32] = "";
  json_string_after(param, "sdkVersion", sdk, sizeof sdk);
  return json_number_after(param, "applicationCategoryType") == 0 && sdk[0] && strspn(sdk + 2, "0") != strlen(sdk + 2);
}

// Installed titles (game metadata in /user/appmeta), newest first: for the Hub widgets.
// all=0: games only (no apps, no homebrew).
static void list_games(int fd, int limit, int all) {
  typedef struct { char id[10]; char name[120]; time_t at; } game_t;
  static game_t games[400];
  int n = 0;
  DIR *d = opendir(APPMETA_ROOT);
  if (d) {
    struct dirent *e;
    while ((e = readdir(d)) && n < 400) {
      if (!valid_title(e->d_name) || !strncmp(e->d_name, "NPXS", 4)) continue;
      char p[300]; struct stat st;
      snprintf(p, sizeof p, "%s/%s/icon0.png", APPMETA_ROOT, e->d_name);
      if (stat(p, &st)) continue;                      // only titles with a cover
      snprintf(games[n].id, sizeof games[n].id, "%.9s", e->d_name);
      games[n].at = st.st_mtime; games[n].name[0] = 0;
      snprintf(p, sizeof p, "%s/%s/param.json", APPMETA_ROOT, e->d_name);
      char *param = read_file(p, 256 * 1024, 0);
      int keep = all || (param && is_game(param));
      if (param) { title_name(param, games[n].name, sizeof games[n].name); free(param); }
      if (keep) n++;
    }
    closedir(d);
  }
  for (int i = 1; i < n; i++) {                         // newest install first
    game_t g = games[i]; int j = i - 1;
    while (j >= 0 && games[j].at < g.at) { games[j + 1] = games[j]; j--; }
    games[j + 1] = g;
  }
  if (limit <= 0 || limit > n) limit = n;
  size_t cap = 64 * 1024, o = 0;
  char *out = malloc(cap);
  if (!out) { reply_error(fd, 500, "out of memory"); return; }
  o += (size_t)snprintf(out + o, cap - o, "{\"items\":[");
  for (int i = 0; i < limit && o + 400 < cap; i++) {
    char en[260]; json_escape(en, sizeof en, games[i].name);
    o += (size_t)snprintf(out + o, cap - o, "%s{\"titleId\":\"%s\",\"name\":\"%s\",\"at\":%lld}", i ? "," : "",
                          games[i].id, en, (long long)games[i].at * 1000LL);
  }
  snprintf(out + o, cap - o, "]}");
  reply_json(fd, 200, out);
  free(out);
}

// ---------------------------------------------------------------- Welcome Hub
// The Welcome Hub (NPXS40063) shows when its row in every tbl_iconinfo_<user>
// table of the shell's app.db has visible = 1 (what WelcomeHubActivator sets).
// Turning it on or off changes only that column, inside one transaction, after
// a backup made with SQLite's backup API (consistent while the shell has the
// database open): backups/app.db.j13-original once, app.db.before-wh each time.
#ifndef WH_APPDB
#define WH_APPDB "/system_data/priv/mms/app.db"
#endif
#define WH_TITLE "NPXS40063"
#define WH_BRIDGE_PORT 8098

static int wh_open(sqlite3 **db, int flags, char *err, size_t errcap) {
  if (sqlite3_open_v2(WH_APPDB, db, flags, 0) != SQLITE_OK) {
    snprintf(err, errcap, "cannot open app.db: %s", *db ? sqlite3_errmsg(*db) : "out of memory");
    sqlite3_close(*db); *db = 0;
    return -1;
  }
  sqlite3_busy_timeout(*db, 5000);
  return 0;
}

// The tbl_iconinfo_<user> tables (one per user on the console).
static int wh_tables(sqlite3 *db, char names[][64], int cap) {
  sqlite3_stmt *st = 0; int n = 0;
  if (sqlite3_prepare_v2(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'tbl_iconinfo_*' ORDER BY name", -1, &st, 0) != SQLITE_OK) return -1;
  while (sqlite3_step(st) == SQLITE_ROW && n < cap) {
    const char *t = (const char *)sqlite3_column_text(st, 0);
    if (t && strlen(t) < 64) snprintf(names[n++], 64, "%s", t);
  }
  sqlite3_finalize(st);
  return n;
}

// Counts users, rows for the hub and visible rows; *known: the hub's content row exists.
static int wh_count(sqlite3 *db, int *users, int *rows, int *visible, int *known) {
  char names[16][64];
  int n = wh_tables(db, names, 16);
  if (n < 0) return -1;
  *users = n; *rows = 0; *visible = 0; *known = 0;
  for (int i = 0; i < n; i++) {
    char *sql = sqlite3_mprintf("SELECT \"visible\" FROM \"%w\" WHERE \"titleId\" = '" WH_TITLE "'", names[i]);
    sqlite3_stmt *st = 0;
    if (sql && sqlite3_prepare_v2(db, sql, -1, &st, 0) == SQLITE_OK) {
      while (sqlite3_step(st) == SQLITE_ROW) { (*rows)++; if (sqlite3_column_int(st, 0) == 1) (*visible)++; }
    }
    sqlite3_finalize(st); sqlite3_free(sql);
  }
  sqlite3_stmt *st = 0;
  if (sqlite3_prepare_v2(db, "SELECT 1 FROM tbl_contentinfo WHERE titleId = '" WH_TITLE "'", -1, &st, 0) == SQLITE_OK && sqlite3_step(st) == SQLITE_ROW) *known = 1;
  sqlite3_finalize(st);
  return 0;
}

static int port_answers(int port) {
  int s = socket(AF_INET, SOCK_STREAM, 0);
  if (s < 0) return 0;
  struct sockaddr_in a; memset(&a, 0, sizeof a);
  a.sin_family = AF_INET; a.sin_port = htons((uint16_t)port); a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  int ok = !connect(s, (struct sockaddr *)&a, sizeof a);
  close(s);
  return ok;
}

static int wh_backup(sqlite3 *db, const char *path) {
  sqlite3 *out = 0;
  if (sqlite3_open(path, &out) != SQLITE_OK) { sqlite3_close(out); return -1; }
  sqlite3_backup *b = sqlite3_backup_init(out, "main", db, "main");
  int rc = b ? sqlite3_backup_step(b, -1) : SQLITE_ERROR;
  if (b) sqlite3_backup_finish(b);
  rc = (rc == SQLITE_DONE && sqlite3_errcode(out) == SQLITE_OK) ? 0 : -1;
  sqlite3_close(out);
  return rc;
}

static void welcome_hub_status(int fd) {
  sqlite3 *db = 0; char err[200];
  int users = 0, rows = 0, visible = 0, known = 0;
  int readable = !wh_open(&db, SQLITE_OPEN_READONLY, err, sizeof err) && !wh_count(db, &users, &rows, &visible, &known);
  sqlite3_close(db);
  struct stat st;
  char body[600];
  snprintf(body, sizeof body,
           "{\"readable\":%s,\"known\":%s,\"users\":%d,\"rows\":%d,\"visible\":%d,\"enabled\":%s,\"bridge\":%s,\"widgetsDir\":%s,\"backup\":%s}",
           readable ? "true" : "false", known ? "true" : "false", users, rows, visible,
           rows > 0 && visible == rows ? "true" : "false", port_answers(WH_BRIDGE_PORT) ? "true" : "false",
           !stat(AGENT_ROOT "/wh-widgets", &st) && S_ISDIR(st.st_mode) ? "true" : "false",
           !stat(HB_DIR "/backups/app.db.j13-original", &st) ? "true" : "false");
  reply_json(fd, 200, body);
}

static void welcome_hub_set(int fd, int on) {
  sqlite3 *db = 0; char err[300] = "";
  if (wh_open(&db, SQLITE_OPEN_READWRITE, err, sizeof err)) { reply_error(fd, 500, err); return; }
  int users = 0, rows = 0, visible = 0, known = 0;
  if (wh_count(db, &users, &rows, &visible, &known) || !rows || !known) {
    sqlite3_close(db);
    reply_error(fd, 409, "this console's app.db has no Welcome Hub entry (needs firmware 10.00+ and a System Feature Update)");
    return;
  }
  mkdirs(HB_DIR "/backups");
  struct stat st;
  if (stat(HB_DIR "/backups/app.db.j13-original", &st)) wh_backup(db, HB_DIR "/backups/app.db.j13-original");
  if (wh_backup(db, HB_DIR "/backups/app.db.before-wh")) { sqlite3_close(db); reply_error(fd, 500, "cannot back up app.db; nothing was changed"); return; }
  char names[16][64];
  int n = wh_tables(db, names, 16), failed = 0;
  if (sqlite3_exec(db, "BEGIN IMMEDIATE", 0, 0, 0) != SQLITE_OK) { sqlite3_close(db); reply_error(fd, 503, "app.db is busy; try again"); return; }
  for (int i = 0; i < n && !failed; i++) {
    char *sql = sqlite3_mprintf("UPDATE \"%w\" SET \"visible\" = %d WHERE \"titleId\" = '" WH_TITLE "'", names[i], on ? 1 : 0);
    failed = !sql || sqlite3_exec(db, sql, 0, 0, 0) != SQLITE_OK;
    sqlite3_free(sql);
  }
  if (failed) { snprintf(err, sizeof err, "update failed: %s", sqlite3_errmsg(db)); sqlite3_exec(db, "ROLLBACK", 0, 0, 0); sqlite3_close(db); reply_error(fd, 500, err); return; }
  if (sqlite3_exec(db, "COMMIT", 0, 0, 0) != SQLITE_OK) { sqlite3_exec(db, "ROLLBACK", 0, 0, 0); sqlite3_close(db); reply_error(fd, 503, "app.db is busy; nothing was changed"); return; }
  wh_count(db, &users, &rows, &visible, &known);
  sqlite3_close(db);
  int ok = on ? visible == rows : visible == 0;
  char line[120];
  snprintf(line, sizeof line, "welcome hub %s: %d of %d users visible", on ? "on" : "off", visible, rows);
  watch_event(line);
  char body[200];
  snprintf(body, sizeof body, "{\"ok\":%s,\"visible\":%d,\"rows\":%d,\"next\":\"%s\"}", ok ? "true" : "false", visible, rows,
           on ? "sign out and sign in again (or restart) to see the Welcome Hub" : "sign out and sign in again");
  reply_json(fd, ok ? 200 : 500, body);
}

// ---------------------------------------------------------------- request handling
typedef struct {
  char method[8];
  char path[256];
  char query[512];
  long length;
  char token[64];
  char *body;      // bytes already read past the headers
  size_t body_got;
} request_t;

// Reads a body of at most `max` bytes into memory (the part after the headers included).
static char *read_body(int fd, request_t *rq, size_t max, int *status) {
  if (rq->length < 0 || (size_t)rq->length > max) { *status = 413; return 0; }
  char *buf = malloc((size_t)rq->length + 1);
  if (!buf) { *status = 500; return 0; }
  size_t got = rq->body_got > (size_t)rq->length ? (size_t)rq->length : rq->body_got;
  memcpy(buf, rq->body, got);
  ssize_t r;
  while (got < (size_t)rq->length && (r = read(fd, buf + got, (size_t)rq->length - got)) > 0) got += (size_t)r;
  if (got < (size_t)rq->length) { free(buf); *status = 400; return 0; }
  buf[got] = 0;
  return buf;
}

// Flat folder: <dir>/<name>. Payload Manager: payloads/local/<name without
// extension>/<name> with a meta.json (repo folders belong to Payload Manager).
static void handle_upload(int fd, request_t *rq, const char *name) {
  if (rq->length <= 0 || rq->length > MAX_UPLOAD) { reply_error(fd, 413, "payload size must be 1 byte to 64 MB"); return; }
  char dir[256], path[700], part[720], folder[520] = "", ref[200] = "", prevfile[160] = "";
  payload_dir(dir, sizeof dir);
  int pl = pldmgr_layout(dir);
  if (pl) {
    char stem[160]; snprintf(stem, sizeof stem, "%s", name);
    char *dot = strrchr(stem, '.'); if (dot) *dot = 0;
    snprintf(ref, sizeof ref, "local/%s", stem);
    if (!valid_ref(ref)) { reply_error(fd, 400, "invalid payload name"); return; }
    snprintf(folder, sizeof folder, "%s/payloads/%s", dir, ref);
    mkdirs(folder);
    folder_payload(folder, prevfile, sizeof prevfile);
    snprintf(path, sizeof path, "%s/%s", folder, name);
  } else {
    mkdirs(dir);
    snprintf(path, sizeof path, "%s/%s", dir, name);
  }
  snprintf(part, sizeof part, "%s.part", path);
  int out = open(part, O_WRONLY | O_CREAT | O_TRUNC, 0777);
  if (out < 0) { reply_error(fd, 500, "cannot write to the payload folder"); return; }
  size_t got = rq->body_got > (size_t)rq->length ? (size_t)rq->length : rq->body_got;
  int ok = write_all(out, rq->body, got) == 0;
  char buf[65536]; ssize_t r;
  while (ok && got < (size_t)rq->length && (r = read(fd, buf, sizeof buf < (size_t)rq->length - got ? sizeof buf : (size_t)rq->length - got)) > 0) {
    ok = write_all(out, buf, (size_t)r) == 0;
    got += (size_t)r;
  }
  ok = ok && got == (size_t)rq->length && fsync(out) == 0;
  close(out);
  if (!ok) { unlink(part); reply_error(fd, 500, "upload incomplete"); return; }
  if (elf_name(name)) {
    unsigned char head[4] = {0}; size_t hn = 0;
    int chk = open(part, O_RDONLY);
    if (chk >= 0) { ssize_t r2 = read(chk, head, sizeof head); hn = r2 > 0 ? (size_t)r2 : 0; close(chk); }
    if (!elf_magic_ok(head, hn)) { unlink(part); reply_error(fd, 422, "not an ELF file (damaged download?)"); return; }
  }
  // An update keeps the replaced file once as "<name>.old" (one tap rolls back).
  // In a Payload Manager folder the replaced file may have had another name.
  char old[730], prevpath[700];
  snprintf(old, sizeof old, "%s.old", path);
  if (pl && prevfile[0] && strcmp(prevfile, name)) snprintf(prevpath, sizeof prevpath, "%s/%s", folder, prevfile);
  else snprintf(prevpath, sizeof prevpath, "%s", path);
  if (is_file(prevpath)) { unlink(old); rename(prevpath, old); }
  if (rename(part, path)) { unlink(part); reply_error(fd, 500, "upload incomplete"); return; }
  chmod(path, 0777);
  if (pl) write_local_meta(folder, name, "j13ps");
  char body[400], esc[300];
  json_escape(esc, sizeof esc, pl ? ref : name);
  snprintf(body, sizeof body, "{\"ok\":true,\"name\":\"%s\",\"size\":%ld}", esc, rq->length);
  reply_json(fd, 200, body);
}

// ---------------------------------------------------------------- backup / restore
// One text file with the owner's configuration (never the pairing PIN or
// tokens, never payload binaries):
//   J13PS-BACKUP 1
//   === autoload.txt          (sections: name, then each line prefixed by "|")
//   |!1000
//   |ftpsrv.elf
// Restore writes only whitelisted names, keeps the current state first as
// backups/pre-restore-<time>.txt, and reports payloads the lists name but the
// folder lacks (to reinstall from the store).

static void backup_section(sbuf_t *b, const char *name, const char *path) {
  size_t len = 0;
  char *text = read_file(path, 256 * 1024, &len);
  if (!text) return;
  sb_str(b, "=== "); sb_str(b, name); sb_str(b, "\n");
  char *line = text;
  while (line && *line) {
    char *nl = strchr(line, '\n');
    size_t ln = nl ? (size_t)(nl - line) : strlen(line);
    if (ln && line[ln - 1] == '\r') ln--;
    sb_str(b, "|"); sb_add(b, line, ln); sb_str(b, "\n");
    line = nl ? nl + 1 : 0;
  }
  free(text);
}

static char *backup_text(size_t *len) {
  char dir[256], path[600];
  payload_dir(dir, sizeof dir);
  sbuf_t b = {0};
  char head[120];
  snprintf(head, sizeof head, "J13PS-BACKUP 1\n# created %ld by J13PS Agent %s\n", (long)time(0), AGENT_VERSION);
  sb_str(&b, head);
  snprintf(path, sizeof path, "%s/autoload.txt", dir); backup_section(&b, "autoload.txt", path);
  snprintf(path, sizeof path, "%s/autoload.txt.j13bak", dir); backup_section(&b, "autoload.txt.j13bak", path);
  backup_section(&b, "pins.txt", PINS_PATH);
  backup_section(&b, "watch.txt", WATCH_PATH);
  backup_section(&b, "payload-versions.json", VERSIONS_PATH);
  backup_section(&b, "safe-boot.txt", SAFEBOOT_PATH);
  DIR *d = opendir(PROFILES_DIR);
  if (d) {
    struct dirent *e;
    while ((e = readdir(d))) {
      size_t n = strlen(e->d_name);
      if (n < 5 || n - 4 >= 40 || strcmp(e->d_name + n - 4, ".txt")) continue;
      char id[40]; memcpy(id, e->d_name, n - 4); id[n - 4] = 0;
      if (!valid_profile_id(id)) continue;
      char name[60]; snprintf(name, sizeof name, "profiles/%s.txt", id);
      snprintf(path, sizeof path, "%s/%s", PROFILES_DIR, e->d_name);
      backup_section(&b, name, path);
    }
    closedir(d);
  }
  if (b.bad) { free(b.p); return 0; }
  *len = b.n;
  return b.p;
}

// Where a section name may be written; 0 = not allowed.
static int restore_target(const char *name, const char *dir, char *out, size_t cap) {
  if (!strcmp(name, "autoload.txt") || !strcmp(name, "autoload.txt.j13bak")) { snprintf(out, cap, "%s/%s", dir, name); return 1; }
  if (!strcmp(name, "pins.txt")) { snprintf(out, cap, "%s", PINS_PATH); return 1; }
  if (!strcmp(name, "watch.txt")) { snprintf(out, cap, "%s", WATCH_PATH); return 1; }
  if (!strcmp(name, "payload-versions.json")) { snprintf(out, cap, "%s", VERSIONS_PATH); return 1; }
  if (!strcmp(name, "safe-boot.txt")) { snprintf(out, cap, "%s", SAFEBOOT_PATH); return 1; }
  if (!strncmp(name, "profiles/", 9)) {
    size_t n = strlen(name + 9);
    if (n < 5 || n - 4 >= 40 || strcmp(name + 9 + n - 4, ".txt")) return 0;
    char id[40]; memcpy(id, name + 9, n - 4); id[n - 4] = 0;
    if (!valid_profile_id(id)) return 0;
    snprintf(out, cap, "%s/%s.txt", PROFILES_DIR, id);
    return 1;
  }
  return 0;
}

static void handle_restore(int fd, request_t *rq) {
  int status = 0;
  char *body = read_body(fd, rq, 1024 * 1024, &status);
  if (!body) { reply_error(fd, status, "backup too large or incomplete"); return; }
  if (strncmp(body, "J13PS-BACKUP 1\n", 15)) { free(body); reply_error(fd, 400, "not a J13PS backup"); return; }
  char dir[256]; payload_dir(dir, sizeof dir);
  // Keep the current state first.
  size_t blen = 0; char *cur = backup_text(&blen);
  if (cur) {
    char bp[200]; mkdirs(HB_DIR "/backups");
    snprintf(bp, sizeof bp, HB_DIR "/backups/pre-restore-%ld.txt", (long)time(0));
    write_file_atomic(bp, cur, blen, 0644);
    free(cur);
  }
  mkdirs(PROFILES_DIR); mkdirs(dir);
  int restored = 0, skipped = 0;
  sbuf_t content = {0};
  char target[600] = "";
  int have = 0;
  char *save = 0;
  // A trailing sentinel flushes the last section.
  for (char *line = strtok_r(body + 15, "\n", &save);; line = strtok_r(0, "\n", &save)) {
    int header = line && !strncmp(line, "=== ", 4);
    if (!line || header) {
      if (have) {
        if (!content.bad && !write_file_atomic(target, content.p ? content.p : "", content.n, strstr(target, "autoload") ? 0777 : 0644)) restored++;
        else skipped++;
      }
      free(content.p); memset(&content, 0, sizeof content);
      have = 0;
      if (!line) break;
      have = restore_target(line + 4, dir, target, sizeof target);
      if (!have) skipped++;
      continue;
    }
    if (have && line[0] == '|') { sb_add(&content, line + 1, strlen(line + 1)); sb_str(&content, "\n"); }
  }
  free(body);
  watch_reload_config();
  // Payloads named by autoload.txt and the profiles that the folder lacks.
  char out[8192]; size_t o = 0; int first = 1;
  o += (size_t)snprintf(out + o, sizeof out - o, "{\"ok\":true,\"restored\":%d,\"skipped\":%d,\"missingPayloads\":[", restored, skipped);
  const char *lists[2] = {0, 0};
  char alpath[600]; snprintf(alpath, sizeof alpath, "%s/autoload.txt", dir);
  char jbpath[600]; snprintf(jbpath, sizeof jbpath, "%s/j13-boot.txt", PROFILES_DIR);
  lists[0] = alpath; lists[1] = jbpath;
  char seen[64][128]; int nseen = 0;
  for (int k = 0; k < 2; k++) {
    char *text = read_file(lists[k], 64 * 1024, 0);
    if (!text) continue;
    char *sv = 0;
    for (char *l = strtok_r(text, "\n", &sv); l; l = strtok_r(0, "\n", &sv)) {
      while (*l == ' ' || *l == '\t') l++;
      l[strcspn(l, "\r")] = 0;
      if (!l[0] || l[0] == '#' || l[0] == '@' || l[0] == '!' || !valid_payload_name(dir, l) || is_agent_line(l)) continue;
      char fp[800];
      if (payload_path(dir, l, fp, sizeof fp) && is_file(fp)) continue;
      int dup = 0; for (int i = 0; i < nseen; i++) if (!strcmp(seen[i], l)) dup = 1;
      if (dup || nseen >= 64 || o + 300 > sizeof out) continue;
      snprintf(seen[nseen++], 128, "%.127s", l);
      char esc[300]; json_escape(esc, sizeof esc, l);
      o += (size_t)snprintf(out + o, sizeof out - o, "%s\"%s\"", first ? "" : ",", esc);
      first = 0;
    }
    free(text);
  }
  snprintf(out + o, sizeof out - o, "]}");
  reply_json(fd, 200, out);
}

static void handle(int fd, int local) {
  struct timeval rt = {30, 0};
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &rt, sizeof rt);
  setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &rt, sizeof rt);
  static char req[16384];
  size_t got = 0; ssize_t r; char *hdr_end = 0;
  while (got + 1 < sizeof req && (r = read(fd, req + got, sizeof req - 1 - got)) > 0) {
    got += (size_t)r; req[got] = 0;
    if ((hdr_end = strstr(req, "\r\n\r\n"))) break;
  }
  if (!hdr_end) { reply_error(fd, 400, "bad request"); return; }
  *hdr_end = 0;
  request_t rq; memset(&rq, 0, sizeof rq);
  rq.body = hdr_end + 4;
  rq.body_got = got - (size_t)(rq.body - req);
  char target[800] = "";
  if (sscanf(req, "%7s %799s", rq.method, target) != 2) { reply_error(fd, 400, "bad request line"); return; }
  char *q = strchr(target, '?');
  if (q) { *q = 0; snprintf(rq.query, sizeof rq.query, "%s", q + 1); }
  snprintf(rq.path, sizeof rq.path, "%s", target);
  for (char *line = strstr(req, "\r\n"); line; line = strstr(line + 2, "\r\n")) {
    char *h = line + 2;
    if (!strncasecmp(h, "Content-Length:", 15)) rq.length = atol(h + 15);
    else if (!strncasecmp(h, "Authorization:", 14)) {
      char *v = h + 14; while (*v == ' ') v++;
      if (!strncasecmp(v, "Bearer ", 7)) { v += 7; size_t n = strcspn(v, "\r\n "); if (n < sizeof rq.token) { memcpy(rq.token, v, n); rq.token[n] = 0; } }
    }
  }

  int authorized = local || (rq.token[0] && token_known(rq.token));
  char dir[256]; payload_dir(dir, sizeof dir);

  if (!strcmp(rq.path, "/api/info")) {
    char body[700], esc[300], fw[32] = "", efw[64];
    json_escape(esc, sizeof esc, dir);
    char *device = read_file(HB_DIR "/device.json", 4096, 0);   // written by the J13PS app: {"firmware":"13.60"}
    if (device) { json_string_after(device, "firmware", fw, sizeof fw); free(device); }
    json_escape(efw, sizeof efw, fw);
    snprintf(body, sizeof body, "{\"app\":\"j13ps-agent\",\"version\":\"%s\",\"port\":%d,\"address\":\"%s\",\"dir\":\"%s\",\"layout\":\"%s\",\"firmware\":\"%s\",\"paired\":%s,\"local\":%s}",
      AGENT_VERSION, g_port, g_ip, esc, pldmgr_layout(dir) ? "pldmgr" : "flat", efw, authorized ? "true" : "false", local ? "true" : "false");
    reply_json(fd, 200, body);
    return;
  }

  if (!strcmp(rq.path, "/api/pair") && !strcmp(rq.method, "POST")) {
    int status = 0;
    char *body = read_body(fd, &rq, 4096, &status);
    if (!body) { reply_error(fd, status, "bad pairing request"); return; }
    if (g_bad_pins >= 5) { free(body); reply_error(fd, 429, "too many wrong PINs; restart the agent in J13PS > Settings"); return; }
    char digits[16] = ""; size_t n = 0;
    for (char *p = body; *p && n < sizeof digits - 1; p++) if (*p >= '0' && *p <= '9') digits[n++] = *p;
    digits[n] = 0;
    free(body);
    if (strcmp(digits, g_pin)) { g_bad_pins++; reply_error(fd, 403, "wrong PIN"); return; }
    char token[33];
    if (new_token(token)) { reply_error(fd, 500, "cannot save the pairing"); return; }
    char out[96]; snprintf(out, sizeof out, "{\"token\":\"%s\"}", token);
    reply_json(fd, 200, out);
    return;
  }

  if (!authorized) { reply_error(fd, 401, "pair this device first (PIN in J13PS > Settings)"); return; }

  // The console's own app may restart the agent (new PIN, pairing lock cleared).
  if (!strcmp(rq.path, "/api/quit") && !strcmp(rq.method, "POST")) {
    if (!local) { reply_error(fd, 403, "only the console can restart the agent"); return; }
    reply_json(fd, 200, "{\"ok\":true}");
    close(fd);
    exit(0);
  }

  if (!strcmp(rq.path, "/api/payloads")) {
    if (!strcmp(rq.method, "GET")) { list_payloads(fd); return; }
    char name[160];
    if (!query_param(rq.query, "name", name, sizeof name)) { reply_error(fd, 400, "missing or invalid ?name="); return; }
    // Uploads are named by file; everything else by payload name.
    if (!strcmp(rq.method, "PUT")) {
      if (!valid_name(name)) { reply_error(fd, 400, "missing or invalid ?name="); return; }
      handle_upload(fd, &rq, name); return;
    }
    if (!strcmp(rq.method, "DELETE")) {
      if (!valid_payload_name(dir, name)) { reply_error(fd, 400, "missing or invalid ?name="); return; }
      // The boot chain is never deleted from here (elfldr, kstuff, the agent itself).
      char lname[160]; snprintf(lname, sizeof lname, "%s", name); lower(lname);
      if (strstr(lname, "elfldr") || strstr(lname, "kstuff") || strstr(lname, "j13ps-agent")) { reply_error(fd, 403, "elfldr, kstuff and the agent are not deleted from here"); return; }
      char path[700];
      if (!payload_path(dir, name, path, sizeof path) || unlink(path)) { reply_error(fd, 404, "no such payload"); return; }
      if (pldmgr_layout(dir)) {   // the folder's own files, then the folder if nothing else is left
        char f[720], folder[600];
        snprintf(f, sizeof f, "%s.old", path); unlink(f);
        snprintf(folder, sizeof folder, "%s/payloads/%s", dir, name);
        snprintf(f, sizeof f, "%s/meta.json", folder); unlink(f);
        rmdir(folder);
      }
      reply_json(fd, 200, "{\"ok\":true}");
      return;
    }
  }

  if (!strcmp(rq.path, "/api/load") && !strcmp(rq.method, "POST")) {
    char name[160], path[700], err[200];
    if (!query_param(rq.query, "name", name, sizeof name) || !valid_payload_name(dir, name)) { reply_error(fd, 400, "missing or invalid ?name="); return; }
    if (!payload_path(dir, name, path, sizeof path)) { reply_error(fd, 404, "no such payload"); return; }
    if (is_lua(path)) { reply_error(fd, 400, "Lua payloads load through the Lua loader, not the ELF loader"); return; }
    if (load_payload(path, err, sizeof err)) { reply_error(fd, 502, err); return; }
    reply_json(fd, 200, "{\"ok\":true}");
    return;
  }

  if (!strcmp(rq.path, "/api/running") && !strcmp(rq.method, "GET")) { list_running(fd); return; }

  if (!strcmp(rq.path, "/api/stop") && !strcmp(rq.method, "POST")) {
    char pidtext[16], err[200];
    if (!query_param(rq.query, "pid", pidtext, sizeof pidtext) || atoi(pidtext) <= 1) { reply_error(fd, 400, "missing ?pid="); return; }
    int status = stop_payload(atoi(pidtext), err, sizeof err);
    if (status != 200) { reply_error(fd, status, err); return; }
    reply_json(fd, 200, "{\"ok\":true}");
    return;
  }

  if (!strcmp(rq.path, "/api/homebrew") && !strcmp(rq.method, "GET")) { list_homebrew(fd); return; }

  if (!strcmp(rq.path, "/api/profiles") && !strcmp(rq.method, "GET")) { list_profiles(fd); return; }

  if (!strcmp(rq.path, "/api/boot") && !strcmp(rq.method, "POST")) {
    char id[40];
    if (!query_param(rq.query, "profile", id, sizeof id) || !valid_profile_id(id)) { reply_error(fd, 400, "missing or invalid ?profile="); return; }
    run_profile(fd, id);
    return;
  }

  if (!strcmp(rq.path, "/api/backup") && !strcmp(rq.method, "GET")) {
    size_t len = 0; char *text = backup_text(&len);
    if (!text) { reply_error(fd, 500, "cannot build the backup"); return; }
    reply(fd, 200, "text/plain; charset=utf-8", text, len);
    free(text);
    return;
  }
  if (!strcmp(rq.path, "/api/restore") && !strcmp(rq.method, "POST")) { handle_restore(fd, &rq); return; }

  if (!strcmp(rq.path, "/api/games") && !strcmp(rq.method, "GET")) {
    char lim[8] = "", all[8] = "";
    query_param(rq.query, "limit", lim, sizeof lim);
    query_param(rq.query, "all", all, sizeof all);
    list_games(fd, atoi(lim), all[0] == '1');
    return;
  }

  if (!strcmp(rq.path, "/api/art") && !strcmp(rq.method, "GET")) {
    char title[16] = "";
    query_param(rq.query, "title", title, sizeof title);
    game_art(fd, title);
    return;
  }

  if (!strcmp(rq.path, "/api/welcome-hub")) {
    if (!strcmp(rq.method, "GET")) { welcome_hub_status(fd); return; }
    if (!strcmp(rq.method, "POST")) { welcome_hub_set(fd, 1); return; }
    if (!strcmp(rq.method, "DELETE")) { welcome_hub_set(fd, 0); return; }
  }

  if (!strcmp(rq.path, "/api/safe-boot")) {
    if (!strcmp(rq.method, "GET")) { safe_boot_status(fd); return; }
    if (!strcmp(rq.method, "DELETE")) { safe_boot_disable(fd, dir); return; }
    if (!strcmp(rq.method, "POST")) {
      char id[40] = "autoload";
      query_param(rq.query, "profile", id, sizeof id);
      if (!valid_profile_id(id)) { reply_error(fd, 400, "invalid ?profile="); return; }
      safe_boot_enable(fd, dir, id);
      return;
    }
  }
  // Leave safe mode: the next boot runs the list again.
  if (!strcmp(rq.path, "/api/safe-boot/reset") && !strcmp(rq.method, "POST")) {
    boot_read(&g_boot);
    snprintf(g_boot.phase, sizeof g_boot.phase, "done");
    g_boot.crashes = 0; g_boot.current[0] = 0; g_boot.suspect[0] = 0;
    boot_write(&g_boot);
    watch_event("safe boot: reset by the owner");
    reply_json(fd, 200, "{\"ok\":true}");
    return;
  }

  if (!strcmp(rq.path, "/api/rollback") && !strcmp(rq.method, "POST")) {
    char name[160], err[200];
    if (!query_param(rq.query, "name", name, sizeof name) || !valid_payload_name(dir, name)) { reply_error(fd, 400, "missing or invalid ?name="); return; }
    int status = rollback(dir, name, err, sizeof err);
    if (status != 200) { reply_error(fd, status, err); return; }
    reply_json(fd, 200, "{\"ok\":true}");
    return;
  }

  // Make a profile the boot set: autoload.txt becomes the profile (the old one is kept as autoload.txt.bak).
  if (!strcmp(rq.path, "/api/apply") && !strcmp(rq.method, "POST")) {
    char id[40], src[512], dst[512], bak[520];
    if (!query_param(rq.query, "profile", id, sizeof id) || !valid_profile_id(id) || !strcmp(id, "autoload")) { reply_error(fd, 400, "missing or invalid ?profile="); return; }
    // j13-boot is only the part of the boot list after elfldr: as the whole autoload.txt the console would not boot it.
    if (!strcmp(id, "j13-boot")) { reply_error(fd, 409, "j13-boot is J13 boot's own list; turn J13 boot off instead"); return; }
    snprintf(src, sizeof src, "%s/%s.txt", PROFILES_DIR, id);
    size_t len = 0;
    char *text = read_file(src, 64 * 1024, &len);
    if (!text) { reply_error(fd, 404, "no such profile"); return; }
    snprintf(dst, sizeof dst, "%s/autoload.txt", dir);
    snprintf(bak, sizeof bak, "%s.bak", dst);
    size_t blen = 0;
    char *prev = read_file(dst, 64 * 1024, &blen);
    if (prev) { write_file_atomic(bak, prev, blen, 0777); free(prev); }
    mkdirs(dir);
    int rc = write_file_atomic(dst, text, len, 0777);
    free(text);
    if (rc) { reply_error(fd, 500, "cannot write autoload.txt"); return; }
    reply_json(fd, 200, "{\"ok\":true}");
    return;
  }

  // The pairing PIN, for the J13 widgets and the app on the console only.
  if (!strcmp(rq.path, "/api/pin") && !strcmp(rq.method, "GET")) {
    if (!local) { reply_error(fd, 403, "the PIN is shown on the console only"); return; }
    char body[160];
    snprintf(body, sizeof body, "{\"pin\":\"%s\",\"address\":\"%s\",\"port\":%d}", g_pin, g_ip, g_port);
    reply_json(fd, 200, body);
    return;
  }

  // Plain-text files shared with the apps: autoload.txt and payload-versions.json.
  const char *file = 0; char apath[512]; int is_json = 0;
  if (!strcmp(rq.path, "/api/autoload")) { snprintf(apath, sizeof apath, "%s/autoload.txt", dir); file = apath; }
  else if (!strcmp(rq.path, "/api/versions")) { file = VERSIONS_PATH; is_json = 1; }
  else if (!strcmp(rq.path, "/api/updates")) { file = UPDATES_PATH; is_json = 1; }
  else if (!strcmp(rq.path, "/api/watch")) file = WATCH_PATH;
  else if (!strcmp(rq.path, "/api/watch-events")) file = WATCH_EVENTS_PATH;
  else if (!strcmp(rq.path, "/api/pins")) file = PINS_PATH;
  else if (!strcmp(rq.path, "/api/profile")) {
    char id[40];
    if (!query_param(rq.query, "id", id, sizeof id) || !valid_profile_id(id)) { reply_error(fd, 400, "missing or invalid ?id="); return; }
    if (!strcmp(rq.method, "DELETE")) {
      snprintf(apath, sizeof apath, "%s/%s.txt", PROFILES_DIR, id);
      if (unlink(apath)) { reply_error(fd, 404, "no such profile"); return; }
      reply_json(fd, 200, "{\"ok\":true}");
      return;
    }
    snprintf(apath, sizeof apath, "%s/%s.txt", PROFILES_DIR, id); file = apath;
  }
  if (file) {
    const char *type = is_json ? "application/json" : "text/plain; charset=utf-8";
    if (!strcmp(rq.method, "GET")) {
      size_t len = 0;
      char *text = read_file(file, MAX_TEXT, &len);
      if (!text) { reply(fd, 200, type, is_json ? "{}" : "", is_json ? 2 : 0); return; }
      reply(fd, 200, type, text, len);
      free(text);
      return;
    }
    if (!strcmp(rq.method, "PUT")) {
      int status = 0;
      char *text = read_body(fd, &rq, MAX_TEXT, &status);
      if (!text) { reply_error(fd, status, "text too large or incomplete"); return; }
      char parent[512]; snprintf(parent, sizeof parent, "%s", file);
      char *slash = strrchr(parent, '/'); if (slash) *slash = 0;
      mkdirs(parent);
      int rc = write_file_atomic(file, text, (size_t)rq.length, 0777);
      free(text);
      if (rc) { reply_error(fd, 500, "cannot write the file"); return; }
      reply_json(fd, 200, "{\"ok\":true}");
      return;
    }
  }

  reply_error(fd, 404, "unknown endpoint");
}

// The address phones on the LAN reach: the source address of a route to the Internet.
static void find_ip(void) {
  int probe = socket(AF_INET, SOCK_DGRAM, 0);
  if (probe < 0) return;
  struct sockaddr_in d; memset(&d, 0, sizeof d);
  d.sin_family = AF_INET; d.sin_port = htons(53); d.sin_addr.s_addr = htonl(0x01010101);
  struct sockaddr_in me; socklen_t ml = sizeof me;
  if (!connect(probe, (struct sockaddr *)&d, sizeof d) && !getsockname(probe, (struct sockaddr *)&me, &ml)) inet_ntop(AF_INET, &me.sin_addr, g_ip, sizeof g_ip);
  close(probe);
}

int main(void) {
  signal(SIGPIPE, SIG_IGN);
  // Request lines from the app ("AGENT1", port) when started through the installer path.
  char magic[16] = "", portline[16] = "";
  int from_app = read_line_fd(STDIN_FILENO, magic, sizeof magic, 1) && !strcmp(magic, "AGENT1");
  if (from_app && read_line_fd(STDIN_FILENO, portline, sizeof portline, 1)) {
    int p = atoi(portline);
    if (p > 1024 && p < 65536) g_port = p;
  }

  int srv = socket(AF_INET, SOCK_STREAM, 0);
  int one = 1;
  setsockopt(srv, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
  struct sockaddr_in a; memset(&a, 0, sizeof a);
  a.sin_family = AF_INET; a.sin_port = htons((uint16_t)g_port); a.sin_addr.s_addr = htonl(INADDR_ANY);
  if (srv < 0 || bind(srv, (struct sockaddr *)&a, sizeof a) || listen(srv, 8)) {
    // Most likely an agent is already running: that is success for the app.
    say(errno == EADDRINUSE ? "started agent already running\nok\n" : "fail 00000000 the agent cannot listen on its port\n");
    return errno == EADDRINUSE ? 0 : 1;
  }

  mkdirs(HB_DIR);
  snprintf(g_pin, sizeof g_pin, "%06u", rnd(1000000));
  write_file_atomic(PIN_PATH, g_pin, strlen(g_pin), 0644);
  find_ip();

  char line[160];
  snprintf(line, sizeof line, "started agent http://%s:%d\nok\n", g_ip, g_port);
  say(line);
  // Detach from the loader connection: the app's install task ends here.
  int null = open("/dev/null", O_RDWR);
  if (null >= 0) { dup2(null, STDIN_FILENO); dup2(null, STDOUT_FILENO); dup2(null, STDERR_FILENO); if (null > 2) close(null); }

  // J13 boot (opt-in): only when the autoloader started the agent at boot.
  if (!from_app) safe_boot_run();

  time_t last_watch = 0;
  for (;;) {
    time_t now = time(0);
    if (now - last_watch >= WATCH_SECONDS) { last_watch = now; watch_tick(); safe_boot_tick(); }
    fd_set rs; FD_ZERO(&rs); FD_SET(srv, &rs);
    struct timeval tv = {WATCH_SECONDS, 0};
    if (select(srv + 1, &rs, 0, 0, &tv) <= 0) continue;
    struct sockaddr_in peer; socklen_t pl = sizeof peer;
    int c = accept(srv, (struct sockaddr *)&peer, &pl);
    if (c < 0) { if (errno == EINTR) continue; usleep(100000); continue; }
    int local = peer.sin_addr.s_addr == htonl(INADDR_LOOPBACK);
    handle(c, local);
    close(c);
  }
}
