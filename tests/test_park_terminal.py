"""Real-PTY launcher checks. Run with python3 -m unittest discover -s tests -p test_park_terminal.py."""
import fcntl
import json
import os
from pathlib import Path
import pty
import select
import shlex
import signal
import struct
import sys
import tempfile
import termios
import time
import unittest

WRAPPER = Path(__file__).resolve().parents[1] / "scripts/pi-park"
ROWS, COLUMNS = 24, 60
ENTER_ALT, LEAVE_ALT = b"\x1b[?1049h", b"\x1b[?1049l"
EDITOR_TOP = ("╭" + "─" * (COLUMNS - 2) + "╮").encode()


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
        fake.write_text(f"#!{sys.executable}\n" + '''import json, os, signal, sys, termios, time, tty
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
    print("PI-CONTINUED", flush=True)
signal.signal(signal.SIGCONT, continued)
# Like the park extension on session_start: tells the launcher Pi has started.
Path(os.environ["PI_PARK_FILE"] + ".started").write_text("")
with log.open("a") as f:
    f.write(json.dumps(dict(pid=os.getpid(), ppid=os.getppid(), group=os.getpgrp(),
        foreground=os.tcgetpgrp(0), wrapper=os.environ["PI_PARK_WRAPPER_PID"],
        park=os.environ["PI_PARK_FILE"], args=sys.argv[1:], cwd=os.getcwd())) + "\\n")
print("\\033]0;pi - transparent-test\\007", end="", flush=True)
if os.environ.get("PARK_TEST_STDERR"):
    print("RUNTIME-STDERR", file=sys.stderr, flush=True)
try:
    key = os.read(0, 1)
finally:
    termios.tcsetattr(0, termios.TCSANOW, old)
    # Like fullscreen Pi on exit: leave the alternate screen it drew on.
    if os.environ.get("PARK_TEST_FULLSCREEN"):
        print("\\033[?1049l", end="", flush=True)
if key == b"p":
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
                   "TERM": "xterm", "PS1": "PARK-TEST> "}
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
        output = self.output[self.mark:]
        return output[output.find(b"WRAPPER-EXIT:$?") + len(b"WRAPPER-EXIT:$?"):]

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
            for suffix in ("", ".wake", ".draft"):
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
            wrapper = int(self.runs()[-1]["wrapper"])
            self.assertEqual(os.tcgetpgrp(self.fd), wrapper, "wrapper owns terminal only while parked")
            if wake == "key":
                self.send(b"x")
            else:
                Path(self.runs()[-1]["park"] + ".wake").touch()
            self.wait_for(lambda: len(self.runs()) == count + 1)
            self.assert_foreground(self.runs()[-1])
            self.assertEqual(self.runs()[-1]["args"], ["--session", "/test-session.jsonl"])
        self.send(b"e")
        self.wait_for(lambda: b"WRAPPER-EXIT:7" in self.output)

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
        self.assertIn(b"/park-terminal-", self.launched(), "footer shows the folder")
        self.assertLess(self.launched().find(ENTER_ALT), self.launched().find(EDITOR_TOP))
        # Typed while Pi loads: the terminal shows it in the box, and Pi reads it once ready.
        self.send(b"e")
        self.wait_for(lambda: f"\x1b[{ROWS - 2};3He".encode() in self.launched())
        self.assertEqual(self.runs(), [], "the key must arrive before Pi has started")
        self.wait_for(lambda: b"WRAPPER-EXIT:7" in self.output)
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
        self.start()
        self.send(b"p")
        self.wait_for(lambda: b"parked " in self.launched())
        before = len(self.output)
        self.send(b"x")
        self.wait_for(lambda: len(self.runs()) == 2)
        self.send(b"e")
        self.wait_for(lambda: b"WRAPPER-EXIT:7" in self.output)
        self.assertNotIn(EDITOR_TOP, self.output[before:])


if __name__ == "__main__":
    unittest.main()
