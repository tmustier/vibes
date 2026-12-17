#!/usr/bin/env python3
"""Exercise the real home updater with local Git and synthetic package/Pi commands."""
import json
import os
import plistlib
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
UPDATER = Path(os.environ.get("HOME_UPDATER_UNDER_TEST", ROOT / "scripts/home-update"))


class HomeUpdateTests(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory(prefix="vibes-home-update-")
        self.addCleanup(self.scratch.cleanup)
        self.root = Path(self.scratch.name)
        self.home = self.root / "home"
        self.agent = self.home / ".pi/agent"
        self.bin = self.root / "bin"
        self.repo = self.root / "repo"
        seed = self.root / "seed"
        self.seed = seed
        for directory in (self.agent, self.bin, seed / "scripts", self.home / ".nvm"):
            directory.mkdir(parents=True, exist_ok=True)
        self.env = {**os.environ, "HOME": str(self.home), "PI_CODING_AGENT_DIR": str(self.agent),
                    "TEST_BIN": str(self.bin), "TEST_NODE_BIN": str(Path(shutil.which("node")).parent),
                    "TEST_TRACE": str(self.root / "trace")}
        self.env.pop("VIBES_UPDATE_LOCKED", None)
        self.env.pop("VIBES_APP_PATH", None)
        self.env.pop("VIBES_CHECK_READY", None)
        self.env.pop("INVENTORY", None)
        (self.home / ".nvm/nvm.sh").write_text(
            '''export PATH="$TEST_BIN:$TEST_NODE_BIN:$PATH"
nvm() {
  printf 'nvm %s\\n' "$*" >>"$TEST_TRACE"
  if [ "${TEST_NVM_FAIL:-}" = "$1" ]; then return 23; fi
  case $1 in
    version-remote) printf 'v%s.12.1\\n' "$2" ;;
    version) echo v26.12.0 ;;
    install) return 0 ;;
    alias) export TEST_NODE_ALIASED=1 ;;
    use)
      if [ -n "${TEST_NODE_ALIASED:-}" ]; then
        [ "${TEST_NVM_FAIL:-}" != use-updated ] || return 23
        export TEST_NODE_SELECTED=v26.12.1
      else
        export TEST_NODE_SELECTED=v26.12.0
      fi ;;
  esac
}
''')
        pinned_pi = json.loads((ROOT / "package.json").read_text())["devDependencies"]["@earendil-works/pi-coding-agent"]
        for name, content in {
            "npm": '#!/bin/bash\nprintf "npm %s node=%s\\n" "$*" "$TEST_NODE_SELECTED" >>"$TEST_TRACE"\nexit "${TEST_PACKAGES_EXIT:-0}"\n',
            "pi": f'#!/bin/bash\n[ "$1" = --version ] || printf "pi %s cwd=%s\\n" "$*" "$PWD" >>"$TEST_TRACE"\nprintf "{pinned_pi}\\n"\n',
            "launchctl": """#!/bin/bash
echo "launchctl $*" >>"$TEST_TRACE"
case $1 in
  print-disabled) if [[ -f "$HOME/disabled" ]]; then echo '"ai.personal.pi-update" => disabled'; fi ;;
  print) [[ -f "$HOME/loaded" ]] ;;
  bootstrap) [[ -f "$3" ]] && touch "$HOME/loaded" ;;
  *) exit 1 ;;
esac
""",
            # Homebrew without the cask, and a terminal-browser installed some other way.
            "brew": '#!/bin/bash\nprintf "brew %s\\n" "$*" >>"$TEST_TRACE"\n[ "$1" != list ]\n',
            "terminal-browser": '#!/bin/bash\nprintf "terminal-browser %s\\n" "$*" >>"$TEST_TRACE"\n',
        }.items():
            path = self.bin / name
            path.write_text(content)
            path.chmod(0o755)
        (seed / "lib").mkdir()
        shutil.copy2(ROOT / "lib/staged-package-update.mjs", seed / "lib/staged-package-update.mjs")
        shutil.copy2(ROOT / "scripts/swap-package-directories.py", seed / "scripts/swap-package-directories.py")
        (seed / ".gitignore").write_text("node_modules/\n")
        shutil.copy2(UPDATER, seed / "scripts/home-update")
        shutil.copy2(ROOT / "scripts/home-install-job", seed / "scripts/home-install-job")
        shutil.copy2(ROOT / "scripts/home-vibes", seed / "scripts/home-vibes")
        (seed / "scripts/vibes").write_text(
            '#!/bin/bash\nsource ' + repr(str(ROOT / "scripts/vibes")) + '\n'
            'VIBES="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"\n'
            'if [ "${BASH_SOURCE[0]}" = "$0" ]; then\n'
            '  if [ -n "$INVENTORY" ]; then echo \'{"tools":[]}\' >"$INVENTORY"; fi\n'
            '  case "$1" in\n'
            '    check) exit "${TEST_STARTUP_EXIT:-0}" ;;\n'
            '    status) cmd_status ;;\n'
            '    *) exit 2 ;;\n'
            '  esac\nfi\n')
        for path in (seed / "scripts").iterdir():
            path.chmod(0o755)
        (seed / "scripts/sync-settings.mjs").write_text(
            'import { readdirSync, writeFileSync } from "node:fs";\n'
            'writeFileSync(process.argv[4] + "/sync-proof", "ok");\n'
            'writeFileSync(process.argv[4] + "/previous-templates", readdirSync(process.argv[2]).sort().join("\\n"));\n')
        # The real script removes what Vibes installed for retired tools; this one records that it ran and leaves a note.
        (seed / "scripts/retired-tools.mjs").write_text(
            'import { appendFileSync } from "node:fs";\n'
            'appendFileSync(process.env.TEST_TRACE, ["retired-tools", ...process.argv.slice(2)].join(" ") + "\\n");\n'
            'appendFileSync(process.env.PI_CODING_AGENT_DIR + "/vibes-update-notes", "Retired tools were removed.\\n");\n')
        # The real script may install Claude Code; this one records that it ran.
        (seed / "scripts/ensure-claude-code.mjs").write_text(
            'import { writeFileSync } from "node:fs";\n'
            'writeFileSync(process.env.PI_CODING_AGENT_DIR + "/claude-code-proof", "ok");\n')
        # Record helper calls without installing CLIs, building apps or sharing skills on this Mac.
        for helper in ("ensure-amp", "ui-harness-helper", "agent-skills"):
            (seed / f"scripts/{helper}.mjs").write_text(
                'import { appendFileSync } from "node:fs";\n'
                f'appendFileSync(process.env.TEST_TRACE, ["{helper}", ...process.argv.slice(2)].join(" ") + "\\n");\n')
        (seed / "pi-live-voice.template.json").write_text('{"openai":{"taskDelegationReasoning":"high"}}\n')
        for name in (".node-version", "package.json", "settings.template.json", "subagent-config.template.json", "web-search.template.json"):
            shutil.copy2(ROOT / name, seed / name)
        self.git(seed, "init", "-q", "-b", "main")
        self.git(seed, "config", "user.name", "Vibes test fixture")
        self.git(seed, "config", "user.email", "fixture@example.net")
        self.git(seed, "add", ".")
        self.git(seed, "commit", "-qm", "Fixture")
        self.git(self.root, "clone", "--quiet", "--bare", str(seed), str(self.root / "origin.git"))
        self.git(self.root, "clone", "--quiet", str(self.root / "origin.git"), str(self.repo))
        self.file = self.agent / "vibes-update.json"

    def git(self, cwd, *args):
        return subprocess.check_output(["git", "-C", str(cwd), *args], text=True, stderr=subprocess.STDOUT)

    def update(self, **env):
        # Updating from inside the checkout must still save status after the old tree is removed.
        return subprocess.run(["bash", str(self.repo / "scripts/home-vibes"), "update"], cwd=self.repo,
                              env=self.env | env, capture_output=True, text=True, timeout=20)

    def status(self):
        return json.loads(self.file.read_text())

    def test_success_records_home_steps_and_cli_result(self):
        result = self.update()
        self.assertEqual(result.returncode, 0, result.stderr)
        status = self.status()
        self.assertEqual(status["updater"], "home")
        self.assertTrue(status["ok"])
        self.assertTrue(all(step["ok"] for step in status["steps"]))
        self.assertIn("startup", [step["name"] for step in status["steps"]])
        self.assertEqual(status["log"], str(self.home / "Library/Logs/pi-personal-update.log"))
        self.assertNotIn("agentsTemplateHash", status)
        self.assertEqual(self.file.stat().st_mode & 0o777, 0o600)
        self.assertEqual((self.agent / "sync-proof").read_text(), "ok")
        # The templates from before the update, so a voice delegation model the user chose stays theirs.
        self.assertIn("pi-live-voice.template.json", (self.agent / "previous-templates").read_text().splitlines())
        names = [step["name"] for step in status["steps"]]
        self.assertLess(names.index("packages"), names.index("retired-tools"))
        self.assertLess(names.index("packages"), names.index("claude-code"))
        self.assertEqual((self.agent / "claude-code-proof").read_text(), "ok")
        # Only the model registry is refreshed, from HOME rather than the checkout, once Pi is pinned.
        self.assertLess(names.index("pi"), names.index("models"))
        self.assertLess(names.index("models"), names.index("startup"))
        self.assertIn(f"pi update --models cwd={self.home}", (self.root / "trace").read_text().splitlines())
        # terminal-browser is checked after Pi's own updates; an installation from elsewhere stays.
        self.assertLess(names.index("models"), names.index("terminal-browser"))
        self.assertLess(names.index("terminal-browser"), names.index("startup"))
        trace = (self.root / "trace").read_text().splitlines()
        self.assertIn("terminal-browser --version", trace)
        self.assertEqual([line for line in trace if line.startswith("brew")], ["brew list --cask terminal-browser"])
        self.assertEqual(status["notes"], ["Retired tools were removed."])
        self.assertFalse((self.agent / "vibes-update-notes").exists())
        self.assertEqual(self.git(self.repo, "status", "--porcelain"), "")
        cli = subprocess.run(["bash", str(self.repo / "scripts/home-vibes"), "status"],
                             env=self.env | {"PATH": str(self.bin) + os.pathsep + os.environ["PATH"]},
                             capture_output=True, text=True, timeout=10)
        self.assertEqual(cli.returncode, 0, cli.stderr)
        self.assertIn("succeeded", cli.stdout)
        self.assertIn("startup", cli.stdout)
        self.assertIn(status["log"], cli.stdout)

    def test_optional_helpers_follow_packages_and_leave_feature_choices_alone(self):
        config = self.agent / "vibes.json"
        choices = '{"features":{"amp-orbs":false,"agent-skills":true,"ui-harness":false}}\n'
        config.write_text(choices)
        self.assertEqual(self.update().returncode, 0)
        self.assertEqual(config.read_text(), choices)
        names = [step["name"] for step in self.status()["steps"]]
        for name in ("amp", "ui-harness", "agent-skills", "retired-tools"):
            self.assertLess(names.index("packages"), names.index(name))
            self.assertLess(names.index(name), names.index("startup"))
        self.assertLess(names.index("pi"), names.index("agent-skills"))
        self.assertLess(names.index("ui-harness"), names.index("agent-skills"))
        trace = (self.root / "trace").read_text().splitlines()
        for call in ("ensure-amp", "ui-harness-helper install", "agent-skills sync", "retired-tools remove"):
            self.assertEqual(trace.count(call), 1)
        jobs = self.home / "Library/LaunchAgents"
        self.assertEqual([job.name for job in jobs.iterdir()], ["ai.personal.pi-update.plist"])

    def test_empty_mcp_warning_reaches_status_without_retaining_inventory(self):
        (self.agent / "mcp.json").write_text('{"mcpServers":{"empty-server":{},"disabled":{"enabled":false}}}')
        self.assertEqual(self.update().returncode, 0)
        self.assertTrue(self.status()["ok"])
        cli = subprocess.check_output([str(self.repo / "scripts/home-vibes"), "status"], env=self.env, text=True)
        self.assertIn("0 loaded tools", cli)
        self.assertIn("empty-server", cli)
        self.assertNotIn("disabled", cli)
        self.assertFalse((self.agent / "vibes-inventory.json").exists())

    def test_linked_pi_switches_only_after_verification_and_keeps_open_sessions(self):
        manifest = json.loads((self.repo / "package.json").read_text())
        version = manifest["devDependencies"]["@earendil-works/pi-coding-agent"]
        store = self.bin.parent / "lib/vibes-pi"
        old = store / "0.0.1/lib/node_modules/@earendil-works/pi-coding-agent/cli.js"
        old.parent.mkdir(parents=True)
        old.write_text("#!/bin/bash\necho 0.0.1\n")
        old.chmod(0o755)
        pi = self.bin / "pi"
        pi.unlink()
        pi.symlink_to(old)
        (self.bin / "npm").write_text('''#!/bin/bash
printf 'npm %s\\n' "$*" >>"$TEST_TRACE"
[ "$3" = --prefix ] || exit 0
pkg="$4/lib/node_modules/@earendil-works/pi-coding-agent"
mkdir -p "$4/bin" "$pkg"
printf '#!/bin/bash\\necho %s\\n' "$TEST_INSTALLED_VERSION" >"$pkg/cli.js"
chmod +x "$pkg/cli.js"
ln -sf "$pkg/cli.js" "$4/bin/pi"
''')
        # Simulate a session started before the upgrade, then its exit.
        pgrep = self.bin / "pgrep"
        pgrep.write_text(f"#!/bin/bash\necho {os.getpid()}\n")
        pgrep.chmod(0o755)
        self.assertNotEqual(self.update(TEST_INSTALLED_VERSION="0.0.2").returncode, 0)
        self.assertEqual(self.status()["steps"][-1]["name"], "pi")
        self.assertEqual(pi.resolve(), old.resolve())
        self.assertEqual(self.update(TEST_INSTALLED_VERSION=version).returncode, 0)
        self.assertTrue(pi.resolve().is_relative_to((store / version).resolve()))
        self.assertIn(f"--ignore-scripts --before {manifest['piDependencyCutoff']}", (self.root / "trace").read_text())
        self.assertTrue(old.is_file())
        pgrep.write_text("#!/bin/bash\nexit 1\n")
        self.assertEqual(self.update().returncode, 0)
        self.assertFalse(old.exists())
        self.assertTrue(pi.is_file())

    def test_node_update_follows_merge_and_precedes_packages(self):
        # The helper must read the just-fast-forwarded major, not the pre-fetch file.
        (self.repo / ".node-version").write_text("24\n")
        self.git(self.repo, "add", ".node-version")
        self.git(self.repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.net",
                 "commit", "-qm", "Old major")
        self.git(self.seed, "fetch", str(self.repo), "main")
        self.git(self.seed, "merge", "--ff-only", "FETCH_HEAD")
        (self.seed / ".node-version").write_text("26\n")
        self.git(self.seed, "add", ".node-version")
        self.git(self.seed, "commit", "-qm", "Roll forward major")
        self.git(self.seed, "push", "--quiet", str(self.root / "origin.git"), "main")
        result = self.update()
        self.assertEqual(result.returncode, 0, result.stderr)
        names = [s["name"] for s in self.status()["steps"]]
        self.assertIn("node", names)
        self.assertLess(names.index("merge"), names.index("node"))
        self.assertLess(names.index("node"), names.index("packages"))
        trace = (self.root / "trace").read_text().splitlines()
        self.assertEqual(trace[:6], ["nvm use --silent default", "nvm version-remote 26",
            "nvm version default", "nvm install 26 --reinstall-packages-from=v26.12.0",
            "nvm alias default 26", "nvm use --silent default"])
        installs = [line for line in trace if line.startswith("npm ")]
        self.assertEqual(len(installs), 2)
        self.assertTrue(all(line.endswith("node=v26.12.1") for line in installs), trace)

    def test_actual_node_helper_failure_stops_before_packages(self):
        # update_node maps these nvm errors to 1, not the boundary's 23. In particular,
        # run_step must not conditionally invoke the helper and then mask its return.
        for operation in ("version-remote", "install", "alias", "use-updated"):
            with self.subTest(operation=operation):
                (self.root / "trace").write_text("")
                result = self.update(TEST_NVM_FAIL=operation)
                self.assertEqual(result.returncode, 1, result.stderr)
                status = self.status()
                self.assertFalse(status["ok"])
                self.assertEqual(status["steps"][-1],
                                 {"name": "node", "ok": False, "detail": "exit 1"})
                self.assertNotIn("packages", [s["name"] for s in status["steps"]])
                self.assertFalse(any(line.startswith("npm ") for line in
                                     (self.root / "trace").read_text().splitlines()))

    def test_logging_failure_replaces_the_previous_success(self):
        self.assertEqual(self.update().returncode, 0)
        log = self.home / "Library/Logs/pi-personal-update.log"
        log.unlink()
        log.mkdir()
        self.assertNotEqual(self.update().returncode, 0)
        self.assertFalse(self.status()["ok"])
        self.assertEqual(self.status()["steps"][-1]["name"], "logging")

    def test_status_remains_readable_without_node_or_nvm(self):
        self.assertEqual(self.update().returncode, 0)
        (self.home / ".nvm/nvm.sh").unlink()
        env = self.env | {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "NVM_DIR": str(self.home / ".nvm")}
        if subprocess.run(["bash", "-c", "command -v node"], env=env, capture_output=True).returncode == 0:
            self.skipTest("This host provides system Node on the restricted test PATH")
        cli = subprocess.run(["bash", str(self.repo / "scripts/home-vibes"), "status"], env=env,
                             capture_output=True, text=True, timeout=10)
        self.assertEqual(cli.returncode, 0, cli.stderr)
        self.assertIn("succeeded", cli.stdout)
        self.assertIn("pi-personal-update.log", cli.stdout)

    def test_self_update_keeps_the_running_script_parsed(self):
        script = self.seed / "scripts/home-update"
        script.write_text(script.read_text().replace("#!/bin/bash\n", "#!/bin/bash\n" + "# Updated fixture header\n" * 150, 1))
        self.git(self.seed, "add", "scripts/home-update")
        self.git(self.seed, "commit", "-qm", "Change updater layout")
        self.git(self.seed, "push", "--quiet", str(self.root / "origin.git"), "main")
        expected = self.git(self.seed, "rev-parse", "HEAD")
        result = self.update()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.git(self.repo, "rev-parse", "HEAD"), expected)
        self.assertTrue(self.status()["ok"])
        self.assertTrue(any(s["name"] == "startup" and s["ok"] for s in self.status()["steps"]))

    def test_package_failure_is_recorded_then_cleared_by_success(self):
        result = self.update(TEST_PACKAGES_EXIT="23")
        self.assertEqual(result.returncode, 23)
        status = self.status()
        self.assertFalse(status["ok"])
        self.assertEqual(status["steps"][-1], {"name": "packages", "ok": False, "detail": "exit 23"})
        self.assertNotIn("startup", [step["name"] for step in status["steps"]])
        self.assertEqual(self.update().returncode, 0)
        self.assertTrue(self.status()["ok"])
        self.assertNotEqual(self.status()["finishedAt"], status["finishedAt"])

    def test_package_staging_preserves_live_source_and_dependencies_until_both_installs_succeed(self):
        before = self.git(self.repo, "rev-parse", "HEAD")
        (self.seed / "revision").write_text("new")
        self.git(self.seed, "add", "revision")
        self.git(self.seed, "commit", "-qm", "New package revision")
        self.git(self.seed, "push", "--quiet", str(self.root / "origin.git"), "main")
        dependency = self.repo / "node_modules/fixture"
        dependency.parent.mkdir()
        dependency.write_text("old")
        (self.bin / "npm").write_text('''#!/bin/bash
set -eu
[ "$PWD" != "$TEST_LIVE" ] && [ -f revision ] || exit 11
[ ! -e "$TEST_LIVE/revision" ] && [ "$(cat "$TEST_LIVE/node_modules/fixture")" = old ] || exit 12
if [ "$1" = ci ]; then rm -rf node_modules; mkdir node_modules; fi
echo "$1" >node_modules/fixture
if [ "${TEST_FAIL:-}" = "$1" ]; then exit 23; fi
if [ "${TEST_FAIL:-}" = edit ]; then touch "$TEST_LIVE/local-work"; fi
''')
        for failure in ("ci", "install", "edit"):
            with self.subTest(failure=failure):
                result = self.update(TEST_LIVE=str(self.repo), TEST_FAIL=failure)
                if failure == "edit":
                    self.assertEqual(result.returncode, 1)
                    self.assertEqual(self.status()["steps"][-1]["name"], "promote")
                    (self.repo / "local-work").unlink()
                else:
                    self.assertEqual(result.returncode, 23)
                    self.assertEqual(self.status()["steps"][-1]["name"], "packages")
                self.assertEqual(self.git(self.repo, "rev-parse", "HEAD"), before)
                self.assertFalse((self.repo / "revision").exists())
                self.assertEqual(dependency.read_text(), "old")
                self.assertFalse((self.agent / "sync-proof").exists())
                self.assertFalse((self.agent / "claude-code-proof").exists())
                self.assertEqual(list(self.root.glob(".vibes-package-stage-*")), [])
        self.assertEqual(self.update(TEST_LIVE=str(self.repo)).returncode, 0)
        self.assertEqual(self.git(self.repo, "rev-parse", "HEAD"), self.git(self.seed, "rev-parse", "HEAD"))
        self.assertEqual((self.repo / "revision").read_text(), "new")
        self.assertEqual(dependency.read_text(), "install\n")
        self.assertEqual(list(self.root.glob(".vibes-package-stage-*")), [])

    def test_a_foreign_command_still_stops_before_settings_sync(self):
        command = self.home / ".local/bin/vibes"
        command.parent.mkdir(parents=True)
        command.write_text("another installation")
        self.assertNotEqual(self.update().returncode, 0)
        self.assertEqual(self.status()["steps"][-1]["name"], "update-job")
        self.assertEqual(command.read_text(), "another installation")
        self.assertFalse((self.agent / "sync-proof").exists())

    def test_nightly_updates_install_once_and_respect_custom_schedules_and_opt_out(self):
        self.assertEqual(self.update().returncode, 0)
        plist = self.home / "Library/LaunchAgents/ai.personal.pi-update.plist"
        job = plistlib.loads(plist.read_bytes())
        self.assertEqual(job["Label"], "ai.personal.pi-update")
        self.assertEqual(job["ProgramArguments"], [str(self.repo.resolve() / "scripts/home-update")])
        self.assertEqual(job["StartCalendarInterval"], {"Hour": 4, "Minute": 4})
        self.assertTrue((self.home / "loaded").exists())
        self.assertTrue((self.home / ".local/bin/vibes").samefile(self.repo / "scripts/home-vibes"))
        job["StartCalendarInterval"]["Hour"] = 6
        plist.write_bytes(plistlib.dumps(job))
        self.assertEqual(self.update().returncode, 0)
        self.assertEqual(plistlib.loads(plist.read_bytes()), job)
        self.assertEqual((self.root / "trace").read_text().count("launchctl bootstrap"), 1)
        (self.home / "loaded").unlink()
        (self.home / "disabled").touch()
        self.assertEqual(self.update().returncode, 0)
        self.assertFalse((self.home / "loaded").exists())
        (self.home / "disabled").unlink()
        self.assertEqual(self.update().returncode, 0)
        self.assertTrue((self.home / "loaded").exists())
        self.assertEqual(plistlib.loads(plist.read_bytes()), job)
        self.assertEqual(list(plist.parent.iterdir()), [plist])

    def test_startup_failure_is_recorded(self):
        self.assertEqual(self.update(TEST_STARTUP_EXIT="7").returncode, 7)
        self.assertEqual(self.status()["steps"][-1], {"name": "startup", "ok": False, "detail": "exit 7"})
        self.assertFalse(self.status()["ok"])

    def test_node_setup_failure_is_recorded_without_node_on_path(self):
        (self.home / ".nvm/nvm.sh").unlink()
        self.assertNotEqual(self.update().returncode, 0)
        self.assertEqual(self.status()["steps"][-1]["name"], "node-env")
        self.assertFalse(self.status()["ok"])

    def test_worktree_recovery_reaches_terminal_log_and_status(self):
        linked = self.root / "other work"
        self.git(self.repo, "worktree", "add", "--detach", str(linked))
        for repo in (self.repo, linked):
            result = subprocess.run([str(repo / "scripts/home-vibes"), "update"], env=self.env,
                                    capture_output=True, text=True, timeout=20)
            self.assertNotEqual(result.returncode, 0)
            status = self.status()
            self.assertEqual(status["steps"][-1]["name"], "stage")
            for output in (result.stderr, Path(status["log"]).read_text(), status["steps"][-1]["detail"]):
                self.assertIn("git worktree list", output)
                self.assertIn("standalone clone", output)
                self.assertIn("vibes update", output)
        self.assertTrue(linked.is_dir())
        self.git(self.repo, "worktree", "remove", str(linked))
        self.assertEqual(self.update().returncode, 0)

    def test_app_step_uses_updated_build_and_retries_after_failure(self):
        build = self.seed / "mac/build"
        build.parent.mkdir()
        build.write_text('#!/bin/bash\n[[ "$1" == --update ]] || exit 2\nexit "${TEST_BUILD_EXIT:-0}"\n')
        build.chmod(0o755)
        amp = self.seed / "scripts/ensure-amp.mjs"
        amp.write_text('process.exit(Number(process.env.TEST_AMP_EXIT || 0));\n')
        self.git(self.seed, "add", "mac/build", "scripts/ensure-amp.mjs")
        self.git(self.seed, "commit", "-qm", "Add app builder")
        self.git(self.seed, "push", "--quiet", str(self.root / "origin.git"), "main")
        app = self.home / "Applications/Vibes.app"
        app.mkdir(parents=True)
        result = self.update(TEST_AMP_EXIT="12")
        self.assertEqual(result.returncode, 12)
        self.assertIn("failed at amp", result.stderr)
        status = self.status()
        self.assertFalse(status["ok"])
        self.assertEqual([s["name"] for s in status["steps"] if not s["ok"]], ["amp"])
        self.assertEqual(status["steps"][-1]["name"], "mac-app")
        self.assertNotIn("update succeeded", Path(status["log"]).read_text())
        self.assertEqual(self.update(TEST_AMP_EXIT="12", TEST_STARTUP_EXIT="7").returncode, 7)
        self.assertEqual([s["name"] for s in self.status()["steps"] if not s["ok"]], ["amp", "startup"])
        self.assertNotIn("mac-app", [s["name"] for s in self.status()["steps"]])
        self.assertEqual(self.update(TEST_BUILD_EXIT="9").returncode, 9)
        self.assertEqual(self.status()["steps"][-1]["name"], "mac-app")
        self.assertEqual(self.update().returncode, 0)
        self.assertIn("mac-app", [s["name"] for s in self.status()["steps"] if s["ok"]])

    def test_dirty_checkout_is_not_changed(self):
        path = self.repo / "settings.template.json"
        path.write_text(path.read_text() + "\n")
        before = path.read_bytes()
        self.assertNotEqual(self.update().returncode, 0)
        self.assertEqual(self.status()["steps"][-1]["name"], "checkout")
        self.assertEqual(path.read_bytes(), before)

    def test_lock_skips_second_update_without_overwriting_status(self):
        self.assertEqual(self.update().returncode, 0)
        before = self.file.read_bytes()
        holder = subprocess.Popen(["/usr/bin/perl", "-MFcntl=:flock", "-e",
            'open(my $l, ">>", $ARGV[0]) or die $!; flock($l, LOCK_EX) or die $!; $|=1; print "ready\\n"; sleep 60;',
            str(self.agent / "vibes-update.flock")], stdout=subprocess.PIPE, text=True)
        try:
            self.assertEqual(holder.stdout.readline().strip(), "ready")
            self.assertEqual(self.update().returncode, 75)
            self.assertEqual(self.file.read_bytes(), before)
        finally:
            holder.kill()
            holder.wait(timeout=5)
            holder.stdout.close()


if __name__ == "__main__":
    unittest.main()
