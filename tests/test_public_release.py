#!/usr/bin/env python3
"""The public tree: nothing names the company it used to be exported from, and fleet uploads are off."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(sys.argv.pop(1)).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[1]
# The same check as the export's. Split so this file does not match itself.
LEAK = re.compile("|".join([
    "nex" + "cade", "nex" + "-hr", "vibes" + "-telemetry", "projects/comm" + "ercial", "charl" + "otte",
    "dljb" + "ailey", "gary" + "506", "may" + "265", "nab" + "eel", "tarun" + "patel", "may['’]" + "s",
]), re.IGNORECASE)


class PublicReleaseTests(unittest.TestCase):
    def test_no_company_references(self):
        paths = subprocess.check_output(["git", "ls-files", "-coz", "--exclude-standard"], cwd=ROOT).decode().split("\0")
        matches = []
        for name in sorted(filter(None, paths)):
            path = ROOT / name
            if path.is_symlink():
                text = os.readlink(path)
            else:
                text = path.read_bytes().decode(errors="replace") if path.is_file() else ""
            if LEAK.search(name) or LEAK.search(text):
                matches.append(name)
        self.assertEqual(matches, [])

    def test_fleet_uploads_off_by_default(self):
        settings = json.loads((ROOT / "settings.template.json").read_text())
        self.assertIsNone(settings["telemetryDestination"])
        self.assertIsNone(settings["papercutRepo"])
        self.assertIsNone(settings["workspaceRepo"])
        sources = [entry if isinstance(entry, str) else entry["source"] for entry in settings["packages"]]
        self.assertIn("git:github.com/tmustier/vibes", sources)

    def test_personal_fleet_overrides(self):
        with tempfile.TemporaryDirectory() as home:
            root = Path(home)
            (root / "lib").mkdir()
            shutil.copy(ROOT / "lib/fleet-settings.ts", root / "lib")
            (root / "settings.template.json").write_text(json.dumps({
                "papercutRepo": "owner/inbox", "workspaceRepo": {"path": "~/shared"},
            }))
            for settings, expected in [
                ({"papercutRepo": None}, {"workspacePath": f"{home}/shared"}),
                ({"workspaceRepo": None}, {"workspacePath": "", "papercutRepo": "owner/inbox"}),
                ({"workspaceRepo": {"path": "~/mine"}}, {"workspacePath": f"{home}/mine", "papercutRepo": "owner/inbox"}),
            ]:
                (root / "settings.json").write_text(json.dumps(settings))
                result = subprocess.check_output(["node", "-p", "JSON.stringify(require('./lib/fleet-settings.ts'))"],
                    cwd=root, env={**os.environ, "HOME": home, "PI_CODING_AGENT_DIR": home})
                self.assertEqual(json.loads(result), expected)

    def test_mit_license_and_third_party_notices(self):
        license_text = (ROOT / "LICENSE").read_text()
        self.assertIn("MIT License", license_text)
        self.assertIn("Copyright (c) 2026 Thomas Mustier", license_text)
        self.assertIn("Permission is hereby granted, free of charge", license_text)
        manifest = json.loads((ROOT / "package.json").read_text())
        lock = json.loads((ROOT / "package-lock.json").read_text())
        self.assertEqual(manifest["license"], "MIT")
        self.assertEqual(lock["packages"][""]["license"], "MIT")
        self.assertIn("Matt Shumer", (ROOT / "skills/unslop/LICENSE").read_text())
        self.assertTrue((ROOT / "skills/google-workspace-stack/LICENSE").is_file())

    def test_public_package_identity(self):
        manifest = json.loads((ROOT / "package.json").read_text())
        lock = json.loads((ROOT / "package-lock.json").read_text())
        self.assertEqual(lock["name"], manifest["name"])
        package = json.loads((ROOT / "packages/pi-anthropic-gzip/package.json").read_text())
        self.assertEqual(package["name"], "@tmustier/pi-anthropic-gzip")
        self.assertEqual(manifest["dependencies"][package["name"]], "file:packages/pi-anthropic-gzip")


if __name__ == "__main__":
    unittest.main()
