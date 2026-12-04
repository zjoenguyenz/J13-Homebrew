#!/bin/bash
# Build J13PS Homebrew (PPSA99421) in WSL Ubuntu-22.04 on the owner's PC.
# Uses a CLEAN copy of the ps5-react framework (none of the branch patches),
# plus native/apply-homebrew-patches.py (J13PS Agent payload + its start hook).
#
#   bash /mnt/c/Users/phong/J13PSBranch1/wsl-build-homebrew.sh
#
# Source:  D:\ps5-ops\j13ps-homebrew   (this app)
# Assets:  Inter font + interface sounds copied from j13ps-branch-claude
# Output:  /root/work/ps5-react-clean/dist/PPSA99421*  (copied to J13PSBranch1\hb-out)
set -euo pipefail
W=/root/work; mkdir -p $W
SRC=/mnt/d/ps5-ops
FW=$W/ps5-react-clean
APP=$W/j13ps-homebrew
OUT=/mnt/c/Users/phong/J13PSBranch1/hb-out

if [ ! -d $FW ]; then
  rsync -a --exclude dist --exclude .build --exclude node_modules --exclude .venv \
    $SRC/j13ps-build/toolchain/ps5-react/ $FW/
fi
[ -d $W/ps5-payload-sdk ] || cp -r $SRC/j13ps-build/toolchain/ps5-payload-sdk $W/
# The .deps tree (pinned SDK/networking archives) the branch build already unpacked.
if [ ! -d $FW/.deps ] && [ -d $W/ps5-react/.deps ]; then cp -r $W/ps5-react/.deps $FW/.deps; fi

rm -rf $APP && cp -r $SRC/j13ps-homebrew $APP
(cd $SRC/j13ps-homebrew && node tools/embed-widgets.mjs)
cp $SRC/j13ps-homebrew/state/widgets-bundle.js $APP/state/
rm -rf $APP/test $APP/tools $APP/package.json $APP/ios $APP/widgets
mkdir -p $APP/assets
cp -r $SRC/j13ps-branch-claude/assets/Inter-Regular.ttf $SRC/j13ps-branch-claude/assets/sounds $APP/assets/

cd $FW
python3 $APP/native/apply-homebrew-patches.py
[ -d .venv ] || python3.12 -m venv .venv
. .venv/bin/activate
pip install -q -r requirements.txt
[ -d node_modules ] || npm ci --no-audit --no-fund
export PS5_LLVM=/usr/lib/llvm-18/bin PATH=/usr/lib/llvm-18/bin:$PATH
python3 tools/cli.py doctor
time python3 tools/cli.py build --app-dir $APP --sdk $W/ps5-payload-sdk
echo BUILD-EXIT=$?
mkdir -p $OUT && cp -r dist/PPSA99421* $OUT/ && ls -la $OUT
