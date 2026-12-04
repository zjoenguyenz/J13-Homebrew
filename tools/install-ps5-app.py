#!/usr/bin/env python3
"""Install a homebrew app folder on a jailbroken PS5 without Debug Settings.

How it works: the app folder (e.g. PPSA99421/ with eboot.bin and sce_sys/) is
copied over FTP into /data/homebrew/<TITLE ID>/. ShadowMountPlus, running on
the PS5, sees the new folder, waits until it stops changing, mounts it and
registers the title on the home screen. Nothing is installed through Debug
Settings and no .pkg is needed.

Updating: each file is written under a temporary name and then renamed over
the old one, so an update never leaves a half-written app behind. Close the
app on the PS5 first; reopen it after the update.

Needs: Python 3.8+, an FTP server on the PS5 (ftpsrv on port 2121 here), and
ShadowMountPlus running (it is in Payload Manager's autoload list).

    python install-ps5-app.py PPSA99421.zip            # zip from the ps5-react build
    python install-ps5-app.py path/to/PPSA99421         # or the folder itself
    python install-ps5-app.py PPSA99421.zip --ps5 192.168.68.66 --port 2121
"""
import argparse
import ftplib
import io
import os
import re
import sys
import tempfile
import time
import zipfile

HOMEBREW = "/data/homebrew"
SMP_LOG = "/data/shadowmount/debug.log"


def find_app(root):
    """The folder holding eboot.bin and sce_sys/param.json, and its title ID."""
    for folder, dirs, files in os.walk(root):
        if "eboot.bin" in files and os.path.isfile(os.path.join(folder, "sce_sys", "param.json")):
            title = os.path.basename(folder.rstrip("/\\"))
            if not re.fullmatch(r"[A-Z]{4}\d{5}", title):
                with open(os.path.join(folder, "sce_sys", "param.json"), encoding="utf-8") as fh:
                    match = re.search(r'"titleId"\s*:\s*"([A-Z]{4}\d{5})"', fh.read())
                if not match:
                    sys.exit(f"{folder}: no title ID in the folder name or sce_sys/param.json")
                title = match.group(1)
            return folder, title
    sys.exit(f"{root}: no app folder (eboot.bin + sce_sys/param.json) found")


def connect(host, port):
    ftp = ftplib.FTP()
    ftp.connect(host, port, timeout=30)
    ftp.login()
    return ftp


def mkdir(ftp, path):
    try:
        ftp.mkd(path)
    except ftplib.error_perm:
        pass  # already there


def upload(ftp, folder, dest):
    count = size = 0
    for current, dirs, files in os.walk(folder):
        rel = os.path.relpath(current, folder)
        remote = dest if rel == "." else f"{dest}/{rel.replace(os.sep, '/')}"
        mkdir(ftp, remote)
        for name in files:
            local = os.path.join(current, name)
            temp = f"{remote}/.{name}.new"
            with open(local, "rb") as fh:
                ftp.storbinary(f"STOR {temp}", fh)
            try:
                ftp.delete(f"{remote}/{name}")
            except ftplib.error_perm:
                pass  # new file
            ftp.rename(temp, f"{remote}/{name}")
            count += 1
            size += os.path.getsize(local)
    return count, size


def smp_lines(ftp, title):
    buf = io.BytesIO()
    try:
        ftp.retrbinary(f"RETR {SMP_LOG}", buf.write)
    except ftplib.error_perm:
        return []
    return [line for line in buf.getvalue().decode("utf-8", "replace").splitlines() if title in line]


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("app", help="the app's .zip from the build, or its folder")
    parser.add_argument("--ps5", default="192.168.68.66", help="PS5 address (default: 192.168.68.66)")
    parser.add_argument("--port", type=int, default=2121, help="PS5 FTP port (default: 2121)")
    parser.add_argument("--wait", type=int, default=90, help="seconds to wait for ShadowMountPlus (default: 90)")
    args = parser.parse_args()

    with tempfile.TemporaryDirectory() as scratch:
        root = args.app
        if zipfile.is_zipfile(root):
            with zipfile.ZipFile(root) as archive:
                archive.extractall(scratch)
            root = scratch
        folder, title = find_app(root)
        dest = f"{HOMEBREW}/{title}"
        ftp = connect(args.ps5, args.port)
        before = len(smp_lines(ftp, title))
        mkdir(ftp, HOMEBREW)
        started = time.time()
        count, size = upload(ftp, folder, dest)
        print(f"Copied {count} files ({size / 1e6:.1f} MB) to {dest} in {time.time() - started:.1f} s")

        # ShadowMountPlus installs a new title once its folder is stable; an update of an
        # installed title needs nothing more (the folder is mounted as it is).
        deadline = time.time() + args.wait
        while time.time() < deadline:
            new = smp_lines(ftp, title)[before:]
            done = [line for line in new if "installed game" in line or "AppInstallAll" in line]
            failed = [line for line in new if "FAIL" in line.upper() or "ERROR" in line.upper()]
            if failed:
                print("ShadowMountPlus reported a problem:\n  " + "\n  ".join(failed))
                return 1
            if done:
                print("ShadowMountPlus installed it:\n  " + "\n  ".join(done))
                return 0
            time.sleep(5)
        print("No new install line from ShadowMountPlus. If the app was already installed, this was an "
              "update and is done: reopen the app. Otherwise check that ShadowMountPlus is running.")
        ftp.quit()
        return 0


if __name__ == "__main__":
    sys.exit(main())
