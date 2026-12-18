#!/usr/bin/env node
// Install the provider's CLI prerequisite when missing or broken, and bring a working one up to the tested minimum
// (`claudeCodeMinimum` in package.json) the way it was installed; leave anything at or above it alone. Pi turns off
// Claude Code's own updater, and an old Claude Code can serve a model with a smaller context window than Pi expects
// (Fable 5.2 got 200k on 2.1.302). The nightly update raises the minimum once it has checked a new release.
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { featureDefaults, readFeatureConfig } from "../lib/features.ts";

const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
const features = readFeatureConfig(join(agentDir, "vibes.json"));
if (!(features["claude-code"] ?? featureDefaults["claude-code"])) process.exit(0);

const PACKAGE = "@anthropic-ai/claude-code";
const MINIMUM = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8")).claudeCodeMinimum;
if (!/^\d+\.\d+\.\d+$/u.test(MINIMUM ?? "")) {
	console.error(`package.json claudeCodeMinimum must be a version such as 2.1.352, not ${JSON.stringify(MINIMUM)}.`);
	process.exit(1);
}
const parts = (version) => version.split(".").map(Number);
const below = (version, minimum) => {
	const [a, b] = [parts(version), parts(minimum)];
	for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
	return false;
};
const command = process.env.PI_CLAUDE_CODE_COMMAND || "claude";
const locate = () => {
	const found = spawnSync("bash", ["-c", 'command -v "$1"', "bash", command], { encoding: "utf8" });
	return found.status === 0 ? found.stdout.trim() : undefined;
};
// agent-default (not a user rule): 2026-12-17. A healthy `claude --version` answers in well under a second.
const runs = () => spawnSync(command, ["--version"], { stdio: "ignore", timeout: 30_000 }).status === 0;

const path = locate();
const resolved = () => { try { return realpathSync(path); } catch { return path; } };
const npmInstall = () => {
	// Claude Code's postinstall puts its native binary in place. npm 12 blocks dependency install scripts unless
	// allowed, and Vibes' own .npmrc turns them off, so allow this one package explicitly (#1918).
	const install = spawnSync("npm", ["install", "-g", "--ignore-scripts=false", `--allow-scripts=${PACKAGE}`, `${PACKAGE}@${MINIMUM}`], { stdio: "inherit", cwd: homedir() });
	if (install.error) console.error(install.error.message);
	return install.status ?? 1;
};
const version = () => spawnSync(command, ["--version"], { encoding: "utf8", timeout: 30_000 }).stdout?.match(/\d+\.\d+\.\d+/u)?.[0];

if (path && runs()) {
	if (process.env.PI_CLAUDE_CODE_COMMAND) {
		console.log(`Claude Code from PI_CLAUDE_CODE_COMMAND (${command}) is the user's choice; left alone.`);
		process.exit(0);
	}
	const before = version();
	if (!before) {
		console.error(`Claude Code at ${path} runs but \`claude --version\` printed no version, so Vibes left it alone.`);
		process.exit(1);
	}
	if (!below(before, MINIMUM)) {
		console.log(`Claude Code ${before} meets the tested minimum ${MINIMUM}; left alone.`);
		process.exit(0);
	}
	console.log(`Claude Code ${before} is older than the tested minimum ${MINIMUM}; updating it.`);
	const real = resolved();
	const cask = real.match(/\/Caskroom\/([^/]+)\//u)?.[1];
	let status;
	if (real.includes(`/node_modules/${PACKAGE}/`)) {
		status = npmInstall();
	} else if (cask) {
		// Homebrew installs the cask's current version, which can be newer than the tested minimum.
		status = spawnSync("brew", ["upgrade", "--cask", cask], { stdio: "inherit" }).status ?? 1;
	} else {
		// Anthropic's native installer, which installs an exact version. DISABLE_AUTOUPDATER, which Pi sets
		// for its own requests, must not stop this deliberate update.
		const env = { ...process.env };
		delete env.DISABLE_AUTOUPDATER;
		const update = spawnSync(command, ["install", MINIMUM], { stdio: "inherit", env });
		if (update.error) console.error(update.error.message);
		status = update.status ?? 1;
	}
	if (status !== 0) {
		console.error(`Updating Claude Code at ${path} failed; it still runs ${before}.`);
		process.exit(status);
	}
	if (!runs()) {
		console.error("Claude Code updated, but `claude --version` now fails. Check the output above.");
		process.exit(1);
	}
	const after = version();
	if (!after || below(after, MINIMUM)) {
		console.error(`Claude Code still runs ${after ?? "an unknown version"} after the update; the tested minimum is ${MINIMUM}.`);
		process.exit(1);
	}
	console.log(`Claude Code updated from ${before} to ${after}.`);
	process.exit(0);
}
if (process.env.PI_CLAUDE_CODE_COMMAND) {
	console.error(path ? `PI_CLAUDE_CODE_COMMAND does not run: ${command} --version failed` : `PI_CLAUDE_CODE_COMMAND is not available: ${command}`);
	process.exit(1);
}
// Repair only npm's own global install; a Claude Code from Homebrew or Anthropic's installer is the user's to fix.
if (path && !resolved().includes(`/node_modules/${PACKAGE}/`)) {
	console.error(`Claude Code at ${path} does not run (\`claude --version\` failed). It was not installed by npm, so Vibes left it alone: reinstall it the way it was installed.`);
	process.exit(1);
}
if (path) console.log("Claude Code is installed but does not run; reinstalling it with its install script allowed.");
const installed = npmInstall();
if (installed !== 0) process.exit(installed);
if (!runs()) {
	console.error("Claude Code installed, but `claude --version` still fails. Check the npm output above for a blocked install script.");
	process.exit(1);
}
console.log("Claude Code installed. Run `claude auth login`, then `/claude-code-status` in Pi.");
