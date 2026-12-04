#!/bin/bash
# HTTP test of J13PS Agent on Linux (built with AGENT_ROOT=/tmp/agentroot, LOADER_PORT=19021).
#   gcc -c -O2 -w -DSQLITE_THREADSAFE=0 -DSQLITE_OMIT_LOAD_EXTENSION -o /tmp/sqlite3.o native/agent/sqlite/sqlite3.c
#   gcc -std=gnu11 -DAGENT_ROOT='"/tmp/agentroot"' -DLOADER_PORT=19021 -DWATCH_SECONDS=1 -DSETTLE_SECONDS=6 -DBOOT_WINDOW_SECONDS=1000000000 -DSANDBOX_ROOT='"/tmp/agentroot/sandbox"' -DWH_APPDB='"/tmp/agentroot/app.db"' -DAPPMETA_ROOT='"/tmp/agentroot/appmeta"' -o /tmp/j13ps-agent native/agent/j13ps-agent.c /tmp/sqlite3.o -lm
set -u
AGENT=${AGENT:-/tmp/j13ps-agent}
fail=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected [$3] got [$2]"; fail=1; fi; }
contains() { case "$2" in *"$3"*) echo "ok   $1";; *) echo "FAIL $1: [$2] lacks [$3]"; fail=1;; esac; }

rm -rf /tmp/agentroot /tmp/loaded.bin; mkdir -p /tmp/agentroot/ps5_autoloader
cat > /tmp/fake9021.py <<'PY'
import socket
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(('127.0.0.1', 19021)); s.listen(4)
while True:
    c, _ = s.accept(); data = b''
    while True:
        b = c.recv(65536)
        if not b: break
        data += b
    open('/tmp/loaded.bin', 'ab').write(data + b'|'); c.close()
PY
python3 /tmp/fake9021.py & LOADER=$!
sleep 0.3
# Like the payload loader: request lines in, protocol lines out, then the agent detaches.
printf 'AGENT1\n8891\n' | "$AGENT" > /tmp/agent-start.out 2>&1 &
sleep 0.5
START=$(cat /tmp/agent-start.out)
contains "start answers in the installer protocol" "$START" "ok"
AGAIN=$(printf 'AGENT1\n8891\n' | timeout 5 "$AGENT")
contains "second start reports already running" "$AGAIN" "already running"

L=http://127.0.0.1:8891
IP=$(hostname -I 2>/dev/null | awk '{print $1}'); [ -n "$IP" ] || IP=$(ipconfig getifaddr en0)
R=http://$IP:8891
mkdir -p /tmp/agentroot/j13ps-hb; printf '{"firmware":"13.60"}' > /tmp/agentroot/j13ps-hb/device.json
contains "local info is trusted" "$(curl -s $L/api/info)" '"paired":true'
contains "info carries the firmware" "$(curl -s $L/api/info)" '"firmware":"13.60"'
contains "remote info is not paired" "$(curl -s $R/api/info)" '"paired":false'
printf '\177ELFDATA-1234' > /tmp/p.elf
check "remote upload without token" "$(curl -s -o /dev/null -w '%{http_code}' -X PUT --data-binary @/tmp/p.elf "$R/api/payloads?name=test.elf")" 401
check "wrong PIN" "$(curl -s -o /dev/null -w '%{http_code}' -X POST -d '{"pin":"000000"}' $R/api/pair)" 403
PIN=$(cat /tmp/agentroot/j13ps-hb/agent-pin.txt)
TOK=$(curl -s -X POST -d "{\"pin\":\"$PIN\"}" $R/api/pair | python3 -c 'import sys,json;print(json.load(sys.stdin)["token"])')
check "token length" "${#TOK}" 32
H="Authorization: Bearer $TOK"
contains "upload" "$(curl -s -H "$H" -X PUT --data-binary @/tmp/p.elf "$R/api/payloads?name=test.elf")" '"ok":true'
head -c 3000000 /dev/urandom > /tmp/big.bin
curl -s -H "$H" -X PUT --data-binary @/tmp/big.bin "$R/api/payloads?name=big.bin" > /dev/null
cmp -s /tmp/big.bin /tmp/agentroot/ps5_autoloader/big.bin && echo "ok   3 MB upload is byte-identical" || { echo "FAIL big upload differs"; fail=1; }
check "path traversal refused" "$(curl -s -o /dev/null -w '%{http_code}' -H "$H" -X PUT --data-binary @/tmp/p.elf "$R/api/payloads?name=../x.elf")" 400
contains "list" "$(curl -s -H "$H" $R/api/payloads)" '"name":"test.elf"'
curl -s -H "$H" -X PUT --data-binary $'!1000\ntest.elf\n' $R/api/autoload > /dev/null
check "autoload round trip" "$(curl -s -H "$H" $R/api/autoload | tr '\n' '|')" '!1000|test.elf|'
check "versions default" "$(curl -s -H "$H" $R/api/versions)" '{}'
curl -s -H "$H" -X PUT --data-binary '{"test.elf":{"version":"v1"}}' $R/api/versions > /dev/null
contains "versions round trip" "$(curl -s -H "$H" $R/api/versions)" '"v1"'
contains "load" "$(curl -s -H "$H" -X POST "$R/api/load?name=test.elf")" '"ok":true'
sleep 0.3
check "the ELF loader got the file" "$(tr -d '\177' < /tmp/loaded.bin)" 'ELFDATA-1234|'
printf 'not an elf' > /tmp/bad.elf
check "upload of a non-ELF .elf refused" "$(curl -s -o /dev/null -w '%{http_code}' -H "$H" -X PUT --data-binary @/tmp/bad.elf "$R/api/payloads?name=bad.elf")" 422
printf 'not an elf' > /tmp/agentroot/ps5_autoloader/bad2.elf
contains "load of a non-ELF .elf refused" "$(curl -s -H "$H" -X POST "$R/api/load?name=bad2.elf")" 'not an ELF'
rm -f /tmp/agentroot/ps5_autoloader/bad2.elf
contains "lua refused" "$(curl -s -H "$H" -X POST "$R/api/load?name=x.lua")" 'Lua'
check "missing payload" "$(curl -s -o /dev/null -w '%{http_code}' -H "$H" -X POST "$R/api/load?name=nope.elf")" 502
contains "delete" "$(curl -s -H "$H" -X DELETE "$R/api/payloads?name=test.elf")" '"ok":true'
check "unknown token refused" "$(curl -s -o /dev/null -w '%{http_code}' -H 'Authorization: Bearer 0123456789abcdef0123456789abcdef' $R/api/payloads)" 401
check "remote cannot quit" "$(curl -s -o /dev/null -w '%{http_code}' -H "$H" -X POST $R/api/quit)" 403

# ---- running payloads and Stop (payloads only)
# Stand-in payload processes: a tiny sleeper under three names (copying `sleep` does not
# work where coreutils is one multi-call binary).
printf '#include <stdlib.h>\n#include <unistd.h>\nint main(int c, char **v) { sleep(c > 1 ? atoi(v[1]) : 60); return 0; }\n' > /tmp/sleeper.c
cc -o /tmp/sleepy.elf /tmp/sleeper.c && cp /tmp/sleepy.elf /tmp/elfldr.elf && cp /tmp/sleepy.elf /tmp/notpayload
printf '\177ELFx' > /tmp/agentroot/ps5_autoloader/sleepy.elf; printf 'x' > /tmp/agentroot/ps5_autoloader/elfldr.elf
/tmp/sleepy.elf 60 & SP=$!; /tmp/elfldr.elf 60 & EP=$!; /tmp/notpayload 60 & NP=$!
sleep 0.3
RUN=$(curl -s -H "$H" $R/api/running)
contains "running lists the payload" "$RUN" "\"pid\":$SP"
case "$RUN" in *"\"pid\":$EP"*) echo "FAIL elfldr must not be listed"; fail=1;; *) echo "ok   elfldr is not listed";; esac
case "$RUN" in *"\"pid\":$NP"*) echo "FAIL non-payload listed"; fail=1;; *) echo "ok   other processes are not listed";; esac
check "stop refuses elfldr" "$(curl -s -o /dev/null -w '%{http_code}' -H "$H" -X POST "$R/api/stop?pid=$EP")" 403
check "stop refuses a non-payload" "$(curl -s -o /dev/null -w '%{http_code}' -H "$H" -X POST "$R/api/stop?pid=$NP")" 403
check "stop refuses the agent itself" "$(curl -s -o /dev/null -w '%{http_code}' -H "$H" -X POST "$R/api/stop?pid=$(pgrep -f /tmp/j13ps-agent | head -1)")" 403
contains "stop a payload" "$(curl -s -H "$H" -X POST "$R/api/stop?pid=$SP")" '"ok":true'
sleep 0.3
kill -0 $SP 2>/dev/null && { echo "FAIL payload still running"; fail=1; } || echo "ok   payload process ended"
kill -0 $EP 2>/dev/null && echo "ok   elfldr still running" || { echo "FAIL elfldr was killed"; fail=1; }
kill $EP $NP 2>/dev/null

# ---- homebrew shelf
mkdir -p /tmp/agentroot/homebrew/PPSA97510/sce_sys /tmp/agentroot/homebrew/junk
printf '{"titleId": "PPSA97510", "localizedParameters": {"en-US": {"titleName": "PSXS5"}}}' > /tmp/agentroot/homebrew/PPSA97510/sce_sys/param.json
SHELF=$(curl -s -H "$H" $R/api/homebrew)
contains "homebrew shelf" "$SHELF" '"titleId":"PPSA97510","name":"PSXS5"'

# ---- boot profiles
printf '\177ELF2' > /tmp/p2.elf; curl -s -H "$H" -X PUT --data-binary @/tmp/p2.elf "$R/api/payloads?name=two.elf" > /dev/null
contains "profile save" "$(curl -s -H "$H" -X PUT --data-binary $'# Choi game\n!100\ntwo.elf\n!100\nmissing.elf\n' "$R/api/profile?id=game")" '"ok":true'
contains "profile list" "$(curl -s -H "$H" $R/api/profiles)" '"id":"game","name":"Choi game","payloads":2'
: > /tmp/loaded.bin
BOOT=$(curl -s -H "$H" -X POST "$R/api/boot?profile=game")
contains "boot loads in order" "$BOOT" '"loaded":1,"failed":1'
sleep 0.3
check "boot reached the ELF loader" "$(tr -d '\177' < /tmp/loaded.bin)" 'ELF2|'
check "bad profile id" "$(curl -s -o /dev/null -w '%{http_code}' -H "$H" -X POST "$R/api/boot?profile=../x")" 400
printf '!100\ntwo.elf\n' > /tmp/agentroot/ps5_autoloader/autoload.txt
contains "run autoload.txt now" "$(curl -s -H "$H" -X POST "$R/api/boot?profile=autoload")" '"loaded":1,"failed":0'
contains "profile delete" "$(curl -s -H "$H" -X DELETE "$R/api/profile?id=game")" '"ok":true'


# ---- rollback to the previous version
printf '\177ELFV1' > /tmp/v1.elf; printf '\177ELFV2' > /tmp/v2.elf
curl -s -H "$H" -X PUT --data-binary @/tmp/v1.elf "$R/api/payloads?name=roll.elf" > /dev/null
curl -s -H "$H" -X PUT --data-binary @/tmp/v2.elf "$R/api/payloads?name=roll.elf" > /dev/null
contains "update keeps .old" "$(curl -s -H "$H" $R/api/payloads)" '"name":"roll.elf","file":"roll.elf","size":6,'
contains "list shows hasOld" "$(curl -s -H "$H" $R/api/payloads | grep -o '"name":"roll.elf"[^}]*')" '"hasOld":true'
contains "rollback" "$(curl -s -H "$H" -X POST "$R/api/rollback?name=roll.elf")" '"ok":true'
check "rolled back to V1" "$(tr -d '\177' < /tmp/agentroot/ps5_autoloader/roll.elf)" ELFV1
check "newer kept as .old" "$(tr -d '\177' < /tmp/agentroot/ps5_autoloader/roll.elf.old)" ELFV2
check "rollback without .old" "$(curl -s -o /dev/null -w '%{http_code}' -H "$H" -X POST "$R/api/rollback?name=two.elf")" 404

# ---- apply a profile to autoload.txt
curl -s -H "$H" -X PUT --data-binary $'# Lam viec\n!500\nroll.elf\n' "$R/api/profile?id=work" > /dev/null
printf 'OLDAUTO\n' > /tmp/agentroot/ps5_autoloader/autoload.txt
contains "apply profile" "$(curl -s -H "$H" -X POST "$R/api/apply?profile=work")" '"ok":true'
check "autoload is the profile" "$(cat /tmp/agentroot/ps5_autoloader/autoload.txt | tr '\n' '|')" '# Lam viec|!500|roll.elf|'
check "old autoload kept as .bak" "$(cat /tmp/agentroot/ps5_autoloader/autoload.txt.bak)" OLDAUTO

# ---- keep running: reload a watched payload that stopped, not one the user stopped
printf '\177ELFx' > /tmp/agentroot/ps5_autoloader/sleepy.elf
curl -s -H "$H" -X PUT --data-binary $'sleepy.elf\n' $R/api/watch > /dev/null
/tmp/sleepy.elf 60 & SP=$!
sleep 2.5; : > /tmp/loaded.bin
kill -9 $SP; sleep 3
contains "watchdog reloaded the payload" "$(cat /tmp/loaded.bin)" 'x|'
contains "watch event logged" "$(curl -s -H "$H" $R/api/watch-events)" 'stopped sleepy.elf, reloaded'
/tmp/sleepy.elf 60 & SP=$!
sleep 2.5; : > /tmp/loaded.bin
curl -s -H "$H" -X POST "$R/api/stop?pid=$SP" > /dev/null; sleep 3
check "no reload after a user stop" "$(cat /tmp/loaded.bin)" ''
curl -s -H "$H" -X PUT --data-binary '' $R/api/watch > /dev/null
# ---- PIN for console widgets only, updates passthrough
contains "local PIN" "$(curl -s $L/api/pin)" "\"pin\":\"$PIN\""
check "remote PIN refused" "$(curl -s -o /dev/null -w '%{http_code}' -H "$H" $R/api/pin)" 403
check "updates default" "$(curl -s -H "$H" $R/api/updates)" '{}'
for i in 1 2 3 4 5; do curl -s -o /dev/null -X POST -d '{"pin":"1"}' $R/api/pair; done
check "pairing locks after 5 wrong PINs" "$(curl -s -o /dev/null -w '%{http_code}' -X POST -d "{\"pin\":\"$PIN\"}" $R/api/pair)" 429
contains "local quit" "$(curl -s -X POST $L/api/quit)" '"ok":true'
sleep 0.3
check "agent gone after quit" "$(curl -s -o /dev/null -w '%{http_code}' -m 1 $L/api/info)" 000

# ---- J13 safe boot (built with SETTLE_SECONDS=6, BOOT_WINDOW_SECONDS large)
D=/tmp/agentroot/ps5_autoloader
boot_agent() { "$AGENT" < /dev/null > /dev/null 2>&1 & sleep 1.5; }   # no request lines = started by the autoloader
quit_agent() { curl -s -X POST $L/api/quit > /dev/null; sleep 0.5; }
printf '\177ELFa' > $D/a.elf; printf '\177ELFb' > $D/b.elf; printf '!100\na.elf\nb.elf\n' > $D/autoload.txt
rm -f /tmp/agentroot/j13ps-hb/safe-boot.txt /tmp/agentroot/j13ps-hb/boot-state.txt $D/autoload.txt.j13bak
printf 'AGENT1\n8891\n' | "$AGENT" > /dev/null 2>&1 & sleep 0.5
check "safe boot needs the agent in the payload folder" "$(curl -s -o /dev/null -w '%{http_code}' -X POST $L/api/safe-boot)" 409
mkdir -p /tmp/agentroot/sandbox/PPSA99421_000/app0; printf '\177ELFagent' > /tmp/agentroot/sandbox/PPSA99421_000/app0/j13ps-agent.elf
contains "safe boot on" "$(curl -s -X POST $L/api/safe-boot)" '"profile":"j13-boot"'
check "autoload.txt is only the agent" "$(grep -v '^#' $D/autoload.txt)" 'j13ps-agent.elf'
check "boot list kept as profile" "$(cat /tmp/agentroot/j13ps-hb/profiles/j13-boot.txt | tr '\n' '|')" '!100|a.elf|b.elf|'
check "own autoload.txt backed up" "$(tr '\n' '|' < $D/autoload.txt.j13bak)" '!100|a.elf|b.elf|'
contains "status enabled" "$(curl -s $L/api/safe-boot)" '"enabled":true'
check "agent copied itself from the app into the payload folder" "$(tr -d '\177' < $D/j13ps-agent.elf)" 'ELFagent'
quit_agent
: > /tmp/loaded.bin
boot_agent
check "boot loads the list" "$(tr -d '\177' < /tmp/loaded.bin)" 'ELFa|ELFb|'
contains "settling after boot" "$(curl -s $L/api/safe-boot)" '"phase":"settling"'
sleep 6.5
contains "done after the settle time" "$(curl -s $L/api/safe-boot)" '"phase":"done","crashes":0'
quit_agent
# simulate a console that hung while loading b.elf, twice
printf 'phase=booting\ncrashes=0\ncurrent=b.elf\nsuspect=\nat=0\n' > /tmp/agentroot/j13ps-hb/boot-state.txt
: > /tmp/loaded.bin; boot_agent
ONE=$(curl -s $L/api/safe-boot)
pkill -9 -f "^$AGENT\$" 2>/dev/null; sleep 0.5   # crash while settling (well inside SETTLE_SECONDS)
contains "one unfinished boot still loads" "$ONE" '"crashes":1,"suspect":"b.elf"'
check "loaded after one unfinished boot" "$(tr -d '\177' < /tmp/loaded.bin)" 'ELFa|ELFb|'
: > /tmp/loaded.bin; boot_agent
contains "second unfinished boot: safe mode" "$(curl -s $L/api/safe-boot)" '"crashes":2,"suspect":"b.elf","safeMode":true'
check "safe mode loads nothing" "$(cat /tmp/loaded.bin)" ''
contains "safe mode logged" "$(curl -s $L/api/watch-events)" 'boot list skipped after 2 unfinished boots; last payload loading: b.elf'
contains "reset leaves safe mode" "$(curl -s -X POST $L/api/safe-boot/reset)" '"ok":true'
contains "phase done after reset" "$(curl -s $L/api/safe-boot)" '"phase":"done","crashes":0,"suspect":"","safeMode":false'
contains "safe boot off" "$(curl -s -X DELETE $L/api/safe-boot)" '"ok":true'
check "autoload.txt gets the list back" "$(tr '\n' '|' < $D/autoload.txt)" '!100|a.elf|b.elf|'
contains "status disabled" "$(curl -s $L/api/safe-boot)" '"enabled":false'

# ---- backup / restore
printf 'a.elf\n' > /tmp/agentroot/j13ps-hb/pins.txt
printf '# Game\nb.elf\nghost.elf\n' > /tmp/agentroot/j13ps-hb/profiles/game.txt
curl -s $L/api/backup > /tmp/backup.txt
check "backup header" "$(head -1 /tmp/backup.txt)" 'J13PS-BACKUP 1'
contains "backup has autoload" "$(cat /tmp/backup.txt)" $'=== autoload.txt\n|!100\n|a.elf\n|b.elf'
contains "backup has a profile" "$(cat /tmp/backup.txt)" $'=== profiles/game.txt\n|# Game\n|b.elf'
contains "backup has pins" "$(cat /tmp/backup.txt)" $'=== pins.txt\n|a.elf'
case "$(cat /tmp/backup.txt)" in *"$PIN"*|*agent-tokens*) echo "FAIL backup leaks the PIN or tokens"; fail=1;; *) echo "ok   backup has no PIN or tokens";; esac
printf 'changed\n' > $D/autoload.txt; rm -f /tmp/agentroot/j13ps-hb/profiles/game.txt /tmp/agentroot/j13ps-hb/pins.txt
printf '\n=== ../../evil.txt\n|x\n' >> /tmp/backup.txt
R2=$(curl -s -X POST --data-binary @/tmp/backup.txt $L/api/restore)
contains "restore ok" "$R2" '"ok":true'
contains "restore skips names outside the whitelist" "$R2" '"skipped":1'
check "autoload restored" "$(tr '\n' '|' < $D/autoload.txt)" '!100|a.elf|b.elf|'
check "profile restored" "$(tr '\n' '|' < /tmp/agentroot/j13ps-hb/profiles/game.txt)" '# Game|b.elf|ghost.elf|'
check "pins restored" "$(cat /tmp/agentroot/j13ps-hb/pins.txt)" 'a.elf'
check "nothing written outside" "$(ls /tmp/agentroot/evil.txt /tmp/evil.txt 2>/dev/null)" ''
check "pre-restore copy kept" "$(ls /tmp/agentroot/j13ps-hb/backups/ | grep -c pre-restore)" 1
check "not a backup refused" "$(curl -s -o /dev/null -w '%{http_code}' -X POST --data-binary 'hello' $L/api/restore)" 400
quit_agent

# ---- Payload Manager (itsPLK) layout: /data/pldmgr/payloads/{local,repo}/<folder>/
P=/tmp/agentroot/pldmgr; PL=$P/payloads
mkdir -p $PL/local/kstuff-ng $PL/repo/elfldr@abc $PL/repo/nanodns@abc $PL/repo/multi@abc $PL/local/a $PL/local/b
printf '\177ELFks' > $PL/local/kstuff-ng/kstuff-ng-1.0.2.elf
printf '{"schema": 2, "kind": "local", "filename": "kstuff-ng-1.0.2.elf"}' > $PL/local/kstuff-ng/meta.json
printf '\177ELFldr' > $PL/repo/elfldr@abc/elfldr_v0.28.elf
printf '{"schema": 2, "kind": "repo", "filename": "elfldr_v0.28.elf", "name": "elfldr", "version": "v0.28"}' > $PL/repo/elfldr@abc/meta.json
printf '\177ELFdns' > $PL/repo/nanodns@abc/nanodns.elf
printf '{"schema": 2, "kind": "repo", "name": "NanoDNS", "version": "v1.2"}' > $PL/repo/nanodns@abc/meta.json
printf '\177ELF1' > $PL/repo/multi@abc/one.elf; printf '\177ELF2' > $PL/repo/multi@abc/two.elf
printf '\177ELFa' > $PL/local/a/a.elf; printf '\177ELFb' > $PL/local/b/b.elf
printf 'AGENT1\n8891\n' | "$AGENT" > /dev/null 2>&1 & sleep 0.5
contains "pldmgr: info names the layout" "$(curl -s $L/api/info)" '"dir":"/tmp/agentroot/pldmgr","layout":"pldmgr"'
LIST=$(curl -s $L/api/payloads)
contains "pldmgr: local payload via meta.json" "$LIST" '"name":"local/kstuff-ng","file":"kstuff-ng-1.0.2.elf"'
contains "pldmgr: repo payload with title and version" "$LIST" '"name":"repo/nanodns@abc","file":"nanodns.elf"'
contains "pldmgr: meta title and version" "$LIST" '"kind":"repo","title":"NanoDNS","version":"v1.2"'
case "$LIST" in *multi@abc*) echo "FAIL ambiguous folder listed"; fail=1;; *) echo "ok   pldmgr: a folder with two ELFs and no meta.json is not listed";; esac
: > /tmp/loaded.bin
contains "pldmgr: load by folder name" "$(curl -s -X POST "$L/api/load?name=local/kstuff-ng")" '"ok":true'
sleep 0.3
check "pldmgr: the loader got the folder's ELF" "$(tr -d '\177' < /tmp/loaded.bin)" 'ELFks|'
check "pldmgr: traversal refused" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$L/api/load?name=local/../../x")" 400
check "pldmgr: flat names refused" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$L/api/load?name=a.elf")" 400
check "pldmgr: missing folder" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$L/api/load?name=local/nope")" 404
cp /tmp/sleepy.elf /tmp/nanodns; cp /tmp/sleepy.elf /tmp/elfldr
/tmp/nanodns 60 & DP=$!; /tmp/elfldr 60 & EP=$!; sleep 0.3
RUN=$(curl -s $L/api/running)
contains "pldmgr: running payload named by folder" "$RUN" "\"pid\":$DP,\"name\":\"nanodns\",\"file\":\"repo/nanodns@abc\""
case "$RUN" in *"\"pid\":$EP"*) echo "FAIL pldmgr: elfldr listed"; fail=1;; *) echo "ok   pldmgr: elfldr is not listed";; esac
contains "pldmgr: stop" "$(curl -s -X POST "$L/api/stop?pid=$DP")" '"ok":true'
kill $EP 2>/dev/null
# PS5 process names seen on 13.60: "<short name>.elf" ("ftpsrv.elf" for ftpsrv-ps5.elf), "payload.elf" for unnamed ones
mkdir -p "$PL/repo/ftpsrv-drakmor@abc"; printf '\177ELFftp' > "$PL/repo/ftpsrv-drakmor@abc/ftpsrv-ps5.elf"
cp /tmp/sleepy.elf /tmp/ftpsrv.elf; cp /tmp/sleepy.elf /tmp/payload.elf; cp /tmp/sleepy.elf /tmp/kstuff.elf
/tmp/ftpsrv.elf 60 & FP=$!; /tmp/payload.elf 60 & GP=$!; /tmp/kstuff.elf 60 & KP=$!; sleep 0.3
RUN=$(curl -s $L/api/running)
contains "pldmgr: short process name matches by prefix" "$RUN" "\"pid\":$FP,\"name\":\"ftpsrv.elf\",\"file\":\"repo/ftpsrv-drakmor@abc\""
case "$RUN" in *"\"pid\":$GP"*) echo "FAIL payload.elf listed"; fail=1;; *) echo "ok   pldmgr: a process named payload.elf is not claimed";; esac
case "$RUN" in *"\"pid\":$KP"*) echo "FAIL kstuff listed"; fail=1;; *) echo "ok   pldmgr: kstuff is never listed (cannot be stopped)";; esac
kill $FP $GP $KP 2>/dev/null; rm -rf "$PL/repo/ftpsrv-drakmor@abc"
printf '\177ELFh1' > /tmp/h1.elf; printf '\177ELFh2' > /tmp/h2.elf
contains "pldmgr: upload makes a local folder" "$(curl -s -X PUT --data-binary @/tmp/h1.elf "$L/api/payloads?name=hello.elf")" '"name":"local/hello"'
contains "pldmgr: upload writes meta.json" "$(cat $PL/local/hello/meta.json)" '"filename": "hello.elf"'
curl -s -X PUT --data-binary @/tmp/h2.elf "$L/api/payloads?name=hello.elf" > /dev/null
contains "pldmgr: update keeps .old" "$(curl -s $L/api/payloads | grep -o '"name":"local/hello"[^}]*')" '"hasOld":true'
contains "pldmgr: rollback" "$(curl -s -X POST "$L/api/rollback?name=local/hello")" '"ok":true'
check "pldmgr: rolled back" "$(tr -d '\177' < $PL/local/hello/hello.elf)" ELFh1
check "pldmgr: elfldr is never deleted" "$(curl -s -o /dev/null -w '%{http_code}' -X DELETE "$L/api/payloads?name=repo/elfldr@abc")" 403
cp -r "$PL/repo/nanodns@abc" /tmp/nanodns-keep
contains "pldmgr: delete a repository payload" "$(curl -s -X DELETE "$L/api/payloads?name=repo/nanodns@abc")" '"ok":true'
check "pldmgr: its folder is gone too" "$(ls -d "$PL/repo/nanodns@abc" 2>/dev/null)" ''
cp -r /tmp/nanodns-keep "$PL/repo/nanodns@abc"; rm -rf /tmp/nanodns-keep
contains "pldmgr: delete a local payload" "$(curl -s -X DELETE "$L/api/payloads?name=local/hello")" '"ok":true'
check "pldmgr: its folder is gone" "$(ls -d $PL/local/hello 2>/dev/null)" ''
# J13 boot through Payload Manager: the part up to elfldr stays, the agent loads the rest
ORIG=$'local/kstuff-ng\n!100\nrepo/nanodns@abc\nrepo/elfldr@abc\n!100\nlocal/a\nlocal/b\n'
printf '%s' "$ORIG" > $P/autoload.txt; rm -f $P/autoload.txt.j13bak
contains "pldmgr: safe boot on" "$(curl -s -X POST $L/api/safe-boot)" '"profile":"j13-boot"'
check "pldmgr: autoload keeps the part up to elfldr, then the agent (no comment line)" "$(tr '\n' '|' < $P/autoload.txt)" 'local/kstuff-ng|!100|repo/nanodns@abc|repo/elfldr@abc|local/j13ps-agent|'
check "pldmgr: the agent loads the rest" "$(tr '\n' '|' < /tmp/agentroot/j13ps-hb/profiles/j13-boot.txt)" '!100|local/a|local/b|'
check "pldmgr: agent installed as a local payload" "$(tr -d '\177' < $PL/local/j13ps-agent/j13ps-agent.elf)" 'ELFagent'
contains "pldmgr: agent folder has meta.json" "$(cat $PL/local/j13ps-agent/meta.json)" '"filename": "j13ps-agent.elf"'
contains "pldmgr: status" "$(curl -s $L/api/safe-boot)" '"agentInFolder":true,"limit":2,"layout":"pldmgr"'
quit_agent
: > /tmp/loaded.bin; boot_agent
check "pldmgr: boot loads the rest of the list" "$(tr -d '\177' < /tmp/loaded.bin)" 'ELFa|ELFb|'
check "pldmgr: j13-boot is never applied as the whole autoload.txt" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$L/api/apply?profile=j13-boot")" 409
contains "pldmgr: safe boot off" "$(curl -s -X DELETE $L/api/safe-boot)" '"ok":true'
check "pldmgr: autoload.txt is the owner's list again" "$(cat $P/autoload.txt)" "$(printf '%s' "$ORIG")"
check "pldmgr: owner's list backed up" "$(cat $P/autoload.txt.j13bak)" "$(printf '%s' "$ORIG")"
printf 'local/a\nlocal/b\n' > $P/autoload.txt
check "pldmgr: a list without elfldr is refused" "$(curl -s -o /dev/null -w '%{http_code}' -X POST $L/api/safe-boot)" 409
check "pldmgr: refused list left alone" "$(tr '\n' '|' < $P/autoload.txt)" 'local/a|local/b|'
printf 'J13PS-BACKUP 1\n=== autoload.txt\n|local/a\n|local/ghost\n' > /tmp/pb.txt
contains "pldmgr: restore names missing folders" "$(curl -s -X POST --data-binary @/tmp/pb.txt $L/api/restore)" '"missingPayloads":["local/ghost"]'
quit_agent

# ---- Welcome Hub (built with WH_APPDB=/tmp/agentroot/app.db): only tbl_iconinfo_*.visible changes
python3 - <<'PYDB'
import sqlite3
c = sqlite3.connect('/tmp/agentroot/app.db')
c.execute('PRAGMA journal_mode=DELETE')
for t in ('tbl_iconinfo_0424499924', 'tbl_iconinfo_0424499925'):
    c.execute(f'CREATE TABLE "{t}" (titleId TEXT, visible INTEGER, other TEXT)')
    c.executemany(f'INSERT INTO "{t}" VALUES (?,?,?)', [('NPXS40063', 0, 'hub'), ('PPSA01234', 1, 'game')])
c.execute('CREATE TABLE tbl_contentinfo (titleId TEXT, titleName TEXT)')
c.execute("INSERT INTO tbl_contentinfo VALUES ('NPXS40063', 'Welcome')")
c.commit()
PYDB
printf 'AGENT1\n8891\n' | "$AGENT" > /dev/null 2>&1 & sleep 0.5
contains "welcome hub: status reads app.db" "$(curl -s $L/api/welcome-hub)" '"readable":true,"known":true,"users":2,"rows":2,"visible":0,"enabled":false'
contains "welcome hub: on" "$(curl -s -X POST $L/api/welcome-hub)" '"ok":true,"visible":2,"rows":2'
check "welcome hub: only the hub rows changed" "$(python3 -c "import sqlite3;c=sqlite3.connect('/tmp/agentroot/app.db');print(c.execute('SELECT group_concat(titleId||visible||other) FROM tbl_iconinfo_0424499924').fetchone()[0])")" 'NPXS400631hub,PPSA012341game'
contains "welcome hub: status on" "$(curl -s $L/api/welcome-hub)" '"visible":2,"enabled":true'
check "welcome hub: original backup kept" "$(python3 -c "import sqlite3;c=sqlite3.connect('/tmp/agentroot/j13ps-hb/backups/app.db.j13-original');print(c.execute(\"SELECT visible FROM tbl_iconinfo_0424499925 WHERE titleId='NPXS40063'\").fetchone()[0])")" 0
contains "welcome hub: off" "$(curl -s -X DELETE $L/api/welcome-hub)" '"ok":true,"visible":0'
check "welcome hub: original backup not overwritten by a later change" "$(python3 -c "import sqlite3;c=sqlite3.connect('/tmp/agentroot/j13ps-hb/backups/app.db.j13-original');print(c.execute(\"SELECT visible FROM tbl_iconinfo_0424499925 WHERE titleId='NPXS40063'\").fetchone()[0])")" 0
check "welcome hub: before-change backup is the 'on' state" "$(python3 -c "import sqlite3;c=sqlite3.connect('/tmp/agentroot/j13ps-hb/backups/app.db.before-wh');print(c.execute(\"SELECT visible FROM tbl_iconinfo_0424499925 WHERE titleId='NPXS40063'\").fetchone()[0])")" 1
python3 -c "import sqlite3;c=sqlite3.connect('/tmp/agentroot/app.db');c.execute(\"DELETE FROM tbl_contentinfo\");c.commit()"
check "welcome hub: refused where the console has no hub entry" "$(curl -s -o /dev/null -w '%{http_code}' -X POST $L/api/welcome-hub)" 409
rm -f /tmp/agentroot/app.db
contains "welcome hub: no app.db is reported, not an error page" "$(curl -s $L/api/welcome-hub)" '"readable":false'
quit_agent

# ---- game art for the Hub widgets (built with APPMETA_ROOT=/tmp/agentroot/appmeta)
mkdir -p /tmp/agentroot/appmeta/PPSA28997 /tmp/agentroot/homebrew/PPSA99421/sce_sys
printf '\x89PNGgame' > /tmp/agentroot/appmeta/PPSA28997/icon0.png
printf '{"localizedParameters":{"en-US":{"titleName":"God of War Sons of Sparta"}}}' > /tmp/agentroot/appmeta/PPSA28997/param.json
printf '\x89PNGhb' > /tmp/agentroot/homebrew/PPSA99421/sce_sys/icon0.png
printf 'AGENT1\n8891\n' | "$AGENT" > /dev/null 2>&1 & sleep 0.5
contains "art: a game's icon" "$(curl -s "$L/api/art?title=PPSA28997")" '"name":"God of War Sons of Sparta","url":"http://127.0.0.1:8098/j13.nowplaying/art-PPSA28997.png"'
check "art: copied for the bridge" "$(cat /tmp/agentroot/wh-widgets/j13.nowplaying/art-PPSA28997.png | tail -c 4)" 'game'
contains "art: a homebrew app's icon" "$(curl -s "$L/api/art?title=PPSA99421")" 'art-PPSA99421.png'
mkdir -p /tmp/agentroot/appmeta/PPSA01650 /tmp/agentroot/appmeta/NPXS40063 /tmp/agentroot/appmeta/PPSA01651 /tmp/agentroot/appmeta/PPSA99059
printf 'x' > /tmp/agentroot/appmeta/PPSA01650/icon0.png; printf 'x' > /tmp/agentroot/appmeta/NPXS40063/icon0.png; printf 'x' > /tmp/agentroot/appmeta/PPSA01651/icon0.png; printf 'x' > /tmp/agentroot/appmeta/PPSA99059/icon0.png
printf '{"applicationCategoryType": 0, "sdkVersion": "0x0900000000000000", "localizedParameters":{"en-US":{"titleName":"God of War Sons of Sparta"}}}' > /tmp/agentroot/appmeta/PPSA28997/param.json
printf '{"applicationCategoryType": 0, "sdkVersion": "0x0800000000000000", "localizedParameters": {"defaultLanguage": "en-US", "ar-AE": {"titleName": "Arabic name"}, "en-US": {"titleName": "Marvel Wolverine"}}}' > /tmp/agentroot/appmeta/PPSA01650/param.json
printf '{"applicationCategoryType": 65536, "sdkVersion": "0x0900000000000000", "titleName": "YouTube"}' > /tmp/agentroot/appmeta/PPSA01651/param.json
printf '{"applicationCategoryType": 0, "sdkVersion": "0x0000000000000000", "titleName": "Padrino Store"}' > /tmp/agentroot/appmeta/PPSA99059/param.json
touch -d '2026-01-01' /tmp/agentroot/appmeta/PPSA01650/icon0.png
GAMES=$(curl -s "$L/api/games")
contains "games: installed titles, newest first, with names" "$GAMES" '{"items":[{"titleId":"PPSA28997","name":"God of War Sons of Sparta"'
contains "games: older one listed after, by its English name" "$GAMES" '{"titleId":"PPSA01650","name":"Marvel Wolverine"'
case "$GAMES" in *NPXS*) echo "FAIL system apps listed"; fail=1;; *) echo "ok   games: system apps (NPXS) left out";; esac
case "$GAMES" in *YouTube*|*Padrino*) echo "FAIL apps or homebrew listed as games"; fail=1;; *) echo "ok   games: apps (category 65536) and homebrew (sdk 0) left out";; esac
contains "games: all=1 lists apps too" "$(curl -s "$L/api/games?all=1")" 'YouTube'
check "games: limit" "$(curl -s "$L/api/games?limit=1" | grep -o titleId | wc -l | tr -d ' ')" 1
check "art: unknown title" "$(curl -s -o /dev/null -w '%{http_code}' "$L/api/art?title=PPSA00000")" 404
check "art: bad title" "$(curl -s -o /dev/null -w '%{http_code}' "$L/api/art?title=../../x")" 400
quit_agent

kill $LOADER 2>/dev/null
exit $fail
