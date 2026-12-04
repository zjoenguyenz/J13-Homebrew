#!/usr/bin/env python3
"""pki.py — install a homebrew .pkg on the PS5 through PS5Upload, without Debug Settings.

It asks PS5Upload's engine (MCP tool install_pkg) to install the package, the same
install the app's Install button starts, then follows it (install_wait) until the
console reports done or failed, and prints why when it failed.

    python3 pki.py /data/pkg/MyApp.pkg              a package already on the PS5
    python3 pki.py ~/Downloads/MyApp.pkg            a package on this PC (PS5Upload serves it)
    python3 pki.py https://example.com/MyApp.pkg    a link the PS5 can reach
    python3 pki.py MyApp.pkg --console 192.168.68.66 --timeout 1800

Needs PS5Upload running on this PC (its engine answers on 127.0.0.1:19113) and the
console added in PS5Upload. Meant for homebrew packages (apps), not games.
"""
import argparse
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ps5mcp import call  # noqa: E402


def source_of(text):
    if text.startswith(("http://", "https://")):
        return "url", text
    if text.startswith(("/data/", "/mnt/", "/user/")) and not os.path.exists(text):
        return "console_path", text
    path = os.path.abspath(os.path.expanduser(text))
    if not os.path.isfile(path):
        sys.exit(f"{text}: not a file on this PC, a path on the PS5 (/data/..., /mnt/usbN/...) or a link")
    return "host_file", path


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("package", help="path on the PS5, file on this PC, or https link")
    parser.add_argument("--console", default=os.environ.get("PS5_HOST", "192.168.68.66"),
                        help="the PS5 as PS5Upload knows it (default 192.168.68.66 or $PS5_HOST)")
    parser.add_argument("--timeout", type=int, default=1800, help="seconds to follow the install (default 1800)")
    args = parser.parse_args()

    kind, source = source_of(args.package)
    if not source.lower().endswith(".pkg") and kind != "url":
        sys.exit(f"{source}: not a .pkg")
    try:
        ready, _ = call("consoles_readiness", {"console": args.console})
        if isinstance(ready, dict) and ready.get("ready") is False:
            print(f"PS5Upload says the console is not ready: {ready}", file=sys.stderr)
    except RuntimeError as error:   # older engines: go on, install_pkg checks again
        print(f"(readiness not checked: {error})", file=sys.stderr)

    started, _ = call("install_pkg", {"console": args.console, "source_type": kind, "source": source})
    job = started.get("job") if isinstance(started, dict) else None
    if not job:
        sys.exit(f"install_pkg did not start: {started}")
    print(f"Installing {os.path.basename(source)} ({kind}) on {args.console}, job {job}")

    deadline = time.time() + args.timeout
    last = None
    while time.time() < deadline:
        answer, _ = call("install_wait", {"job": job, "timeout_s": 25})
        if not isinstance(answer, dict):
            print(answer)
            continue
        state = answer.get("install") or {}   # install_wait: {job, finished, waited_s, install: {phase, verdict, hint, reason}}
        line = " ".join(str(state[key]) for key in ("phase", "verdict") if state.get(key))
        if line and line != last:
            print(f"  {line}")
            last = line
        if answer.get("finished"):
            if state.get("phase") == "failed" or state.get("reason"):
                print(f"Failed: {state.get('reason') or state.get('verdict')}. {state.get('hint') or ''}".strip())
                return 1
            print("Installed. It is on the PS5's home screen.")
            return 0
    print(f"Still running after {args.timeout} s; follow it with: ./mcp.sh install_status '{{\"job\":\"{job}\"}}'")
    return 2


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (RuntimeError, OSError) as error:
        print(f"error: {error}", file=sys.stderr)
        sys.exit(1)
