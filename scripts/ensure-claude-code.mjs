#!/usr/bin/env node
// Install the provider's CLI prerequisite when missing or broken; leave working installations alone.
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { featureDefaults, readFeatureConfig } from "../lib/features.ts";

const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
const features = readFeatureConfig(join(agentDir, "vibes.json"));
if (!(features["claude-code"] ?? featureDefaults["claude-code"])) process.exit(0);

const PACKAGE = "@anthropic-ai/claude-code";
const command = process.env.PI_CLAUDE_CODE_COMMAND || "claude";
const locate = () => {
	const found = spawnSync("bash", ["-c", 'command -v "$1"', "bash", command], { encoding: "utf8" });
	return found.status === 0 ? found.stdout.trim() : undefined;
};
// agent-default (not a user rule): 2026-12-17. A healthy `claude --version` answers in well under a second.
const runs = () => spawnSync(command, ["--version"], { stdio: "ignore", timeout: 30_000 }).status === 0;

const path = locate();
if (path && runs()) {
	console.log("Claude Code is already installed; left alone.");
	process.exit(0);
}
if (process.env.PI_CLAUDE_CODE_COMMAND) {
	console.error(path ? `PI_CLAUDE_CODE_COMMAND does not run: ${command} --version failed` : `PI_CLAUDE_CODE_COMMAND is not available: ${command}`);
	process.exit(1);
}
// Repair only npm's own global install; a Claude Code from Homebrew or Anthropic's installer is the user's to fix.
if (path && !(() => { try { return realpathSync(path); } catch { return path; } })().includes(`/node_modules/${PACKAGE}/`)) {
	console.error(`Claude Code at ${path} does not run (\`claude --version\` failed). It was not installed by npm, so Vibes left it alone: reinstall it the way it was installed.`);
	process.exit(1);
}
if (path) console.log("Claude Code is installed but does not run; reinstalling it with its install script allowed.");
// Claude Code's postinstall puts its native binary in place. npm 12 blocks dependency install scripts unless
// allowed, and Vibes' own .npmrc turns them off, so allow this one package explicitly (#1918).
const install = spawnSync("npm", ["install", "-g", "--ignore-scripts=false", `--allow-scripts=${PACKAGE}`, PACKAGE], { stdio: "inherit", cwd: homedir() });
if (install.error) console.error(install.error.message);
if (install.status !== 0) process.exit(install.status ?? 1);
if (!runs()) {
	console.error("Claude Code installed, but `claude --version` still fails. Check the npm output above for a blocked install script.");
	process.exit(1);
}
console.log("Claude Code installed. Run `claude auth login`, then `/claude-code-status` in Pi.");
