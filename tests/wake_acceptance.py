#!/usr/bin/env python3
"""Explicit live test of scheduled wake-ups: python3 tests/wake_acceptance.py /absolute/evidence/dir [--model p/id]

Uses the signed-in local Pi (Claude Code subscription by default) and is never part of CI. Each scenario
starts the real `pi` through scripts/pi-park in a hidden tmux session, on a scratch agent directory that loads
this checkout of Vibes, sends real prompts and lets the model choose its own tool calls. Nothing is mocked.

Every claim is checked independently of the model's words:
- the session JSONL (tool calls, wake entries, wake messages, assistant errors),
- files the woken turn writes, with timestamps compared to the scheduled time,
- the process table, sampled every 0.5s, proving no Pi process existed while parked,
- the launcher's conditions file.

Scenarios:
  timer_parked      wake by time after an explicit /park; Pi absent while parked; fires on time, not early
  pid_parked        wake when a background process exits, while parked
  path_parked       wake when a file appears, while parked
  autopark          real idle auto-park (--park-after 1) with a pending wake-up, then wake
  closed_tab        launcher killed while parked; wake-up came due; `pi --session` resume fires it
  dialog_open       wake-up comes due while a confirm dialog is open; it waits, then fires
  multi_turn        several user turns after wake turns (cache-breakpoint regression check)

The harness can tell broken from working: on 2026-12-04, timer_parked run against the launcher from before
wake support timed out waiting for the woken turn, and the process sampler must see Pi before parking or
the scenario fails, so it cannot pass by being blind.
"""
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LAUNCHER = ROOT / "scripts/pi-park"
args = sys.argv[1:]
assert args and os.path.isabs(args[0]), __doc__
EVIDENCE = Path(args[0])
MODEL = args[args.index("--model") + 1] if "--model" in args else "claude-code/claude-opus-5-5"
ONLY = args[args.index("--only") + 1].split(",") if "--only" in args else None
EVIDENCE.mkdir(parents=True, exist_ok=True)
REAL_AGENT = Path(os.environ.get("PI_CODING_AGENT_DIR", Path.home() / ".pi/agent"))
TMP = Path(os.environ.get("TMPDIR", "/tmp"))


def log(msg):
    line = f"[{time.strftime('%H:%M:%S')}] {msg}"
    print(line, flush=True)
    with (EVIDENCE / "run.log").open("a") as f:
        f.write(line + "\n")


class Scenario:
    def __init__(self, name):
        self.name = name
        self.dir = EVIDENCE / name
        shutil.rmtree(self.dir, ignore_errors=True)
        self.agent = self.dir / "agent"
        self.work = self.dir / "work"
        self.agent.mkdir(parents=True)
        self.work.mkdir()
        provider, model_id = MODEL.split("/", 1)
        (self.agent / "settings.json").write_text(json.dumps({
            "packages": [str(ROOT)], "defaultProvider": provider, "defaultModel": model_id,
            "defaultThinkingLevel": "medium",
        }))
        # Sign-in only; no personal settings or extensions.
        shutil.copy(REAL_AGENT / "auth.json", self.agent / "auth.json")
        (self.agent / "vibes.json").write_text(json.dumps({"features": {"update-status": False}}))
        self.tmux = f"wake-acc-{name}-{os.getpid()}"
        self.samples = []  # (time, [pi pids in this scenario])
        self.sampling = False
        self.checks = []

    # --- process table -------------------------------------------------------------------
    def pi_pids(self):
        """Pi processes this scenario's launcher started. Pi renames its process title to `pi`, so its
        arguments are not visible; identify it as a child of our launcher instead."""
        launcher = self.parent_launcher_pid()
        if launcher is None:
            return []
        out = subprocess.run(["ps", "-axo", "pid=,ppid=,args="], capture_output=True, text=True).stdout
        return [int(pid) for pid, ppid, *cmd in (l.split(None, 2) for l in out.splitlines())
                if ppid == launcher and cmd and cmd[0].split()[0] == "pi"]

    def start_sampling(self):
        self.sampling = True

        def run():
            while self.sampling:
                self.samples.append((time.time(), self.pi_pids()))
                time.sleep(0.5)
        threading.Thread(target=run, daemon=True).start()

    # --- terminal ---------------------------------------------------------------------------
    def launch(self, extra=""):
        cmd = (f"cd {shlex.quote(str(self.work))} && env PI_CODING_AGENT_DIR={shlex.quote(str(self.agent))} "
               f"{shlex.quote(str(LAUNCHER))} --session-dir {shlex.quote(str(self.agent / 'sessions'))} "
               f"--model {MODEL} --thinking medium {extra}; echo LAUNCHER-EXIT:$?; sleep 3600")
        subprocess.run(["tmux", "new-session", "-d", "-s", self.tmux, "-x", "200", "-y", "50", cmd], check=True)
        self.wait_screen(lambda s: "claude" in s.lower() or "%" in s, 60, "Pi started")
        time.sleep(3)

    def screen(self):
        return subprocess.run(["tmux", "capture-pane", "-p", "-t", self.tmux, "-S", "-300"], capture_output=True, text=True).stdout

    def send(self, text):
        subprocess.run(["tmux", "send-keys", "-t", self.tmux, "-l", text], check=True)
        time.sleep(0.4)
        subprocess.run(["tmux", "send-keys", "-t", self.tmux, "Enter"], check=True)

    def key(self, k):
        subprocess.run(["tmux", "send-keys", "-t", self.tmux, k], check=True)

    def wait_screen(self, pred, timeout, what):
        end = time.time() + timeout
        while time.time() < end:
            if pred(self.screen()):
                return
            time.sleep(0.5)
        raise AssertionError(f"timed out waiting for {what}")

    def wait(self, pred, timeout, what):
        end = time.time() + timeout
        while time.time() < end:
            value = pred()
            if value:
                return value
            time.sleep(0.5)
        raise AssertionError(f"timed out waiting for {what}")

    # --- session ----------------------------------------------------------------------------
    def session_file(self):
        files = list((self.agent / "sessions").rglob("*.jsonl"))
        return files[0] if files else None

    def entries(self):
        f = self.session_file()
        return [json.loads(l) for l in f.read_text().splitlines()] if f else []

    def wake_entries(self, op):
        return [e["data"] for e in self.entries() if e["type"] == "custom" and e.get("customType") == "wake" and e["data"]["op"] == op]

    def wake_messages(self):
        return [e for e in self.entries() if e["type"] == "custom_message" and e.get("customType") == "wake"]

    def tool_calls(self, name):
        calls = []
        for e in self.entries():
            m = e.get("message") or {}
            if m.get("role") == "assistant":
                calls += [c for c in m["content"] if c.get("type") == "toolCall" and c["name"] == name]
        return calls

    def assistant_errors(self):
        return [e["message"].get("errorMessage") for e in self.entries()
                if (e.get("message") or {}).get("role") == "assistant" and e["message"].get("stopReason") == "error"]

    def idle(self):
        """The last session entry is a final assistant message (no pending tool call)."""
        ms = [e["message"] for e in self.entries() if e["type"] == "message"]
        if not ms or ms[-1]["role"] != "assistant":
            return False
        return not any(c.get("type") == "toolCall" for c in ms[-1]["content"])

    def turn(self, text, timeout=180):
        before = len([e for e in self.entries() if e["type"] == "message"])
        self.send(text)
        self.wait(lambda: len([e for e in self.entries() if e["type"] == "message"]) > before and self.idle(), timeout, f"reply to {text[:40]!r}")
        time.sleep(1)

    def conditions_file(self):
        launcher = self.parent_launcher_pid()
        found = list(TMP.glob(f"pi-park.{launcher}.*.wakeon")) if launcher else []
        return found[0] if found else None

    def parent_launcher_pid(self):
        # The launcher re-execs itself as `/bin/zsh -d -f -i .../pi-park --session-dir <ours> ...`.
        out = subprocess.run(["ps", "-axo", "pid=,args="], capture_output=True, text=True).stdout
        for line in out.splitlines():
            pid, _, cmd = line.strip().partition(" ")
            if cmd.startswith("/bin/zsh") and str(LAUNCHER) in cmd and str(self.agent / "sessions") in cmd:
                return pid
        return None

    def parked_on_screen(self):
        lines = [l for l in self.screen().splitlines() if l.strip()]
        # The parked card's last row, or the plain line when no card is shown.
        return bool(lines) and ("any key resumes" in lines[-1] or "parked · any key wakes it" in lines[-1])

    # --- checks -----------------------------------------------------------------------------
    def check(self, ok, claim, evidence):
        self.checks.append({"ok": bool(ok), "claim": claim, "evidence": evidence})
        log(f"  {'PASS' if ok else 'FAIL'} {claim} :: {evidence}")

    def pi_absent_between(self, start, end):
        window = [(t, p) for t, p in self.samples if start <= t <= end]
        present = [(round(t - start, 1), p) for t, p in window if p]
        return window, present

    def finish(self):
        self.sampling = False
        (self.dir / "screen.txt").write_text(self.screen())
        (self.dir / "process-samples.json").write_text(json.dumps(self.samples))
        if self.session_file():
            shutil.copy(self.session_file(), self.dir / "session.jsonl")
        launcher = self.parent_launcher_pid()
        subprocess.run(["tmux", "kill-session", "-t", self.tmux], capture_output=True)
        if launcher:
            for p in TMP.glob(f"pi-park.{launcher}.*"):
                p.unlink(missing_ok=True)
        time.sleep(1)
        seen = sorted({pid for _, pids in self.samples for pid in pids})
        leftovers = [pid for pid in seen if subprocess.run(["kill", "-0", str(pid)], capture_output=True).returncode == 0]
        for pid in leftovers:
            subprocess.run(["kill", str(pid)])
        self.check(not leftovers, "cleanup: no Pi process left behind", f"Pi pids seen during the run {seen}, still alive {leftovers}")
        (self.dir / "checks.json").write_text(json.dumps(self.checks, indent=2))
        return all(c["ok"] for c in self.checks)


def park_now(s):
    s.send("/park")
    s.wait(lambda: s.parked_on_screen(), 60, "parked banner")
    return time.time()


def scheduled(s, index=-1):
    adds = s.wake_entries("add")
    assert adds, "the model scheduled no wake-up"
    return adds[index]["wake"]


def expect_parked_wake(s, parked_at, woke_check, timeout, deadline_check=None):
    """Pi absent from parking until the wake-up; then a woken turn that ran and passed woke_check."""
    s.wait(lambda: len(s.wake_messages()) >= 1 and s.idle(), timeout, "woken turn")
    woke_at = s.wake_messages()[-1]
    seen = next((t for t, p in s.samples if p), None)
    s.check(seen is not None and seen < parked_at, "the sampler saw Pi running before the park (guards against a blind sampler)",
            f"first seen at {seen}, parked at {parked_at:.1f}")
    gone = next(t for t, p in s.samples if t > parked_at and not p)
    first_relaunch = next((t for t, p in s.samples if t > gone and p), None)
    window, present = s.pi_absent_between(gone, (first_relaunch or time.time()) - 0.1)
    s.check(len(window) > 4 and not present, "no Pi process existed while parked",
            f"{len(window)} process-table samples over {round((first_relaunch or 0) - gone, 1)}s (Pi gone {round(gone - parked_at, 1)}s after the park banner), Pi pids seen: {present[:3]}")
    s.check(first_relaunch is not None, "the launcher relaunched Pi without any keypress", f"relaunch observed at +{round((first_relaunch or 0) - parked_at, 1)}s after parking")
    woke_check(first_relaunch)


# --------------------------------------------------------------------------------------------
def timer_parked(s):
    s.launch()
    s.start_sampling()
    s.turn('Schedule a wake-up 60 seconds from now. When woken, run `date +%s > woke.txt` and reply "woken". Do not sleep or poll.')
    calls = s.tool_calls("wake")
    s.check(calls, "the model chose the wake tool itself", json.dumps([c["arguments"] for c in calls]))
    w = scheduled(s)
    parked_at = park_now(s)
    cond = s.conditions_file()
    text = cond.read_text() if cond else ""
    s.check(f"at {-(-w['at'] // 1000)}" in text, "launcher was handed the scheduled time", repr(text))

    def woke(relaunch):
        written = int((s.work / "woke.txt").read_text().strip())
        s.check(relaunch >= w["at"] / 1000 - 0.01, "not woken early", f"relaunch {relaunch:.1f} vs scheduled {w['at']/1000:.1f}")
        s.check(written - w["at"] / 1000 <= 30, "woken turn ran within 30s of the scheduled time",
                f"woke.txt={written}, scheduled={w['at']/1000:.0f}, late by {written - w['at']/1000:.1f}s")
        done = s.wake_entries("done")
        s.check(done and done[-1]["reason"] == "time reached", "session records it done with reason", json.dumps(done))
    expect_parked_wake(s, parked_at, woke, 180)


def pid_parked(s):
    s.launch()
    s.start_sampling()
    s.turn('Run this exactly, detached: `nohup sh -c "sleep 50; echo job-finished > result.txt" >/dev/null 2>&1 & echo $!`. '
           'Then arrange to be woken when that process exits; do not sleep or poll. When woken, run `date +%s > woke.txt` and reply with the contents of result.txt.')
    w = scheduled(s)
    s.check("pid" in w, "the model scheduled on the process id", json.dumps(w))
    parked_at = park_now(s)
    job_alive_at_park = subprocess.run(["kill", "-0", str(w["pid"])], capture_output=True).returncode == 0
    s.check(job_alive_at_park, "the job was still running when Pi parked", f"pid {w['pid']}")

    def woke(relaunch):
        result_mtime = (s.work / "result.txt").stat().st_mtime
        s.check(relaunch >= result_mtime - 0.01 and relaunch - result_mtime < 10, "relaunched within 10s of the job finishing",
                f"result.txt written {result_mtime:.1f}, relaunch {relaunch:.1f}")
        done = s.wake_entries("done")
        s.check(done and done[-1]["reason"] == f"process {w['pid']} exited", "recorded reason is the process exit", json.dumps(done))
        final = [e["message"] for e in s.entries() if e["type"] == "message"][-1]
        text = "".join(c.get("text", "") for c in final["content"])
        s.check("job-finished" in text, "the woken turn read the job's output", text[:80])
    expect_parked_wake(s, parked_at, woke, 240)


def path_parked(s):
    s.launch()
    s.start_sampling()
    s.turn('Arrange to be woken when the file ready.flag appears in the current directory; do not sleep or poll. When woken, run `date +%s > woke.txt` and reply "seen".')
    w = scheduled(s)
    s.check("path" in w and w["path"].endswith("ready.flag"), "the model scheduled on the file", json.dumps(w))
    parked_at = park_now(s)
    time.sleep(20)
    s.check(not s.wake_messages(), "nothing fired before the file existed", "no wake message after 20s parked")
    (s.work / "ready.flag").write_text("")
    created = time.time()

    def woke(relaunch):
        s.check(0 <= relaunch - created < 10, "relaunched within 10s of the file appearing", f"{relaunch - created:.1f}s")
    expect_parked_wake(s, parked_at, woke, 120)


def autopark(s):
    s.launch("--park-after 1")
    s.start_sampling()
    s.turn('Schedule a wake-up 150 seconds from now. When woken, run `date +%s > woke.txt` and reply "auto".')
    w = scheduled(s)
    idle_from = time.time()
    s.wait(lambda: s.parked_on_screen(), 150, "auto-park")
    parked_at = time.time()
    s.check(parked_at - idle_from >= 55, "auto-parked on its own after about a minute idle", f"{parked_at - idle_from:.0f}s idle, no /park sent")
    s.check(parked_at < w["at"] / 1000, "parked before the wake-up was due", f"{w['at']/1000 - parked_at:.0f}s before")

    def woke(relaunch):
        written = int((s.work / "woke.txt").read_text().strip())
        s.check(relaunch >= w["at"] / 1000 - 0.01 and written - w["at"] / 1000 <= 30, "woken on time from auto-park",
                f"scheduled {w['at']/1000:.0f}, relaunch {relaunch:.0f}, woke.txt {written}")
    expect_parked_wake(s, parked_at, woke, 240)


def closed_tab(s):
    s.launch()
    s.start_sampling()
    s.turn('Schedule a wake-up 30 seconds from now. When woken, run `date +%s > woke.txt` and reply "resumed".')
    w = scheduled(s)
    park_now(s)
    launcher = s.parent_launcher_pid()
    subprocess.run(["tmux", "kill-session", "-t", s.tmux])  # Close the tab: SIGHUP to the launcher.
    closed_at = time.time()
    time.sleep(3)
    orphans = subprocess.run(["pgrep", "-P", launcher], capture_output=True, text=True).stdout.split() if launcher else []
    alive = subprocess.run(["kill", "-0", launcher], capture_output=True).returncode == 0 if launcher else False
    s.check(launcher and not alive and not orphans, "closing the tab ended the launcher and left no Pi", f"launcher {launcher} alive={alive}, children={orphans}")
    s.wait(lambda: time.time() > w["at"] / 1000 + 15, 120, "wake-up due")
    s.check(not s.wake_messages() and not (s.work / "woke.txt").exists(), "nothing fired while closed (expected: no process to fire it)", "no wake message, no woke.txt")
    # Resume as a person would, through the launcher.
    cmd = (f"cd {shlex.quote(str(s.work))} && env PI_CODING_AGENT_DIR={shlex.quote(str(s.agent))} {shlex.quote(str(LAUNCHER))} "
           f"--session-dir {shlex.quote(str(s.agent / 'sessions'))} --session {shlex.quote(str(s.session_file()))}; sleep 3600")
    subprocess.run(["tmux", "new-session", "-d", "-s", s.tmux, "-x", "200", "-y", "50", cmd], check=True)
    resumed_at = time.time()
    s.wait(lambda: s.wake_messages() and s.idle() and (s.work / "woke.txt").exists(), 180, "overdue wake on resume")
    s.check(True, "the overdue wake-up fired as soon as the session was resumed, with no prompt",
            f"woke.txt={(s.work / 'woke.txt').read_text().strip()}, resumed {resumed_at:.0f}")


def dialog_open(s):
    s.launch()
    s.start_sampling()
    s.turn('Schedule a wake-up 25 seconds from now. When woken, run `date +%s > woke.txt` and reply "after-dialog".')
    w = scheduled(s)
    s.send("/model")  # Pi's model selector: a modal that takes the keyboard.
    opened = time.time()
    time.sleep(3)
    (s.dir / "screen-modal-open.txt").write_text(s.screen())
    s.wait(lambda: time.time() > w["at"] / 1000 + 20, 120, "wake-up due while the selector is open")
    (s.dir / "screen-modal-still-open.txt").write_text(s.screen())
    s.key("Escape")
    closed = time.time()
    s.wait(lambda: (s.work / "woke.txt").exists() and s.idle(), 120, "woken turn")
    written = int((s.work / "woke.txt").read_text().strip())
    s.check(written >= w["at"] / 1000 - 1, "a wake-up that came due while a modal was open still ran", f"due {w['at']/1000:.0f}, modal open {opened:.0f}-{closed:.0f}, woke.txt {written}")
    s.check(len(s.wake_messages()) == 1 and len(s.wake_entries("done")) == 1, "it fired exactly once", f"{len(s.wake_messages())} wake messages")


def multi_turn(s):
    s.launch()
    s.start_sampling()
    for i in range(3):
        s.turn(f'Schedule a wake-up 5 seconds from now with note "say tick{i}". When woken, reply tick{i}.')
        s.wait(lambda: len(s.wake_messages()) > i and s.idle(), 60, f"tick{i}")
        s.turn(f"reply with the word tock{i}")
    errors = s.assistant_errors()
    s.check(not errors, "no provider errors across 3 wake turns and 6 user turns", json.dumps(errors)[:300])
    s.check(len(s.wake_messages()) == 3, "three wake-ups, three wake messages", str(len(s.wake_messages())))


SCENARIOS = [timer_parked, pid_parked, path_parked, autopark, closed_tab, dialog_open, multi_turn]
revision = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
dirty = subprocess.run(["git", "status", "--porcelain", "extensions", "scripts"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
pi_version = subprocess.run(["pi", "--version"], capture_output=True, text=True).stdout.strip()
log(f"revision {revision} dirty={bool(dirty)} pi {pi_version} model {MODEL} thinking medium")
results = {}
for scenario in SCENARIOS:
    if ONLY and scenario.__name__ not in ONLY:
        continue
    log(f"== {scenario.__name__}")
    s = Scenario(scenario.__name__)
    try:
        scenario(s)
    except Exception as error:  # noqa: BLE001 - record it and run the next scenario
        s.check(False, "scenario completed", f"{type(error).__name__}: {error}")
    finally:
        results[scenario.__name__] = s.finish()
(EVIDENCE / "summary.json").write_text(json.dumps({"revision": revision, "pi": pi_version, "model": MODEL, "results": results}, indent=2))
log(json.dumps(results))
sys.exit(0 if all(results.values()) else 1)
