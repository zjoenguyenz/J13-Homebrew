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
contains "local info is trusted" "$(curl -s $L/api/info)" '"paired":true'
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
for i in 1 2 3 4 5; do curl -s -o /dev/null -X POST -d '{"pin":"1"}' $R/api/pair; done
check "pairing locks after 5 wrong PINs" "$(curl -s -o /dev/null -w '%{http_code}' -X POST -d "{\"pin\":\"$PIN\"}" $R/api/pair)" 429
contains "local quit" "$(curl -s -X POST $L/api/quit)" '"ok":true'
sleep 0.3
check "agent gone after quit" "$(curl -s -o /dev/null -w '%{http_code}' -m 1 $L/api/info)" 000
kill $LOADER 2>/dev/null
exit $fail
