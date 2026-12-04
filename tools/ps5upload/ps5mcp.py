#!/usr/bin/env python3
"""Talk to PS5Upload's MCP control port (http://127.0.0.1:19113/mcp) from a script.

PS5Upload (github.com/phantomptr/ps5upload) runs an engine on the PC with an MCP
server. It answers only the PC itself, so run these scripts on that PC (in WSL,
Git Bash, or Windows Python). The tool names and arguments below were read from
PS5Upload v13.1.2's source (engine/crates/ps5upload-engine/src/mcp/tools/).

    python3 ps5mcp.py call TOOL ['{"json": "args"}']   any tool; prints its answer
    python3 ps5mcp.py frame [OUT.jpg] [MAX_WIDTH]       Remote Play picture -> file
    python3 ps5mcp.py keys up up cross ...              press buttons in order
    python3 ps5mcp.py tools                             list every tool name

Environment: PS5UPLOAD_MCP (default http://127.0.0.1:19113/mcp).
"""
import base64
import json
import os
import sys
import time
import urllib.request

URL = os.environ.get("PS5UPLOAD_MCP", "http://127.0.0.1:19113/mcp")
BUTTONS = ["cross", "circle", "square", "triangle", "up", "down", "left", "right",
           "l1", "r1", "l3", "r3", "options", "create", "touchpad", "ps"]
_ids = iter(range(1, 1 << 30))


def rpc(method, params=None):
    body = {"jsonrpc": "2.0", "id": next(_ids), "method": method}
    if params is not None:
        body["params"] = params
    request = urllib.request.Request(URL, data=json.dumps(body).encode(), method="POST", headers={
        "content-type": "application/json",
        "accept": "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-06-18",
    })
    with urllib.request.urlopen(request, timeout=120) as response:
        text = response.read().decode("utf-8", "replace")
    if text.lstrip().startswith("data:") or "\ndata:" in text:   # an SSE answer: take its JSON line
        text = next(line[5:].strip() for line in text.splitlines() if line.startswith("data:"))
    answer = json.loads(text)
    if "error" in answer:
        raise RuntimeError(f"{method}: {answer['error'].get('message', answer['error'])}")
    return answer["result"]


def call(tool, args=None):
    """tools/call; returns (data, images): data is the tool's JSON answer (or its text), images
    a list of (mime, bytes). Raises when the tool reports an error."""
    result = rpc("tools/call", {"name": tool, "arguments": args or {}})
    texts, images = [], []
    for part in result.get("content", []):
        if part.get("type") == "text":
            texts.append(part.get("text", ""))
        elif part.get("type") == "image":
            images.append((part.get("mimeType", "image/jpeg"), base64.b64decode(part.get("data", ""))))
    data = result.get("structuredContent")
    if data is None:
        joined = "\n".join(texts)
        try:
            data = json.loads(joined)
        except ValueError:
            data = joined
    if result.get("isError"):
        raise RuntimeError(f"{tool}: {data}")
    return data, images


def session():
    """(console, session id) of the running Remote Play stream."""
    data, _ = call("rp_session")
    host, sid = (data or {}).get("host"), (data or {}).get("session")
    if not host or sid is None:
        raise RuntimeError("No Remote Play stream: start one in PS5Upload (Play) or with the rp_start tool")
    return host, sid


def frame(out="frame.jpg", max_width=1280):
    fmt = "png" if out.lower().endswith(".png") else "jpeg"
    data, images = call("rp_frame", {"format": fmt, "max_width": int(max_width)})
    if not images:
        raise RuntimeError(f"rp_frame gave no picture: {data}")
    with open(out, "wb") as fh:
        fh.write(images[0][1])
    return out, data


def keys(names, hold_ms=100, gap_s=0.35):
    """Presses each button in turn (a name, or a+b for two at once), with a short gap."""
    console, sid = session()
    for name in names:
        buttons = name.lower().split("+")
        bad = [b for b in buttons if b not in BUTTONS]
        if bad:
            raise ValueError(f"unknown button {bad}; use: {' '.join(BUTTONS)}")
        call("rp_input", {"console": console, "session": sid, "buttons": buttons, "duration_ms": hold_ms})
        time.sleep(hold_ms / 1000 + gap_s)


def main(argv):
    if len(argv) < 2 or argv[1] in ("-h", "--help"):
        print(__doc__)
        return 0
    command = argv[1]
    if command == "tools":
        for tool in rpc("tools/list").get("tools", []):
            print(tool["name"])
    elif command == "call":
        args = json.loads(argv[3]) if len(argv) > 3 else {}
        data, images = call(argv[2], args)
        for n, (mime, raw) in enumerate(images):
            name = f"{argv[2]}-{n}.{'png' if 'png' in mime else 'jpg'}"
            open(name, "wb").write(raw)
            print(f"(picture saved: {name})", file=sys.stderr)
        print(data if isinstance(data, str) else json.dumps(data, indent=2, ensure_ascii=False))
    elif command == "frame":
        out, data = frame(argv[2] if len(argv) > 2 else "frame.jpg", argv[3] if len(argv) > 3 else 1280)
        age = data.get("frame_age_ms") if isinstance(data, dict) else None
        print(f"{out}" + (f" (frame age {age} ms)" if age is not None else ""))
    elif command == "keys":
        keys(argv[2:])
        print("sent: " + " ".join(argv[2:]))
    else:
        print(f"unknown command {command}; see --help", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except (RuntimeError, ValueError, OSError) as error:
        print(f"error: {error}", file=sys.stderr)
        sys.exit(1)
