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
#define AGENT_VERSION "0.3.0"
#define DEFAULT_PORT 8891
#define HB_DIR AGENT_ROOT "/j13ps-hb"
#define DEFAULT_PAYLOAD_DIR AGENT_ROOT "/ps5_autoloader"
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
static void user_stopped(const char *file);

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
static void payload_dir(char *out, size_t cap) {
  snprintf(out, cap, "%s", DEFAULT_PAYLOAD_DIR);
  char *state = read_file(STATE_PATH, 1 << 20, 0);
  if (!state) return;
  char *k = strstr(state, "\"payloadDir\":\"");
  if (k) {
    k += 14;
    char *end = strchr(k, '"');
    if (end && end - k > 1 && (size_t)(end - k) < cap && k[0] == '/' && !memmem(k, (size_t)(end - k), "..", 2)) {
      memcpy(out, k, (size_t)(end - k)); out[end - k] = 0;
    }
  }
  free(state);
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
    status == 429 ? "Too Many Requests" : status == 502 ? "Bad Gateway" : "Internal Server Error";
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
static int load_payload(const char *path, char *err, size_t errcap) {
  int file = open(path, O_RDONLY);
  if (file < 0) { snprintf(err, errcap, "cannot open %s", path); return -1; }
  int s = socket(AF_INET, SOCK_STREAM, 0);
  struct sockaddr_in a; memset(&a, 0, sizeof a);
  a.sin_family = AF_INET; a.sin_port = htons(LOADER_PORT); a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  if (s < 0 || connect(s, (struct sockaddr *)&a, sizeof a)) {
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
  size_t cap = 256 * 1024, o = 0;
  char *out = malloc(cap);
  if (!out) { reply_error(fd, 500, "out of memory"); return; }
  char esc[600];
  json_escape(esc, sizeof esc, dir);
  o += (size_t)snprintf(out + o, cap - o, "{\"dir\":\"%s\",\"items\":[", esc);
  DIR *d = opendir(dir);
  int first = 1;
  if (d) {
    struct dirent *e;
    while ((e = readdir(d)) && o + 1024 < cap) {
      if (!valid_name(e->d_name)) continue;
      char path[512]; struct stat st;
      snprintf(path, sizeof path, "%s/%s", dir, e->d_name);
      if (stat(path, &st) || !S_ISREG(st.st_mode)) continue;
      json_escape(esc, sizeof esc, e->d_name);
      char oldp[600]; struct stat ost;
      snprintf(oldp, sizeof oldp, "%s.old", path);
      int has_old = !stat(oldp, &ost) && S_ISREG(ost.st_mode);
      o += (size_t)snprintf(out + o, cap - o, "%s{\"name\":\"%s\",\"size\":%lld,\"mtime\":%lld,\"hasOld\":%s}", first ? "" : ",", esc,
        (long long)st.st_size, (long long)st.st_mtime * 1000LL, has_old ? "true" : "false");
      first = 0;
    }
    closedir(d);
  }
  snprintf(out + o, cap - o, "]}");
  reply_json(fd, 200, out);
  free(out);
}


// ---------------------------------------------------------------- running payloads
// A process counts as a payload only when its name matches a payload file in
// the payload folder (by file name or by name without the extension; process
// names are cut at 19 characters). System processes, the ELF loader and the
// agent itself never count, so "Stop" can only ever end a payload.
typedef struct { int pid; char name[64]; long long rss_kb; } proc_t;

static void lower(char *s) { for (; *s; s++) *s = (char)tolower((unsigned char)*s); }

static int protected_name(const char *lname) {
  static const char *keep[] = {"elfldr", "j13ps-agent", "kernel", "init", "idle", "mini-syscore", "shellui", "shellcore", "syscore", 0};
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
  int count = (int)(len / sizeof *kp);
  for (int i = 0; i < count && n < cap; i++) {
    if (kp[i].ki_pid <= 1) continue;
    out[n].pid = kp[i].ki_pid;
    snprintf(out[n].name, sizeof out[n].name, "%s", kp[i].ki_comm);
    out[n].rss_kb = (long long)kp[i].ki_rssize * (getpagesize() / 1024);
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

// The payload file a process name belongs to, or 0.
static int payload_for(const char *procname, const char *dir, char *file, size_t cap) {
  char lname[64];
  snprintf(lname, sizeof lname, "%s", procname);
  lower(lname);
  if (!lname[0] || protected_name(lname)) return 0;
  DIR *d = opendir(dir);
  if (!d) return 0;
  struct dirent *e;
  int found = 0;
  while (!found && (e = readdir(d))) {
    if (!valid_name(e->d_name)) continue;
    char lfile[256], stem[256];
    snprintf(lfile, sizeof lfile, "%s", e->d_name);
    lower(lfile);
    if (protected_name(lfile)) continue;
    snprintf(stem, sizeof stem, "%s", lfile);
    char *dot = strrchr(stem, '.'); if (dot) *dot = 0;
    size_t pl = strlen(lname);
    // Exact, or the process name is the first 19 characters of the file name / stem.
    if (!strcmp(lname, lfile) || !strcmp(lname, stem) ||
        (pl >= 15 && (!strncmp(lfile, lname, pl) || !strncmp(stem, lname, pl)))) {
      snprintf(file, cap, "%s", e->d_name);
      found = 1;
    }
  }
  closedir(d);
  return found;
}

static void list_running(int fd) {
  char dir[256]; payload_dir(dir, sizeof dir);
  static proc_t procs[2048];
  int n = list_procs(procs, 2048);
  size_t cap = 128 * 1024, o = 0;
  char *out = malloc(cap);
  if (!out) { reply_error(fd, 500, "out of memory"); return; }
  o += (size_t)snprintf(out + o, cap - o, "{\"items\":[");
  int first = 1;
  for (int i = 0; i < n && o + 600 < cap; i++) {
    char file[256];
    if (procs[i].pid == getpid() || !payload_for(procs[i].name, dir, file, sizeof file)) continue;
    char en[160], ef[300];
    json_escape(en, sizeof en, procs[i].name);
    json_escape(ef, sizeof ef, file);
    o += (size_t)snprintf(out + o, cap - o, "%s{\"pid\":%d,\"name\":\"%s\",\"file\":\"%s\",\"memoryKb\":%lld}",
      first ? "" : ",", procs[i].pid, en, ef, procs[i].rss_kb);
    first = 0;
  }
  snprintf(out + o, cap - o, "]}");
  reply_json(fd, 200, out);
  free(out);
}

static int stop_payload(int pid, char *err, size_t errcap) {
  char dir[256]; payload_dir(dir, sizeof dir);
  static proc_t procs[2048];
  int n = list_procs(procs, 2048);
  for (int i = 0; i < n; i++) {
    if (procs[i].pid != pid) continue;
    char file[256];
    if (pid == getpid() || !payload_for(procs[i].name, dir, file, sizeof file)) {
      snprintf(err, errcap, "process %d is not a payload; only payloads can be stopped", pid);
      return 403;
    }
    if (kill(pid, SIGKILL)) { snprintf(err, errcap, "cannot stop process %d (%s)", pid, strerror(errno)); return 500; }
    user_stopped(file);
    return 200;
  }
  snprintf(err, errcap, "no process %d", pid);
  return 404;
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
    int good = valid_name(line) && strcasecmp(strrchr(line, '.'), ".lua");
    if (good) { snprintf(fp, sizeof fp, "%s/%s", dir, line); good = !load_payload(fp, err, sizeof err); }
    else snprintf(err, sizeof err, "not an ELF payload name");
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


// ---------------------------------------------------------------- rollback
// "<name>.old" is the copy an update kept. Rolling back swaps the two, so a second
// rollback returns to the newer file.
static int rollback(const char *dir, const char *name, char *err, size_t errcap) {
  char cur[512], old[520], tmp[530];
  snprintf(cur, sizeof cur, "%s/%s", dir, name);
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
      if (!valid_name(line)) continue;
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

static void user_stopped(const char *file) {
  for (int i = 0; i < g_nstopped; i++) if (!strcmp(g_user_stopped[i], file)) return;
  if (g_nstopped < MAX_WATCH) snprintf(g_user_stopped[g_nstopped++], 128, "%.127s", file);
}

static void watch_tick(void) {
  watch_reload_config();
  if (!g_nwatch) return;
  char dir[256]; payload_dir(dir, sizeof dir);
  static proc_t procs[2048];
  int n = list_procs(procs, 2048);
  for (int w = 0; w < g_nwatch; w++) {
    int running = 0;
    for (int i = 0; i < n && !running; i++) {
      char file[256];
      if (payload_for(procs[i].name, dir, file, sizeof file) && !strcmp(file, g_watch[w].name)) running = 1;
    }
    if (running) {
      g_watch[w].seen = 1;
      for (int i = 0; i < g_nstopped; i++) if (!strcmp(g_user_stopped[i], g_watch[w].name)) { g_user_stopped[i][0] = 0; }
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
    char path[512], err[200];
    snprintf(path, sizeof path, "%.255s/%.200s", dir, g_watch[w].name);
    if (load_payload(path, err, sizeof err)) snprintf(line, sizeof line, "stopped %.200s, reload failed: %.200s", g_watch[w].name, err);
    else snprintf(line, sizeof line, "stopped %.200s, reloaded", g_watch[w].name);
    watch_event(line);
  }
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

static void handle_upload(int fd, request_t *rq, const char *name) {
  if (rq->length <= 0 || rq->length > MAX_UPLOAD) { reply_error(fd, 413, "payload size must be 1 byte to 64 MB"); return; }
  char dir[256], path[512], part[520];
  payload_dir(dir, sizeof dir);
  mkdirs(dir);
  snprintf(path, sizeof path, "%s/%s", dir, name);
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
  // An update keeps the replaced file once as "<name>.old" (one tap rolls back).
  struct stat prev; char old[530];
  snprintf(old, sizeof old, "%s.old", path);
  if (!stat(path, &prev) && S_ISREG(prev.st_mode)) { unlink(old); rename(path, old); }
  if (rename(part, path)) { unlink(part); reply_error(fd, 500, "upload incomplete"); return; }
  chmod(path, 0777);
  char body[256], esc[200];
  json_escape(esc, sizeof esc, name);
  snprintf(body, sizeof body, "{\"ok\":true,\"name\":\"%s\",\"size\":%ld}", esc, rq->length);
  reply_json(fd, 200, body);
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
    snprintf(body, sizeof body, "{\"app\":\"j13ps-agent\",\"version\":\"%s\",\"port\":%d,\"address\":\"%s\",\"dir\":\"%s\",\"firmware\":\"%s\",\"paired\":%s,\"local\":%s}",
      AGENT_VERSION, g_port, g_ip, esc, efw, authorized ? "true" : "false", local ? "true" : "false");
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
    if (!query_param(rq.query, "name", name, sizeof name) || !valid_name(name)) { reply_error(fd, 400, "missing or invalid ?name="); return; }
    if (!strcmp(rq.method, "PUT")) { handle_upload(fd, &rq, name); return; }
    if (!strcmp(rq.method, "DELETE")) {
      char path[512]; snprintf(path, sizeof path, "%s/%s", dir, name);
      if (unlink(path)) { reply_error(fd, 404, "no such payload"); return; }
      reply_json(fd, 200, "{\"ok\":true}");
      return;
    }
  }

  if (!strcmp(rq.path, "/api/load") && !strcmp(rq.method, "POST")) {
    char name[160], path[512], err[200];
    if (!query_param(rq.query, "name", name, sizeof name) || !valid_name(name)) { reply_error(fd, 400, "missing or invalid ?name="); return; }
    const char *dot = strrchr(name, '.');
    if (!strcasecmp(dot, ".lua")) { reply_error(fd, 400, "Lua payloads load through the Lua loader, not the ELF loader"); return; }
    snprintf(path, sizeof path, "%s/%s", dir, name);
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

  if (!strcmp(rq.path, "/api/rollback") && !strcmp(rq.method, "POST")) {
    char name[160], err[200];
    if (!query_param(rq.query, "name", name, sizeof name) || !valid_name(name)) { reply_error(fd, 400, "missing or invalid ?name="); return; }
    int status = rollback(dir, name, err, sizeof err);
    if (status != 200) { reply_error(fd, status, err); return; }
    reply_json(fd, 200, "{\"ok\":true}");
    return;
  }

  // Make a profile the boot set: autoload.txt becomes the profile (the old one is kept as autoload.txt.bak).
  if (!strcmp(rq.path, "/api/apply") && !strcmp(rq.method, "POST")) {
    char id[40], src[512], dst[512], bak[520];
    if (!query_param(rq.query, "profile", id, sizeof id) || !valid_profile_id(id) || !strcmp(id, "autoload")) { reply_error(fd, 400, "missing or invalid ?profile="); return; }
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

  time_t last_watch = 0;
  for (;;) {
    time_t now = time(0);
    if (now - last_watch >= WATCH_SECONDS) { last_watch = now; watch_tick(); }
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
