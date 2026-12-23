"""Real-PTY launcher checks. Run with python3 -m unittest discover -s tests -p test_park_terminal.py."""
import base64
import fcntl
import hashlib
import json
import re
import os
from pathlib import Path
import pty
import select
import shlex
import subprocess
import signal
import struct
import sys
import tempfile
import termios
import time
import unittest

WRAPPER = Path(__file__).resolve().parents[1] / "scripts/pi-park"
PARK_BIN = WRAPPER.parent / "park-bin"
ROWS, COLUMNS = 24, 60
ENTER_ALT, LEAVE_ALT = b"\x1b[?1049h", b"\x1b[?1049l"
RESUME_TOKEN = "park-terminal-test-token-0123456789"
RESUME_REPORT = re.compile(rb"\x1b\]7577;([^\x1b]*):mac=([0-9a-f]{64})\x1b\\")
EDITOR_TOP = ("╭" + "─" * (COLUMNS - 2) + "╮").encode()
# The fake Pi records whether the launcher asked the park extension to hold its first frames.


class ParkTerminalTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="park-terminal-")
        self.root = Path(self.temp.name)
        self.log = self.root / "runs.jsonl"
        self.startup_log = self.root / "startup"
        (self.root / ".zshenv").write_text(f"print env >> {shlex.quote(str(self.startup_log))}\n")
        (self.root / ".zshrc").write_text("exit 99\n")
        (self.root / ".zprofile").write_text("exit 99\n")
        fake = self.root / "pi"
        fake.write_text(f"#!{sys.executable}\n" + '''import fcntl, json, os, select, signal, struct, sys, termios, time, tty
from pathlib import Path
log = Path(os.environ["PARK_TEST_LOG"])
if os.environ.get("PARK_TEST_FAIL"):
    print("Error: Unknown option: --bogus", file=sys.stderr)
    sys.exit(1)
# Like Pi while it loads: input typed now waits in the terminal until Pi reads it.
time.sleep(float(os.environ.get("PARK_TEST_LOAD_SECONDS", "0")))
old = termios.tcgetattr(0)
# Like Pi, keep input typed before the mode change (setcbreak's default flushes it).
tty.setcbreak(0, termios.TCSANOW)
# Like Pi's TUI, restore input mode when the parent shell resumes us.
def continued(*_):
    tty.setcbreak(0, termios.TCSANOW)
    # Unbuffered: print() here raises "reentrant call" if SIGCONT lands mid-print.
    os.write(1, b"PI-CONTINUED\\n")
signal.signal(signal.SIGCONT, continued)
# Like the park extension on session_start: tells the launcher Pi has started.
Path(os.environ["PI_PARK_FILE"] + ".started").write_text("")
with log.open("a") as f:
    f.write(json.dumps(dict(pid=os.getpid(), ppid=os.getppid(), group=os.getpgrp(),
        foreground=os.tcgetpgrp(0), wrapper=os.environ["PI_PARK_WRAPPER_PID"],
        park=os.environ["PI_PARK_FILE"], args=sys.argv[1:], cwd=os.getcwd(),
        hold=os.environ.get("PI_PARK_HOLD"),
        draft=(Path(os.environ["PI_PARK_FILE"] + ".draft").read_text()
               if Path(os.environ["PI_PARK_FILE"] + ".draft").exists() else None))) + "\\n")
print("\\033]0;pi - transparent-test\\007", end="", flush=True)
if os.environ.get("PARK_TEST_STDERR"):
    print("RUNTIME-STDERR", file=sys.stderr, flush=True)
try:
    # Like Pi's event loop, never block in read: now and then Python runs the SIGCONT handler only
    # once a blocking read returns, so PI-CONTINUED would wait for the next key.
    # select alone is not enough: after a resume it reports the terminal readable once with no input.
    def key_waiting():
        readable = select.select([0], [], [], 0.05)[0]
        return readable and struct.unpack("i", fcntl.ioctl(0, termios.FIONREAD, bytes(4)))[0]
    while not key_waiting():
        pass
    key = os.read(0, 1)
finally:
    termios.tcsetattr(0, termios.TCSANOW, old)
    # Like fullscreen Pi on exit: leave the alternate screen it drew on.
    if os.environ.get("PARK_TEST_FULLSCREEN"):
        print("\\033[?1049l", end="", flush=True)
if key == b"p":
    # Like the park extension: the card the waiter shows, and an unsent draft.
    if os.environ.get("PARK_TEST_CARD"):
        card = os.environ["PI_PARK_FILE"] + ".card"
        Path(card).write_bytes(b"\\0".join(s.encode() for s in [
            "3", os.environ["PARK_TEST_CARD"], "card-title", os.getcwd(), "model-x • high", "", "", "", ""]))
        # Like the extension: the arc drawn ahead at a few widths, one part per row.
        Path(card + ".d").mkdir()
        extra = ("\\n".join("\\x1b[38;5;245m" + (" word" * 10) + "\\x1b[0m" for _ in range(40)) + "\\n"
                 if os.environ.get("PARK_TEST_LARGE_CARD") else "")
        for width in (30, 40, 60):
            Path(card + f".d/{width}").write_bytes(b"\\0".join(s.encode() for s in [
                "F\x1f the first prompt", "U\x1f the latest prompt", "T\x1f  \u258f \u203a $ git push",
                f"R\x1f{extra} the end of the latest reply at {width}"]))
        Path(os.environ["PI_PARK_FILE"] + ".draft").write_text("half")
    # Like the park extension: the command a terminal restart resumes, cwd first.
    Path(os.environ["PI_PARK_FILE"] + ".resume").write_bytes(b"\\0".join(
        s.encode() for s in [os.getcwd(), "pi", "--session", "01a27f32-6112-7474-8223-0e9535c14a64"]))
    Path(os.environ["PI_PARK_FILE"]).write_bytes(b"\\0".join(
        s.encode() for s in [os.getcwd(), "transparent-test", "/test-session.jsonl",
                            "--session", "/test-session.jsonl"]))
elif key == b"e":
    sys.exit(7)
''')
        fake.chmod(0o755)
        self.agent_dir = self.root / "agent"
        self.agent_dir.mkdir()
        # A real parent shell is needed to exercise Ctrl-Z and fg, not an orphaned
        # session-leader wrapper whose SIGTSTP the kernel would ignore.
        self.shell, self.fd = pty.fork()
        if self.shell == 0:
            env = {**os.environ, "PATH": f"{self.root}:{os.environ['PATH']}",
                   "PARK_TEST_LOG": str(self.log), "ZDOTDIR": str(self.root),
                   "PI_CODING_AGENT_DIR": str(self.agent_dir),
                   "TERM": "xterm", "PS1": "PARK-TEST> ", "OSC7577_TOKEN": RESUME_TOKEN}
            env.pop("PI_PARK_PLACEHOLDER", None)
            os.execve("/bin/zsh", ["zsh", "-d", "-f", "-i"], env)
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLUMNS, 0, 0))
        self.output = b""
        self.addCleanup(self.close_terminal)
        self.wait_for(lambda: b"PARK-TEST> " in self.output)

    def launch(self, args="--test-flag 'two words'", env=""):
        self.mark = len(self.output)
        self.send(f"cd {shlex.quote(str(self.root))} && {env} {shlex.quote(str(WRAPPER))} {args}; print WRAPPER-EXIT:$?\n".encode())

    def launched(self):
        """Output since the last launch, without the shell's echo of the command line."""
        # zsh redraws a command line that wraps at COLUMNS without newlines, so the echo can split
        # any text in it (how depends on the checkout path); its first newline ends the echo.
        output = self.output[self.mark:]
        return output[output.find(b"\n") + 1:]

    def runs(self):
        if not self.log.exists():
            return []
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    def send(self, data):
        os.write(self.fd, data)

    def wait_for(self, predicate):
        # agent-default (not a user rule): 2026-10-23. Bound a stuck PTY test.
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if select.select([self.fd], [], [], 0.05)[0]:
                try:
                    self.output += os.read(self.fd, 65536)
                except OSError:
                    break
            if predicate():
                return
        self.fail(f"PTY condition timed out: {self.output!r}")

    def close_terminal(self):
        for run in self.runs():
            for pid in (run["pid"], int(run["wrapper"])):
                try:
                    os.kill(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            for suffix in ("", ".wake", ".draft", ".started", ".resume", ".waiter", ".card"):
                Path(run["park"] + suffix).unlink(missing_ok=True)
        try:
            os.kill(self.shell, signal.SIGKILL)
        except ProcessLookupError:
            pass
        os.close(self.fd)
        os.waitpid(self.shell, 0)
        self.temp.cleanup()

    def start(self):
        self.launch()
        self.wait_for(lambda: len(self.runs()) == 1)

    def assert_foreground(self, run):
        self.assertEqual(run["ppid"], int(run["wrapper"]), "park parent-PID guard must still work")
        self.assertEqual(run["foreground"], run["group"])
        self.assertEqual(run["group"], run["pid"], "Pi, not the wrapper, must lead the foreground group")
        self.assertEqual(self.startup_log.read_text(), "env\n", "re-entry must not load user startup files again")

    def test_foreground_input_and_exit_status(self):
        self.start()
        self.assert_foreground(self.runs()[0])
        self.assertEqual(self.runs()[0]["args"], ["--test-flag", "two words"])
        self.send(b"e")
        self.wait_for(lambda: b"WRAPPER-EXIT:7" in self.output)

    def test_park_and_wake_by_key_or_file(self):
        self.start()
        self.assert_foreground(self.runs()[0])
        for wake in ("key", "file"):
            count = len(self.runs())
            self.send(b"p")
            previous = self.output.count(b"parked ")
            self.wait_for(lambda: self.output.count(b"parked ") > previous)
            # The launcher announces the park, then hands the terminal to its waiter.
            waiter, _ = self.waiter()
            self.wait_for(lambda: os.tcgetpgrp(self.fd) == waiter)
            if wake == "key":
                self.send(b"x")
            else:
                Path(self.runs()[-1]["park"] + ".wake").touch()
            self.wait_for(lambda: len(self.runs()) == count + 1)
            self.assert_foreground(self.runs()[-1])
            self.assertEqual(self.runs()[-1]["args"], ["--session", "/test-session.jsonl"])
        self.send(b"e")
        self.wait_for(lambda: b"WRAPPER-EXIT:7" in self.output)

    def resume_reports(self):
        """Program Resume reports since the last launch, as dicts, after checking each mac."""
        reports = []
        for body, mac in RESUME_REPORT.findall(self.launched()):
            self.assertEqual(hashlib.sha256(body + b":" + RESUME_TOKEN.encode()).hexdigest(), mac.decode())
            fields = dict(pair.split("=", 1) for pair in body.decode().split(":"))
            if "argv" in fields:
                fields["argv"] = [base64.b64decode(arg).decode() for arg in fields["argv"].split(",")]
                fields["cwd"] = base64.b64decode(fields["cwd"]).decode()
            reports.append(fields)
        return reports

    def waiter(self):
        """PID and command line of the parked launcher's waiter, once it is running."""
        path = Path(self.runs()[-1]["park"] + ".waiter")
        self.wait_for(lambda: path.exists() and path.read_text())
        pid = int(path.read_text())
        with os.popen(f"ps -o args= -p {pid}") as ps:
            return pid, ps.read().strip()

    def test_parked_session_reports_how_to_resume_it(self):
        self.start()
        self.assertEqual(self.resume_reports(), [], "the launcher reports nothing while Pi runs")
        self.send(b"p")
        self.wait_for(lambda: len(self.resume_reports()) == 1)
        waiter, command = self.waiter()
        # Rex trusts the report only from zsh running the file pi finds on PATH, without flags.
        self.assertEqual(command, f"/bin/zsh {PARK_BIN / 'pi'} --pi-park-wait")
        report = self.resume_reports()[0]
        self.assertEqual(report["pid"], str(waiter))
        self.assertLessEqual(abs(int(report["time"]) - time.time()), 60)
        self.assertEqual(report["argv"], ["pi", "--session", "01a27f32-6112-7474-8223-0e9535c14a64"])
        self.assertEqual(Path(report["cwd"]).resolve(), self.root.resolve())
        # Waking clears the record before the relaunched Pi reports its own.
        self.send(b"x")
        self.wait_for(lambda: len(self.runs()) == 2)
        self.assert_foreground(self.runs()[-1])
        self.assertEqual([r.get("clear") for r in self.resume_reports()], [None, "1"])
        self.assertEqual(self.resume_reports()[1]["pid"], str(waiter))
        # Ending the parked session on purpose clears the record too.
        self.send(b"p")
        self.wait_for(lambda: len(self.resume_reports()) == 3)
        self.send(b"\x03")
        self.wait_for(lambda: b"WRAPPER-EXIT:130" in self.output)
        self.assertEqual([r.get("clear") for r in self.resume_reports()], [None, "1", None, "1"])

    def test_park_bin_holds_only_a_pi_link_to_the_launcher(self):
        # shell/zshrc.vibes puts it first on PATH, so `pi --session <id>` from a terminal
        # restart reopens through the launcher.
        self.assertEqual(os.readlink(PARK_BIN / "pi"), "../pi-park")
        self.assertEqual(os.listdir(PARK_BIN), ["pi"])

    def test_terminal_hangup_keeps_the_parked_record(self):
        self.start()
        wrapper = int(self.runs()[0]["wrapper"])
        self.send(b"p")
        self.wait_for(lambda: len(self.resume_reports()) == 1)
        waiter, _ = self.waiter()
        # Like a terminal hangup: the kernel signals the foreground group (the waiter), and the
        # user's shell signals its job (the launcher).
        os.killpg(os.tcgetpgrp(self.fd), signal.SIGHUP)
        os.kill(wrapper, signal.SIGHUP)
        self.wait_for(lambda: b"WRAPPER-EXIT:" in self.launched())
        self.wait_for(lambda: os.system(f"kill -0 {waiter} 2>/dev/null") != 0)
        self.assertEqual([r.get("clear") for r in self.resume_reports()], [None])

    def test_closing_the_terminal_while_pi_runs_removes_the_launchers_files(self):
        self.start()
        run = self.runs()[0]
        park = Path(run["park"])
        self.assertTrue(Path(run["park"] + ".started").exists())
        # Like closing the tab: the kernel signals Pi, the user's shell signals its job (the launcher).
        os.killpg(os.tcgetpgrp(self.fd), signal.SIGHUP)
        os.kill(int(run["wrapper"]), signal.SIGHUP)
        self.wait_for(lambda: b"WRAPPER-EXIT:" in self.launched())
        self.assertEqual(sorted(park.parent.glob(park.name + "*")), [])

    def test_a_launcher_removes_files_left_by_launchers_that_are_gone(self):
        tmp = self.root / "tmp"
        tmp.mkdir()
        gone = subprocess.Popen(["true"])
        gone.wait()
        left = [tmp / f"pi-park.{gone.pid}.123.started", tmp / f"pi-park.{gone.pid}.123.resume", tmp / f"pi-park.{gone.pid}.123"]
        for path in left:
            path.write_text("")
        (tmp / f"pi-park.{gone.pid}.123.card.d").mkdir()
        (tmp / f"pi-park.{gone.pid}.123.card.d/80").write_text("")
        # A running launcher's files, and files that only look alike, stay.
        kept = [tmp / f"pi-park.{os.getpid()}.456.started", tmp / "pi-park.notes", tmp / f"pi-park.{gone.pid}.x"]
        for path in kept:
            path.write_text("")
        self.launch(env=f"TMPDIR={shlex.quote(str(tmp))}")
        self.wait_for(lambda: len(self.runs()) == 1)
        own = Path(self.runs()[0]["park"]).name
        self.assertEqual(sorted(p.name for p in tmp.iterdir() if not p.name.startswith(own)), sorted(p.name for p in kept))

    def test_control_c_reaches_pi(self):
        self.start()
        self.assert_foreground(self.runs()[0])
        self.send(b"\x03")
        self.wait_for(lambda: b"WRAPPER-EXIT:130" in self.output)

    def test_control_z_and_fg_resume_the_same_pi(self):
        self.start()
        run = self.runs()[0]
        self.assert_foreground(run)
        for count in (1, 2):
            self.send(b"\x1a")
            self.wait_for(lambda: b"suspended" in self.output and os.tcgetpgrp(self.fd) == self.shell)
            self.send(b"fg; print RESUMED-EXIT:$?\n")
            self.wait_for(lambda: self.output.count(b"PI-CONTINUED") == count
                          and os.tcgetpgrp(self.fd) == run["group"])
        self.send(b"e")
        self.wait_for(lambda: b"RESUMED-EXIT:7" in self.output)
        self.assertEqual(len(self.runs()), 1)

    def test_placeholder_is_painted_before_pi_and_left_after_exit(self):
        self.launch(args="", env="PARK_TEST_LOAD_SECONDS=0.5 PARK_TEST_FULLSCREEN=1")
        self.wait_for(lambda: f"\x1b[{ROWS - 2};3H".encode() in self.launched())
        # The cursor waits inside the editor box, on the row below its top border.
        self.assertIn(EDITOR_TOP, self.launched())
        self.assertIn(b"\x1b[2m\xe2\x95\xad", self.launched(), "the border is faint text in the terminal's colours")
        self.assertNotIn(b"/park-terminal-", self.launched(), "the footer row stays empty")
        self.assertIn(f"\x1b[{ROWS - 2};3H\x1b[7m \x1b[27m\x1b[?25l".encode(), self.launched(),
                      "like Pi, a reverse-video block stands in for the hidden terminal cursor")
        self.assertLess(self.launched().find(ENTER_ALT), self.launched().find(EDITOR_TOP))
        # Typed while Pi loads: the terminal shows it in the box, and Pi reads it once ready.
        self.send(b"e")
        self.wait_for(lambda: f"\x1b[{ROWS - 2};3He".encode() in self.launched())
        self.assertEqual(self.runs(), [], "the key must arrive before Pi has started")
        self.wait_for(lambda: b"WRAPPER-EXIT:7" in self.output)
        self.assertEqual(self.runs()[0]["hold"], "1", "Pi is asked to hold its first frames")
        after = self.launched()
        # Pi left the alternate screen itself; leaving it again would put the cursor back over
        # the transcript Pi printed.
        self.assertEqual(after.count(LEAVE_ALT), 1)
        self.assertLess(after.find(EDITOR_TOP), after.find(LEAVE_ALT))
        self.assertNotIn(b"Press any key.", after)

    def test_errors_before_pi_draws_stay_up_until_a_key(self):
        self.launch(args="", env="PARK_TEST_FAIL=1")
        self.wait_for(lambda: b"Press any key." in self.launched())
        after = self.launched()
        error = after.find(b"Error: Unknown option: --bogus")
        self.assertLess(after.find(EDITOR_TOP), error, "the error is printed live over the placeholder")
        self.assertIn(b"Pi exited (status 1)", after)
        self.assertNotIn(b"WRAPPER-EXIT:1", after)
        self.send(b"x")
        self.wait_for(lambda: b"WRAPPER-EXIT:1" in self.launched())
        after = self.launched()
        self.assertLess(after.find(b"Press any key."), after.rfind(LEAVE_ALT))
        self.assertIn(b"\x1b[?25h" + LEAVE_ALT, after, "the terminal cursor comes back")
        self.assertLess(after.rfind(LEAVE_ALT), after.find(b"WRAPPER-EXIT:1"))
        self.assertEqual(list(self.root.glob("pi-park.*")), [])

    def test_pi_stderr_stays_on_the_terminal(self):
        self.launch(args="", env="PARK_TEST_STDERR=1")
        self.wait_for(lambda: b"RUNTIME-STDERR" in self.launched())
        self.send(b"e")
        self.wait_for(lambda: b"WRAPPER-EXIT:7" in self.launched())

    def test_no_placeholder_when_pi_prints_and_exits_or_it_is_turned_off(self):
        settings = self.agent_dir / "settings.json"
        for args, env, prepare in [
            ("--print hello", "", None),
            ("--unknown-flag", "", None),
            ("--version", "", None),
            ("mcp list", "", None),
            ("--agent-dir agent mcp list", "", None),
            ("--resume", "", None),
            ("--session other.jsonl", "", None),
            ("--tui-mode regular", "", None),
            ("", "PI_PARK_PLACEHOLDER=0", None),
            # Valid JSON over several lines, which a line-based match would miss.
            ("", "", lambda: settings.write_text('{\n  "tuiMode":\n    "regular"\n}\n')),
            ("", "", lambda: settings.write_text('{"tuiMode": "regular"')),
            ("", "", lambda: (settings.write_text("{}"), (self.root / ".pi").mkdir(),
                               (self.root / ".pi/settings.json").write_text('{"tuiMode": "regular"}'))),
        ]:
            with self.subTest(args=args, env=env, settings=prepare is not None):
                if prepare:
                    prepare()
                count = len(self.runs())
                self.launch(args=args, env=env)
                self.wait_for(lambda: len(self.runs()) == count + 1)
                self.send(b"e")
                self.wait_for(lambda: b"WRAPPER-EXIT:7" in self.launched())
                self.assertNotIn(EDITOR_TOP, self.launched())
                self.assertNotIn(ENTER_ALT, self.launched())

    def test_relaunch_after_park_paints_no_placeholder(self):
        self.launch(args="")
        self.wait_for(lambda: len(self.runs()) == 1)
        self.assertIn(EDITOR_TOP, self.launched())
        self.send(b"p")
        self.wait_for(lambda: b"parked " in self.launched())
        before = len(self.output)
        self.send(b"x")
        self.wait_for(lambda: len(self.runs()) == 2)
        self.send(b"e")
        self.wait_for(lambda: b"WRAPPER-EXIT:7" in self.output)
        self.assertNotIn(EDITOR_TOP, self.output[before:])
        self.assertEqual([run["hold"] for run in self.runs()], ["1", None], "only the first Pi holds its frames")

    def park_with_card(self, mode="fullscreen", env=""):
        self.launch(args="", env=f"PARK_TEST_CARD={mode} PI_PARK_PLACEHOLDER=0 {env}")
        self.wait_for(lambda: len(self.runs()) == 1)
        self.send(b"p")
        self.wait_for(lambda: b"any key resumes" in self.launched())
        waiter, _ = self.waiter()
        self.wait_for(lambda: os.tcgetpgrp(self.fd) == waiter)
        return waiter

    def resize_helpers(self, waiter):
        """The waiter's resize helpers still running, and their sleeping children."""
        with os.popen(f"pgrep -P {waiter} -f pi-park-resize") as pg:
            helpers = [int(pid) for pid in pg.read().split()]
        sleepers = []
        for helper in helpers:
            with os.popen(f"pgrep -P {helper}") as pg:
                sleepers += [int(pid) for pid in pg.read().split()]
        return helpers, sleepers

    def assert_gone(self, pids):
        self.wait_for(lambda: all(os.system(f"kill -0 {pid} 2>/dev/null") != 0 for pid in pids))

    def test_parked_card_replaces_the_frozen_frame_and_keeps_the_wake_key(self):
        waiter = self.park_with_card()
        helpers, sleepers = self.resize_helpers(waiter)
        self.assertEqual((len(helpers), len(sleepers)), (1, 1), "one helper, sleeping, watches for resizes")
        parked = self.launched()
        self.assertNotIn(b"any key wakes it", parked)
        card = parked[parked.rfind(ENTER_ALT):]
        self.assertTrue(card, "the card is on the alternate screen, over the transcript Pi printed")
        for text in (b"card-title", b"the first prompt", b"the latest prompt", b"$ git push",
                     b"the end of the latest reply at 60", b"Parked just now", b" model-x \xe2\x80\xa2 high \xe2\x95\xae"):
            self.assertIn(text, card)
        self.assertIn(f"\x1b[{ROWS - 2};3Hhalf".encode(), card, "the draft is in the box")
        # Resizing the pane draws the card again at the new size.
        mark = len(self.output)
        resized = time.monotonic()
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", 20, 40, 0, 0))
        self.wait_for(lambda: b"\x1b[18;3Hhalf" in self.output[mark:])
        # zsh would hold a SIGWINCH trap in the waiter until its 2-second read returned.
        self.assertLess(time.monotonic() - resized, 1, "redrawn straight away, not on the next tick")
        self.assertIn("╰" + "─" * 38 + "╯", self.output[mark:].decode(errors="replace"))
        self.assertIn(b"the end of the latest reply at 40", self.output[mark:], "the arc drawn for the new width")
        # The key that wakes Pi is kept after the draft, and the card stays up while Pi loads.
        mark = len(self.output)
        self.send(b"x")
        self.wait_for(lambda: len(self.runs()) == 2)
        self.assertEqual(self.runs()[1]["draft"], "halfx")
        self.assert_gone(helpers + sleepers)
        self.assertEqual(self.runs()[1]["hold"], "1", "Pi holds its first frames over the card")
        self.assertIn(b"resuming", self.output[mark:])
        self.assertNotIn(LEAVE_ALT, self.output[mark:])
        self.assert_foreground(self.runs()[1])
        self.send(b"e")
        self.wait_for(lambda: b"WRAPPER-EXIT:7" in self.output)

    def test_control_keys_wake_without_typing_and_control_c_leaves_the_card(self):
        self.park_with_card()
        self.send(b"\x1b[A")
        self.wait_for(lambda: len(self.runs()) == 2)
        self.assertEqual(self.runs()[1]["draft"], "half", "an arrow key is not text")
        self.send(b"p")
        self.wait_for(lambda: self.launched().count(b"any key resumes") == 2)
        waiter, _ = self.waiter()
        self.wait_for(lambda: os.tcgetpgrp(self.fd) == waiter)
        helpers, sleepers = self.resize_helpers(waiter)
        self.assertEqual(len(helpers), 1)
        mark = len(self.output)
        self.send(b"\x03")
        self.wait_for(lambda: b"WRAPPER-EXIT:130" in self.output)
        self.assert_gone(helpers + sleepers)
        closed = self.output[mark:]
        self.assertLess(closed.find(LEAVE_ALT), closed.find(b"Parked session closed"))
        self.assertEqual(list(self.root.glob("pi-park.*")), [])

    def test_terminal_hangup_ends_the_resize_helper(self):
        waiter = self.park_with_card()
        helpers, sleepers = self.resize_helpers(waiter)
        self.assertEqual(len(helpers), 1)
        os.killpg(os.tcgetpgrp(self.fd), signal.SIGHUP)
        os.kill(int(self.runs()[0]["wrapper"]), signal.SIGHUP)
        self.wait_for(lambda: b"WRAPPER-EXIT:" in self.launched())
        self.assert_gone([waiter] + helpers + sleepers)

    def test_regular_mode_leaves_the_card_before_pi_starts(self):
        # The session's folder is the home folder here, so the card shows it as ~.
        home = os.path.realpath(self.root)
        self.park_with_card("regular", env=f"HOME={shlex.quote(home)}")
        self.assertIn(b"\x1b[2;2H\x1b[1mcard-title\x1b[0m\x1b[2m \xc2\xb7 ~\x1b[0m", self.launched())
        mark = len(self.output)
        self.send(b"x")
        self.wait_for(lambda: len(self.runs()) == 2)
        self.assertIn(b"\x1b[?25h" + LEAVE_ALT, self.output[mark:])
        self.assertIsNone(self.runs()[1]["hold"])
        self.send(b"e")
        self.wait_for(lambda: b"WRAPPER-EXIT:7" in self.output)

    def test_rapid_resizes_while_pty_output_backs_up_do_not_deadlock(self):
        waiter = self.park_with_card(env="PARK_TEST_LARGE_CARD=1")
        helpers, sleepers = self.resize_helpers(waiter)
        self.assertEqual((len(helpers), len(sleepers)), (1, 1))
        mark = len(self.output)
        # Send rapid resizes without draining self.fd so card writes back up against the PTY buffer.
        for i in range(20):
            rows, cols = (30, 60) if i % 2 == 0 else (20, 40)
            fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
            time.sleep(0.01)
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", 22, 40, 0, 0))
        self.wait_for(lambda: b"\x1b[20;3Hhalf" in self.output[mark:])
        self.assertIn(b"the end of the latest reply at 40", self.output[mark:])
        # No deadlocked subshell children left under the waiter; only the resize helper.
        with os.popen(f"pgrep -P {waiter}") as pg:
            children = [int(pid) for pid in pg.read().split()]
        self.assertEqual(children, helpers)
        # Keyboard input still wakes Pi immediately and keeps the wake key.
        self.send(b"x")
        self.wait_for(lambda: len(self.runs()) == 2)
        self.assertEqual(self.runs()[1]["draft"], "halfx")
        self.assert_gone(helpers + sleepers)
        self.send(b"e")
        self.wait_for(lambda: b"WRAPPER-EXIT:7" in self.output)

    def test_control_c_during_backed_up_resize_exits_and_restores_terminal(self):
        self.mark = len(self.output)
        self.send(
            f"cd {shlex.quote(str(self.root))} && PARK_TEST_CARD=fullscreen PARK_TEST_LARGE_CARD=1 "
            f"PI_PARK_PLACEHOLDER=0 {shlex.quote(str(WRAPPER))}; "
            f'print "WRAPPER-EXIT:$? $(stty -a | tr "\\n" " ")"\n'.encode()
        )
        self.wait_for(lambda: len(self.runs()) == 1)
        self.send(b"p")
        self.wait_for(lambda: b"any key resumes" in self.launched())
        waiter, _ = self.waiter()
        self.wait_for(lambda: os.tcgetpgrp(self.fd) == waiter)
        helpers, sleepers = self.resize_helpers(waiter)
        for i in range(10):
            rows, cols = (30, 60) if i % 2 == 0 else (20, 40)
            fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
            time.sleep(0.01)
        self.send(b"\x03")
        self.wait_for(lambda: b"WRAPPER-EXIT:130 " in self.output)
        self.assert_gone([waiter] + helpers + sleepers)
        self.assertEqual([r.get("clear") for r in self.resume_reports()], [None, "1"])
        # Inspect the terminal flags immediately after the wrapper exited (before ZLE takes over).
        after = self.output[self.output.rfind(b"WRAPPER-EXIT:130 "):].decode(errors="replace")
        self.assertNotIn("-echo ", after, "terminal echo must be restored after closing a parked card")
        self.assertNotIn("-icanon", after, "canonical mode must be restored after closing a parked card")

    def test_typing_while_waking_from_parked_card_echoes_and_reaches_pi(self):
        self.park_with_card(env="PARK_TEST_LOAD_SECONDS=0.4")
        mark = len(self.output)
        # First key wakes Pi into the draft; second key arrives while Pi loads, echoes into the
        # editor box because the waiter restored terminal modes, and is read by Pi once ready.
        self.send(b"x")
        self.wait_for(lambda: b"resuming" in self.output[mark:] and b"clear=1" in self.output[mark:])
        after_clear = len(self.output)
        self.send(b"e")
        self.wait_for(lambda: b"WRAPPER-EXIT:7" in self.output)
        self.assertEqual(self.runs()[1]["draft"], "halfx")
        before_pi = self.output[after_clear:self.output.find(b"\x1b]0;pi - transparent-test", after_clear)]
        self.assertIn(b"e", before_pi, "typing while Pi reloads must echo into the editor box")


class ParkCardRowsTest(unittest.TestCase):
    """The card drawn at a pane size, as the text on each row (from 1)."""

    def draw(self, parts, rows=30, cols=80):
        with tempfile.TemporaryDirectory() as tmp:
            card = Path(tmp) / "card"
            card.write_bytes("\0".join(["3", "fullscreen", "name", "/work", "model", "", "", "", ""]).encode())
            Path(f"{card}.d").mkdir()
            Path(f"{card}.d/{cols}").write_bytes("\0".join(f"{code}\x1f{body}" for code, body in parts).encode())
            master, slave = pty.openpty()
            try:
                fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
                script = 'zmodload zsh/datetime; source "$1"; pi_park_card_load "$2"; pi_park_card_draw waiting ""'
                library = WRAPPER.parent / "lib/pi-park-card.zsh"
                # The card goes to a pipe, so all of it is read once zsh exits.
                drawn = subprocess.run(["zsh", "-fc", script, "zsh", str(library), str(card)],
                                       stdin=slave, stdout=subprocess.PIPE, check=True).stdout.decode()
            finally:
                os.close(master)
                os.close(slave)
        screen = {}
        for row, col, text in re.findall(r"\x1b\[(\d+);(\d+)H((?:(?!\x1b\[\d+;\d+H).)*)", drawn, re.S):
            line = screen.setdefault(int(row), [" "] * cols)
            for i, char in enumerate(re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", text)):
                if int(col) - 1 + i < cols:
                    line[int(col) - 1 + i] = char
        return [""] + ["".join(screen.get(row, [])).rstrip() for row in range(1, rows + 1)]

    def test_context_cut_at_a_blank_line_takes_one_row(self):
        screen = self.draw([("F", " first"), ("C", " The gap.\n\n Shall I make the fix?"), ("U", " yes"),
                            *[("T", f"  step {i}") for i in range(30)], ("R", " Done.")])
        row = screen.index("…Shall I make the fix?")
        self.assertEqual(screen[row - 1], "")
        self.assertNotIn("…", screen)

    def test_rows_freed_by_a_cut_reply_go_to_the_steps(self):
        reply = "\n".join([f" intro {i}" for i in range(10)] + ["", *[f" - item {i}" for i in range(13)]])
        screen = self.draw([("U", " a prompt"), *[("T", f"  step {i}") for i in range(30)], ("R", reply)])
        first = screen.index(" - item 0")
        # One row between the steps and the reply, holding the mark of the cut.
        self.assertEqual(screen[first - 2:first], ["  step 29", " …"])
        self.assertEqual(screen[first + 12], " - item 12")


if __name__ == "__main__":
    unittest.main()
