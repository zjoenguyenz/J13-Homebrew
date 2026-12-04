#!/bin/bash
# Build the J13PS Homebrew PS5 app (PPSA99421) on Linux (the Claude VM on the owner's PC,
# WSL or any x86-64 Linux). Output: <work>/ps5-react/dist/PPSA99421.zip; install it with
#   python3 tools/install-ps5-app.py <work>/ps5-react/dist/PPSA99421.zip
#
# Works on a COPY of the ps5-react framework; the original (D:\ps5-ops\j13ps-build\toolchain\
# ps5-react) is never changed. The copy gets the fixes found on 2026-12-04, each pinned:
#   1. blackbearreloaded/* is gone from GitHub (404): ps5-homebrew-ui, ProsperoStore and the
#      ps5-opengl release come from mirrors with the SAME commits / sha256 the lock file pins.
#   2. Python 3.11+ (hashlib.file_digest): a uv-managed 3.12 venv.
#   3. cmake + ninja from PyPI into that venv (no root needed).
#   4. compiler-rt's .deb is zstd inside: the one library is extracted with zstd + tar.
#   5. PS5_LLVM points at a Linux LLVM 18 (the framework defaults to macOS Homebrew).
#   6. Objects newer than their source are kept (shells cut at ~3 minutes can resume).
#
# Environment: PS5_PAYLOAD_SDK, PS5_LLVM (LLVM 18 bin), SRC (D:\ps5-ops mount), WORK, APPSRC.
set -uo pipefail
SRC=${SRC:-$HOME/mnt/d/ps5-ops}
WORK=${WORK:-$HOME/hbbuild}
APPSRC=${APPSRC:-$(cd "$(dirname "$0")/.." && pwd)}
FW=$WORK/ps5-react; APP=$WORK/app
: "${PS5_PAYLOAD_SDK:?set PS5_PAYLOAD_SDK}" "${PS5_LLVM:?set PS5_LLVM to an LLVM 18 bin folder}"
mkdir -p "$WORK"

if [ ! -d "$FW" ]; then
  rsync -a --exclude dist --exclude .build --exclude node_modules --exclude .venv \
    "$SRC/j13ps-build/toolchain/ps5-react/" "$FW/"
  # 1. mirrors, same pins (the build verifies commits and sha256 itself)
  sed -i 's#https://github.com/blackbearreloaded/ps5-homebrew-ui.git#https://github.com/BlackBearRevived/ps5-homebrew-ui.git#;
          s#https://github.com/blackbearreloaded/ProsperoStore.git#https://github.com/JVK3R/ProsperoStore.git#' "$FW/dependencies.lock.json"
  sed -i 's#github.com/blackbearreloaded/ps5-opengl/#github.com/JVK3R/ps5-opengl/#' "$FW"/tools/*.py
  # 6. keep up-to-date objects
  python3 - "$FW/tools/build_ps5.py" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
a = '        run(["sh", hui / "tooling/prospero-clang18", *flags, "-O2", *warnings,'
b = ('        if obj.exists() and obj.stat().st_mtime >= source.stat().st_mtime:\n'
     '            objects.append(obj)\n            continue\n' + a)
if 'obj.stat().st_mtime' not in s: s = s.replace(a, b, 1); open(p, 'w').write(s)
PY
fi

# The app: sources without tests, tools, iOS and widget sources; font and sounds from the store branch.
(cd "$APPSRC" && node tools/embed-widgets.mjs >/dev/null)
rm -rf "$APP" && rsync -a --exclude .git --exclude test --exclude tools --exclude ios --exclude widgets \
  --exclude package.json --exclude node_modules "$APPSRC/" "$APP/"
mkdir -p "$APP/assets"
cp -r "$SRC/j13ps-branch-claude/assets/Inter-Regular.ttf" "$SRC/j13ps-branch-claude/assets/sounds" "$APP/assets/"

cd "$FW"
python3 "$APP/native/apply-homebrew-patches.py"            # J13PS Agent payload + its start hook
[ -d .venv ] || uv venv -q -p 3.12 .venv                    # 2.
. .venv/bin/activate
uv pip install -q -r requirements.txt cmake ninja           # 3.
[ -d node_modules ] || npm ci --no-audit --no-fund

# 4. compiler-rt builtins out of the (zstd) .deb, once the build has downloaded it
crt=.deps/libclang_rt.builtins-x86_64.a
if [ ! -f "$crt" ] && [ -f .deps/compiler-rt-18.deb ]; then
  tmp=$(mktemp -d); (cd "$tmp" && ar x "$FW/.deps/compiler-rt-18.deb" && tar --zstd -xf data.tar.zst)
  cp "$(find "$tmp" -name libclang_rt.builtins-x86_64.a | head -1)" "$crt"; rm -rf "$tmp"
fi

export PS5_LLVM                                              # 5.
python3 tools/cli.py build --app-dir "$APP" --sdk "$PS5_PAYLOAD_SDK"
rc=$?
if [ $rc -ne 0 ] && [ ! -f "$crt" ] && [ -f .deps/compiler-rt-18.deb ]; then
  echo "compiler-rt downloaded now: run this script again (step 4 extracts it)"; fi
echo BUILD-EXIT=$rc
ls -la dist 2>/dev/null | grep PPSA99421
exit $rc
