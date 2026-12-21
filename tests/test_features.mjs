import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "vibes-features-cli-"));
const settingsPath = path.join(scratch, "settings.json");
const configPath = path.join(scratch, "vibes.json");
const env = { ...process.env, PI_CODING_AGENT_DIR: scratch };
const source = "git:github.com/tmustier/vibes@feature-test";
const cli = (...args) => execFileSync("bash", [path.join(root, "scripts/vibes"), "features", ...args], { env, encoding: "utf8" });
try {
	const extras = { source: "git/github.com/tmustier/vibes/node_modules/pi-extensions", extensions: ["desktop/index.ts"], skills: [] };
	const observers = { source: "git/github.com/tmustier/vibes/node_modules/pine-of-glass", extensions: ["extensions/pi-cachemire/index.ts", "extensions/pi-meantime/index.ts"] };
	const settings = { defaultModel: "personal", packages: [
		{ source, extensions: ["!extensions/tips.ts", "-extensions/session-hud.ts", "!extensions/future*.ts", "!extensions/continue-shortcut.ts", "-extensions/files-widget.ts", "!extensions/surf.ts"], prompts: ["!prompts/onboard.md"] },
		extras, observers, "git:github.com/me/fork",
	] };
	const retired = ["continue-shortcut", "files-widget", "browser", "surf", "computer-use", "pi-computer-use", "pi-computer-use-mcp"];
	const config = { features: { cachemire: true, goal: true, "continue-shortcut": true, "files-widget": false, browser: true, surf: false, "computer-use": true, "pi-computer-use": true, "pi-computer-use-mcp": false }, keepModels: ["personal-model"] };
	fs.writeFileSync(settingsPath, JSON.stringify(settings));
	fs.writeFileSync(configPath, JSON.stringify(config));
	assert.match(cli(), /goal: on \(personal\)/);
	for (const name of retired) assert.doesNotMatch(cli(), new RegExp(`^${name}:`, "m"), `retired ${name} is accepted but not offered as a feature`);
	assert.match(cli(), /cachemire: on \(personal\)/);
	assert.match(cli(), /amp-orbs: on \(default\)/);
	assert.match(cli(), /ui-harness: on \(default\)/);
	assert.match(cli(), /mcp-broker: off \(default\)/);
	assert.match(cli(), /codex-provider: on \(default\)/);
	assert.match(cli(), /composer-predictions: on \(default\)/);
	assert.match(cli(), /agent-skills: on \(default\)/);
	assert.match(cli(), /mac-app: on \(default\)/);
	assert.match(cli(), /park: on \(default\)/);
	assert.match(cli(), /claude-artifacts: on \(default\)/);
	assert.match(cli(), /claude-code: on \(default\)/);
	assert.match(cli(), /shared-guidance: on \(default\)/);
	assert.match(cli(), /aside: on \(default\)/);
	assert.match(cli(), /session-name: on \(default\)/);
	fs.writeFileSync(configPath, JSON.stringify({ features: { "composer-predictions": false, "codex-provider": false } }));
	assert.match(cli(), /codex-provider: off \(personal\)/);
	assert.match(cli(), /composer-predictions: off \(personal\)/);
	assert.match(cli(), /goal: off \(default\)/);
	assert.match(cli(), /background-compaction: on \(default\)/);
	fs.writeFileSync(configPath, JSON.stringify({ features: { "background-compaction": false } }));
	assert.match(cli(), /background-compaction: off \(personal\)/);
	fs.writeFileSync(configPath, JSON.stringify({ features: { goal: false, "continue-shortcut": false, "files-widget": true } }));
	assert.match(cli(), /goal: off \(personal\)/);
	// ui-harness is on by default and is the only browser and desktop control; retired opt-ins change nothing.
	fs.writeFileSync(configPath, JSON.stringify({ features: { browser: true, surf: true, "computer-use": true } }));
	assert.match(cli(), /ui-harness: on \(default\)/);
	assert.doesNotMatch(cli(), /replaced by ui-harness|until ui-harness is built/);
	fs.writeFileSync(configPath, JSON.stringify({ features: { "ui-harness": false } }));
	assert.match(cli(), /ui-harness: off \(personal\)/);
	fs.writeFileSync(configPath, JSON.stringify({ features: { "claude-code": false } }));
	assert.match(cli(), /claude-code: off \(personal\)/);
	fs.writeFileSync(configPath, JSON.stringify(config));
	assert.match(cli(), /anthropic-gzip: on \(default\)/);
	fs.writeFileSync(configPath, JSON.stringify({ features: { "anthropic-gzip": false } }));
	assert.match(cli(), /anthropic-gzip: off \(personal\)/);
	fs.writeFileSync(configPath, JSON.stringify({ features: { "amp-orbs": false } }));
	assert.match(cli(), /amp-orbs: off \(personal\)/);
	fs.writeFileSync(configPath, JSON.stringify(config));
	assert.match(cli("migrate", "--source", source), /Preview only/);
	assert.deepEqual(JSON.parse(fs.readFileSync(settingsPath)), settings);
	assert.deepEqual(JSON.parse(fs.readFileSync(configPath)), config);
	assert.match(cli("migrate", "--source", source, "--apply"), /Applied\. Backups:/);
	assert.deepEqual(JSON.parse(fs.readFileSync(configPath)), { ...config, features: { ...config.features, tips: false, "session-hud": false } });
	const migrated = JSON.parse(fs.readFileSync(settingsPath));
	assert.deepEqual(migrated.packages[0], { source, extensions: ["!extensions/future*.ts", "!extensions/continue-shortcut.ts", "-extensions/files-widget.ts", "!extensions/surf.ts"], prompts: ["!prompts/onboard.md"] });
	assert.deepEqual(migrated.packages.slice(1), settings.packages.slice(1));
	assert.equal(migrated.defaultModel, "personal");
	const backup = fs.readdirSync(scratch).find((name) => name.startsWith("vibes-feature-backup-"));
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(scratch, backup, "settings.json"))), settings);
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(scratch, backup, "vibes.json"))), config);
	assert.match(cli("migrate", "--source", source, "--apply"), /Nothing to migrate/);

	for (const extensions of [[], ["extensions/tips.ts"], ["+extensions/tips.ts", "!extensions/tips.ts"], ["!extensions/*.ts"]]) {
		const original = { packages: [{ source, extensions }] };
		fs.writeFileSync(settingsPath, JSON.stringify(original));
		cli("migrate", "--source", source, "--apply");
		assert.deepEqual(JSON.parse(fs.readFileSync(settingsPath)), original, "complex native selections must remain unchanged");
	}

	fs.writeFileSync(settingsPath, JSON.stringify(settings));
	fs.writeFileSync(configPath, JSON.stringify({ features: { tips: true } }));
	const conflict = spawnSync("bash", [path.join(root, "scripts/vibes"), "features", "migrate", "--source", source, "--apply"], { env, encoding: "utf8" });
	assert.notEqual(conflict.status, 0);
	assert.match(conflict.stderr, /explicitly enables 'tips'/);
	assert.deepEqual(JSON.parse(fs.readFileSync(settingsPath)), settings, "a conflict must not write settings");
	assert.deepEqual(JSON.parse(fs.readFileSync(configPath)), { features: { tips: true } });

	for (const [value, message] of [
		['{"features":{"cashemire":true}}', /Unknown Vibes feature 'cashemire'/],
		['{"features":{"tips":"false"}}', /must be true or false/],
		['{"features":{"surf":"false"}}', /must be true or false/],
		['{"features":{"files-widget":"false"}}', /must be true or false/],
		['{"features":[]}', /boolean map/],
		['{"feature":{}}', /Only the features and keepModels keys/],
		['{', /vibes.json/],
	]) {
		fs.writeFileSync(configPath, value);
		const invalid = spawnSync("bash", [path.join(root, "scripts/vibes"), "features"], { env, encoding: "utf8" });
		assert.notEqual(invalid.status, 0);
		assert.match(invalid.stderr, message);
	}
	// The updater installs the CLI for enabled users and brings an older one up to the tested minimum, never past it.
	const minimum = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).claudeCodeMinimum;
	assert.match(minimum, /^\d+\.\d+\.\d+$/, "package.json records the tested Claude Code minimum");
	const bin = path.join(scratch, "bin");
	fs.mkdirSync(bin);
	const installed = path.join(scratch, "installed");
	// Every fake claude prints the version in this file, as `claude --version` does.
	const versionFile = path.join(scratch, "claude-version");
	const fakeClaude = (file, extra = "") => {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, `#!/bin/bash\n${extra}[ "$1" = --version ] && echo "$(cat "${versionFile}") (Claude Code)"\nexit 0\n`, { mode: 0o755 });
	};
	// The fake npm records its arguments and, like a real install with its postinstall, leaves a claude that runs the minimum.
	const npmPackage = path.join(scratch, "lib", "node_modules", "@anthropic-ai", "claude-code");
	const npmClaude = path.join(npmPackage, "cli.js");
	fs.mkdirSync(npmPackage, { recursive: true });
	fs.writeFileSync(path.join(bin, "npm"), `#!/bin/bash\nprintf "%s\\n" "$*" > "$INSTALL_PROOF"\necho "${minimum}" > "${versionFile}"\nprintf '#!/bin/bash\\n[ "$1" = --version ] && echo "$(cat "${versionFile}") (Claude Code)"\\nexit 0\\n' > "${npmClaude}"\nchmod +x "${npmClaude}"\nln -sf "${npmClaude}" "${bin}/claude"\n`, { mode: 0o755 });
	const run = (extra = {}) => spawnSync(process.execPath, [path.join(root, "scripts/ensure-claude-code.mjs")], {
		env: { ...env, PATH: `${bin}:/usr/bin:/bin`, PI_CLAUDE_CODE_COMMAND: "", INSTALL_PROOF: installed, ...extra }, encoding: "utf8",
	});
	const setup = () => run();
	const allowed = `install -g --ignore-scripts=false --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@${minimum}`;
	fs.writeFileSync(configPath, JSON.stringify({ features: { "claude-code": false } }));
	assert.equal(setup().status, 0);
	assert.equal(fs.existsSync(installed), false, "disabled users do not install Claude Code");
	fs.writeFileSync(configPath, "{}");
	assert.equal(setup().status, 0);
	assert.equal(fs.readFileSync(installed, "utf8").trim(), allowed, "a new install takes the tested minimum and allows Claude Code's own postinstall (#1918)");
	fs.rmSync(installed);
	const current = setup();
	assert.equal(current.status, 0, current.stderr);
	assert.equal(fs.existsSync(installed), false, "a Claude Code at the minimum is left alone");
	assert.match(current.stdout, /meets the tested minimum/);
	fs.writeFileSync(versionFile, "999.0.0");
	assert.equal(setup().status, 0);
	assert.equal(fs.existsSync(installed), false, "a Claude Code newer than the minimum is left alone, not moved back");
	fs.writeFileSync(versionFile, "0.0.1");
	const npmUpdate = setup();
	assert.equal(npmUpdate.status, 0, npmUpdate.stderr);
	assert.equal(fs.readFileSync(installed, "utf8").trim(), allowed, "an older npm install is updated to the minimum with npm");
	assert.match(npmUpdate.stdout, new RegExp(`updated from 0\\.0\\.1 to ${minimum.replaceAll(".", "\\.")}`));
	fs.rmSync(installed);
	// npm installed it but blocked the postinstall, so `claude` is on PATH and fails: reinstall it.
	fs.writeFileSync(npmClaude, "#!/bin/bash\nexit 1\n", { mode: 0o755 });
	const repaired = setup();
	assert.equal(repaired.status, 0, repaired.stderr);
	assert.equal(fs.readFileSync(installed, "utf8").trim(), allowed, "a broken npm install is reinstalled");
	fs.rmSync(installed);
	// A broken Claude Code from elsewhere is reported, not replaced.
	fs.rmSync(path.join(bin, "claude"));
	fs.writeFileSync(path.join(bin, "claude"), "#!/bin/bash\nexit 1\n", { mode: 0o755 });
	const foreign = setup();
	assert.equal(foreign.status, 1);
	assert.match(foreign.stderr, /not installed by npm/);
	assert.equal(fs.existsSync(installed), false, "a broken install from elsewhere is left alone");
	fs.rmSync(path.join(bin, "claude"));
	// An older Claude Code from Anthropic's installer installs exactly the minimum, even with Pi's DISABLE_AUTOUPDATER set.
	const updated = path.join(scratch, "claude-updated");
	const native = path.join(scratch, "native", "versions", "0.0.1");
	fakeClaude(native, `if [ "$1" = install ]; then printf "%s|%s\\n" "$*" "\${DISABLE_AUTOUPDATER-unset}" > "${updated}"; [ -n "$UPDATE_STATUS" ] && exit "$UPDATE_STATUS"; echo "$2" > "${versionFile}"; exit 0; fi\n`);
	fs.symlinkSync(native, path.join(bin, "claude"));
	fs.writeFileSync(versionFile, "0.0.1");
	const nativeUpdate = run({ DISABLE_AUTOUPDATER: "1" });
	assert.equal(nativeUpdate.status, 0, nativeUpdate.stderr);
	assert.equal(fs.readFileSync(updated, "utf8").trim(), `install ${minimum}|unset`, "a native install runs `claude install <minimum>` without DISABLE_AUTOUPDATER");
	assert.equal(fs.existsSync(installed), false, "a native install is not replaced with npm's");
	fs.rmSync(updated);
	fs.writeFileSync(versionFile, "0.0.1");
	const nativeFailure = run({ UPDATE_STATUS: "3" });
	assert.equal(nativeFailure.status, 3, "a failed update reaches the update result");
	assert.match(nativeFailure.stderr, /Updating Claude Code .* failed; it still runs 0\.0\.1/);
	fs.rmSync(updated);
	// An update that reports success but leaves the old version fails the step.
	fakeClaude(native, `[ "$1" = install ] && exit 0\n`);
	const stuck = setup();
	assert.equal(stuck.status, 1);
	assert.match(stuck.stderr, /still runs 0\.0\.1 after the update/);
	// A Claude Code the user named in PI_CLAUDE_CODE_COMMAND is theirs to update.
	fakeClaude(native, `[ "$1" = install ] && touch "${updated}"\n`);
	const chosen = run({ PI_CLAUDE_CODE_COMMAND: path.join(bin, "claude") });
	assert.equal(chosen.status, 0, chosen.stderr);
	assert.equal(fs.existsSync(updated), false, "PI_CLAUDE_CODE_COMMAND is left alone");
	fs.rmSync(path.join(bin, "claude"));
	// An older Homebrew cask is upgraded with Homebrew.
	const brewed = path.join(scratch, "brewed");
	const caskClaude = path.join(scratch, "Caskroom", "claude-code", "0.0.1", "claude");
	fakeClaude(caskClaude);
	fs.symlinkSync(caskClaude, path.join(bin, "claude"));
	fs.writeFileSync(path.join(bin, "brew"), `#!/bin/bash\nprintf "%s\\n" "$*" > "${brewed}"\necho "${minimum}" > "${versionFile}"\n`, { mode: 0o755 });
	fs.writeFileSync(versionFile, "0.0.1");
	const caskUpdate = setup();
	assert.equal(caskUpdate.status, 0, caskUpdate.stderr);
	assert.equal(fs.readFileSync(brewed, "utf8").trim(), "upgrade --cask claude-code", "an older Homebrew cask is upgraded with Homebrew");
	assert.equal(fs.existsSync(installed), false, "a Homebrew install is not replaced with npm's");
	fs.rmSync(path.join(bin, "brew"));
	fs.rmSync(path.join(bin, "claude"));
	fs.writeFileSync(path.join(bin, "npm"), "#!/bin/bash\nexit 7\n", { mode: 0o755 });
	assert.equal(setup().status, 7, "installation failures reach the update result");

	// The Amp CLI updater installs only for enabled users without an existing `amp` command.
	const ampInstalled = path.join(scratch, "amp-installed");
	fs.writeFileSync(path.join(bin, "curl"), '#!/bin/bash\nprintf \'printf "%%s\\n" "$*" > "%s"\\n\' "$AMP_INSTALL_PROOF"\n', { mode: 0o755 });
	const setupAmp = () => spawnSync(process.execPath, [path.join(root, "scripts/ensure-amp.mjs")], {
		env: { ...env, PATH: `${bin}:/usr/bin:/bin`, AMP_INSTALL_PROOF: ampInstalled }, encoding: "utf8",
	});
	fs.writeFileSync(configPath, JSON.stringify({ features: { "amp-orbs": false } }));
	assert.equal(setupAmp().status, 0);
	assert.equal(fs.existsSync(ampInstalled), false, "disabled users do not install Amp CLI");
	fs.writeFileSync(configPath, "{}");
	assert.equal(setupAmp().status, 0);
	assert.equal(fs.existsSync(ampInstalled), true, "enabled users without amp run the Amp CLI installer");
	fs.rmSync(ampInstalled);
	fs.writeFileSync(path.join(bin, "amp"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
	assert.equal(setupAmp().status, 0);
	assert.equal(fs.existsSync(ampInstalled), false, "existing Amp CLI installations stay untouched");
	fs.rmSync(path.join(bin, "amp"));
	fs.writeFileSync(path.join(bin, "curl"), "#!/bin/bash\nexit 9\n", { mode: 0o755 });
	assert.equal(setupAmp().status, 9, "Amp CLI installation failures reach the update result");
	console.log("ok: feature choices, migration, Claude Code and Amp CLI prerequisite installation");
} finally {
	fs.rmSync(scratch, { recursive: true, force: true });
}
