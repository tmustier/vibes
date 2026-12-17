"""Exercise the non-interactive parked launcher with a real wake-up file."""
import os
from pathlib import Path
import subprocess
import tempfile

launcher = Path(__file__).resolve().parents[1] / "scripts/park-bin/pi"
with tempfile.TemporaryDirectory() as scratch:
    park = Path(scratch) / "park"
    wake = park.with_suffix(".wakeon")
    for due in ["at 1", "pid 99999999"]:
        wake.write_text(f"at 99999999999\npid {os.getpid()}\nat a[$(touch ran-at)]\npid a[$(touch ran-pid)]\n")
        waiter = subprocess.Popen(["/bin/zsh", "-f", launcher, "--pi-park-wait"], stdin=subprocess.DEVNULL,
                                  cwd=scratch, env={**os.environ, "PI_PARK_FILE": str(park)})
        try:
            try:
                waiter.wait(timeout=0.5)
                raise AssertionError("future, live or malformed wake-up resumed Pi")
            except subprocess.TimeoutExpired:
                pass
            assert not list(Path(scratch).glob("ran-*")), "a wake-up value ran a command"
            wake.write_text(due + "\n")
            assert waiter.wait(timeout=5) == 0, due
        finally:
            waiter.kill()
            waiter.wait()
print("park wake-ups are read as data: ok")
