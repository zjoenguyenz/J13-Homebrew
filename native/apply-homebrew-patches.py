#!/usr/bin/env python3
# J13PS Homebrew framework patches (Claude, 2026-12-04). Run from the ps5-react root
# of a CLEAN framework copy (tools/wsl-build-homebrew.sh does this).
#
# 1. J13PS Agent: copy native/agent/j13ps-agent.c into the framework's payload
#    folder, build it with the other payloads (tools/build_ps5.py) and ship
#    j13ps-agent.elf in the app folder.
# 2. Start hook: Packages.install({path: "/data/j13ps-hb/agent/start.pkg"}) sends
#    j13ps-agent.elf to the payload loader (127.0.0.1:9021) with "AGENT1\n8891\n",
#    exactly as the framework sends pkg-installer.elf for a package. The agent
#    answers "started ..." / "ok" and detaches, so the install task completes.
#
# The anchors are the ones the branch patch (j13ps-branch-claude) used on the
# same framework version; each replacement asserts its anchor exists once.
import pathlib, shutil, sys

here = pathlib.Path(__file__).resolve().parent
root = pathlib.Path.cwd()
if not (root / "native/ps5/package_installer.cpp").exists():
    sys.exit("run from the ps5-react root")

shutil.copy2(here / "agent/j13ps-agent.c", root / "native/ps5/payloads/j13ps-agent.c")

p = root / "native/ps5/package_installer.cpp"; s = p.read_text()
old = '''int submit(Job& job, std::string& error) {
  return payload_loader::send("pkg-installer.elf",'''
new = '''int submit(Job& job, std::string& error) {
  // J13PS Agent (Claude, 2026-12-04): "/data/j13ps-hb/agent/start.pkg" starts j13ps-agent.elf.
  if (job.path == "/data/j13ps-hb/agent/start.pkg") {
    return payload_loader::send("j13ps-agent.elf", "AGENT1\\n8891\\n", 30'000'000, "Agent.start", error);
  }
  return payload_loader::send("pkg-installer.elf",'''
if "j13ps-agent.elf" not in s:
    assert s.count(old) == 1, "package_installer.cpp: submit() anchor not found"
    p.write_text(s.replace(old, new))

p = root / "tools/build_ps5.py"; s = p.read_text()
if "j13ps-agent.elf" not in s:
    old = '''    # RAR sets extract in a payload of their own'''
    assert s.count(old) == 1, "build_ps5.py: payload build anchor not found"
    s = s.replace(old, '''    agent = BUILD / "j13ps-agent.elf"
    run([sdk / "bin/prospero-clang", "-std=gnu11", "-O2", "-Wall", "-Wextra", "-Werror", "-o", agent,
         ROOT / "native/ps5/payloads/j13ps-agent.c"], env=env, log=BUILD / "j13ps-agent.log")
''' + old)
    old2 = '''    shutil.copy2(installer, app / "pkg-installer.elf")'''
    assert s.count(old2) == 1, "build_ps5.py: installer copy anchor not found"
    s = s.replace(old2, old2 + '''\n    shutil.copy2(agent, app / "j13ps-agent.elf")''')
    p.write_text(s)

print("J13PS Homebrew patches applied (agent payload + start hook)")
