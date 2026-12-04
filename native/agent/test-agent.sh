#!/bin/bash
# HTTP test of J13PS Agent on Linux (built with AGENT_ROOT=/tmp/agentroot, LOADER_PORT=19021).
#   gcc -std=gnu11 -DAGENT_ROOT='"/tmp/agentroot"' -DLOADER_PORT=19021 -o /tmp/j13ps-agent native/agent/j13ps-agent.c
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
printf 'ELFDATA-1234' > /tmp/p.elf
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
check "the ELF loader got the file" "$(cat /tmp/loaded.bin)" 'ELFDATA-1234|'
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
printf 'x' > /tmp/agentroot/ps5_autoloader/sleepy.elf; printf 'x' > /tmp/agentroot/ps5_autoloader/elfldr.elf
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
printf 'ELF2' > /tmp/p2.elf; curl -s -H "$H" -X PUT --data-binary @/tmp/p2.elf "$R/api/payloads?name=two.elf" > /dev/null
contains "profile save" "$(curl -s -H "$H" -X PUT --data-binary $'# Choi game\n!100\ntwo.elf\n!100\nmissing.elf\n' "$R/api/profile?id=game")" '"ok":true'
contains "profile list" "$(curl -s -H "$H" $R/api/profiles)" '"id":"game","name":"Choi game","payloads":2'
: > /tmp/loaded.bin
BOOT=$(curl -s -H "$H" -X POST "$R/api/boot?profile=game")
contains "boot loads in order" "$BOOT" '"loaded":1,"failed":1'
sleep 0.3
check "boot reached the ELF loader" "$(cat /tmp/loaded.bin)" 'ELF2|'
check "bad profile id" "$(curl -s -o /dev/null -w '%{http_code}' -H "$H" -X POST "$R/api/boot?profile=../x")" 400
printf '!100\ntwo.elf\n' > /tmp/agentroot/ps5_autoloader/autoload.txt
contains "run autoload.txt now" "$(curl -s -H "$H" -X POST "$R/api/boot?profile=autoload")" '"loaded":1,"failed":0'
contains "profile delete" "$(curl -s -H "$H" -X DELETE "$R/api/profile?id=game")" '"ok":true'


# ---- rollback to the previous version
printf 'V1' > /tmp/v1.elf; printf 'V2' > /tmp/v2.elf
curl -s -H "$H" -X PUT --data-binary @/tmp/v1.elf "$R/api/payloads?name=roll.elf" > /dev/null
curl -s -H "$H" -X PUT --data-binary @/tmp/v2.elf "$R/api/payloads?name=roll.elf" > /dev/null
contains "update keeps .old" "$(curl -s -H "$H" $R/api/payloads)" '"name":"roll.elf","size":2,'
contains "list shows hasOld" "$(curl -s -H "$H" $R/api/payloads | grep -o '"name":"roll.elf"[^}]*')" '"hasOld":true'
contains "rollback" "$(curl -s -H "$H" -X POST "$R/api/rollback?name=roll.elf")" '"ok":true'
check "rolled back to V1" "$(cat /tmp/agentroot/ps5_autoloader/roll.elf)" V1
check "newer kept as .old" "$(cat /tmp/agentroot/ps5_autoloader/roll.elf.old)" V2
check "rollback without .old" "$(curl -s -o /dev/null -w '%{http_code}' -H "$H" -X POST "$R/api/rollback?name=two.elf")" 404

# ---- apply a profile to autoload.txt
curl -s -H "$H" -X PUT --data-binary $'# Lam viec\n!500\nroll.elf\n' "$R/api/profile?id=work" > /dev/null
printf 'OLDAUTO\n' > /tmp/agentroot/ps5_autoloader/autoload.txt
contains "apply profile" "$(curl -s -H "$H" -X POST "$R/api/apply?profile=work")" '"ok":true'
check "autoload is the profile" "$(cat /tmp/agentroot/ps5_autoloader/autoload.txt | tr '\n' '|')" '# Lam viec|!500|roll.elf|'
check "old autoload kept as .bak" "$(cat /tmp/agentroot/ps5_autoloader/autoload.txt.bak)" OLDAUTO

# ---- keep running: reload a watched payload that stopped, not one the user stopped
printf 'x' > /tmp/agentroot/ps5_autoloader/sleepy.elf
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
kill $LOADER 2>/dev/null
exit $fail
