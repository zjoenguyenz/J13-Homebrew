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
shutil.copytree(here / "agent/sqlite", root / "native/ps5/payloads/sqlite", dirs_exist_ok=True)   # agent 0.6: Welcome Hub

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
# Agent build: SQLite (third-party, -w) as its own object, the agent itself with -Werror.
AGENT_BUILD = '''    agent = BUILD / "j13ps-agent.elf"
    sqlite_obj = BUILD / "j13ps-sqlite3.o"
    payloads = ROOT / "native/ps5/payloads"
    if not sqlite_obj.exists() or sqlite_obj.stat().st_mtime < (payloads / "sqlite/sqlite3.c").stat().st_mtime:
        run([sdk / "bin/prospero-clang", "-c", "-O2", "-w", "-DSQLITE_THREADSAFE=0", "-DSQLITE_OMIT_LOAD_EXTENSION",
             "-o", sqlite_obj, payloads / "sqlite/sqlite3.c"], env=env, log=BUILD / "j13ps-sqlite.log")
    run([sdk / "bin/prospero-clang", "-std=gnu11", "-O2", "-Wall", "-Wextra", "-Werror", "-o", agent,
         payloads / "j13ps-agent.c", sqlite_obj], env=env, log=BUILD / "j13ps-agent.log")
'''
OLD_AGENT_BUILD = '''    agent = BUILD / "j13ps-agent.elf"
    run([sdk / "bin/prospero-clang", "-std=gnu11", "-O2", "-Wall", "-Wextra", "-Werror", "-o", agent,
         ROOT / "native/ps5/payloads/j13ps-agent.c"], env=env, log=BUILD / "j13ps-agent.log")
'''
if OLD_AGENT_BUILD in s:   # a framework copy patched before agent 0.6
    s = s.replace(OLD_AGENT_BUILD, AGENT_BUILD)
    p.write_text(s)
if "j13ps-agent.elf" not in s:
    old = '''    # RAR sets extract in a payload of their own'''
    assert s.count(old) == 1, "build_ps5.py: payload build anchor not found"
    s = s.replace(old, AGENT_BUILD + old)
    old2 = '''    shutil.copy2(installer, app / "pkg-installer.elf")'''
    assert s.count(old2) == 1, "build_ps5.py: installer copy anchor not found"
    s = s.replace(old2, old2 + '''\n    shutil.copy2(agent, app / "j13ps-agent.elf")''')
    p.write_text(s)

print("J13PS Homebrew patches applied (agent payload + start hook)")
