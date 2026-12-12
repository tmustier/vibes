#!/usr/bin/env node
// Vibes skills for every agent, through the shared ~/.agents/skills folder (`agent-skills` feature).
//
//   agent-skills.mjs sync   opt in with "agent-skills": true in vibes.json features.
//
// Most agents read ~/.agents/skills: Pi, Codex, Amp, Antigravity, OpenCode, Droid and Cursor.
// With the feature on, sync:
//   1. links each Vibes skill that doesn't need Pi into ~/.agents/skills. Pi keeps loading the same
//      files from Vibes and skips the links, because they lead to the same files.
//   2. moves the user's own skills from ~/.pi/agent/skills to ~/.agents/skills, leaving a link
//      behind so every old path keeps working.
//   3. links everything in ~/.agents/skills into ~/.claude/skills, because Claude Code doesn't read
//      ~/.agents/skills, and gives Claude Code the selected Computer Use MCP server, if enabled.
// A name the user already uses, or a skill they have switched off in Pi, stays theirs. Vibes only
// changes or removes links it made itself (recorded in vibes-agent-skills.json). Turning the
// feature off removes those links and the MCP server; moved skills stay where they are.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { isFeatureEnabled, readFeatureConfig } from "../lib/features.ts";
import { rootDir as uiHarnessRootDir, skillDir as uiHarnessSkillDir, uiHarnessBuilt, uiHarnessMcpConfig } from "../lib/ui-harness.ts";

const VIBES = realpathSync(join(import.meta.dirname, ".."));
const home = homedir();
const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(home, ".pi", "agent");
const SHARED_DIR = join(home, ".agents", "skills");
const CLAUDE_DIR = join(home, ".claude", "skills");
const PI_DIR = join(agentDir, "skills");
const STATE = join(agentDir, "vibes-agent-skills.json");
// Claude Code reserves the name `computer-use` for its own.
const COMPUTER_USE = "vibes-computer-use";

// Vibes skills that work from any agent, and the Vibes feature that switches each one off.
// extending-pi and unslop only work with Pi, so they stay Pi's.
const SKILLS = {
	"optional-skills/amp-orbs": "amp-orbs",
	"skills/ask-granola": null,
	"skills/bro": null,
	"skills/chrome-cookies": null,
	"skills/google-workspace-stack": null,
	"skills/linkedin-lookup": null,
	"skills/socratic-tutor": null,
	"skills/theory-of-mind": null,
	"skills/visual-verify": null,
	"node_modules/surf-cli/skills/surf": "surf",
	"node_modules/surf-cli/skills/deep-x-research": "surf",
	"node_modules/@earendil-works/pi-radius/skills/radius-api": "radius-api",
	"node_modules/mitsupi/skills/tmux": "tmux",
	"agent-skills/pi": null,
};

const readJson = (path, fallback) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback);
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });
const real = (path) => {
	try {
		return realpathSync(path);
	} catch {
		return undefined;
	}
};
const link = (target, path) => {
	mkdirSync(dirname(path), { recursive: true });
	symlinkSync(target, path);
};
const unlinkIf = (path, target) => {
	if (entry(path)?.isSymbolicLink() && readlinkSync(path) === target) unlinkSync(path);
};

const features = readFeatureConfig(join(agentDir, "vibes.json"));
const on = (name) => isFeatureEnabled(name, features);
const state = readJson(STATE, { shared: {}, claude: {}, moved: [], computerUse: null });
const report = [];

/** Skills the user switched off in Pi with an exclusion on the Vibes package, or has their own copy of. */
function theirs(name) {
	const settings = readJson(join(agentDir, "settings.json"), {});
	for (const pkg of settings.packages ?? []) {
		if (typeof pkg === "string" || !/tmustier\/vibes|\/vibes$/.test(pkg.source)) continue;
		if ((pkg.skills ?? []).some((filter) => /^[!-]/.test(filter) && (filter.includes(`/${name}/`) || filter.endsWith(`/${name}`) || filter.slice(1) === name))) return true;
	}
	// The last startup's own record of what Pi loaded: a loaded copy outside Vibes is the user's.
	const inventory = readJson(join(agentDir, "vibes-inventory.json"), { skills: [] });
	const vibes = [VIBES, real(join(agentDir, "git/github.com/tmustier/vibes")), real(uiHarnessRootDir())].filter(Boolean);
	return entry(join(PI_DIR, name)) !== undefined
		|| (inventory.skills ?? []).some((skill) => skill.name === name && skill.loaded
			&& !vibes.some((root) => (real(skill.path) ?? "").startsWith(`${root}/`)));
}

function shareVibesSkills(enabled) {
	const wanted = {};
	if (enabled) {
		for (const [source, feature] of Object.entries(SKILLS)) {
			const name = basename(source);
			if (feature && !on(feature)) continue;
			if (!existsSync(join(VIBES, source, "SKILL.md"))) continue;
			if (theirs(name)) {
				report.push(`kept your own ${name}`);
				continue;
			}
			wanted[name] = join(VIBES, source);
		}
		if (on("ui-harness") && uiHarnessBuilt()) {
			if (theirs("ui-harness")) report.push("kept your own ui-harness");
			else wanted["ui-harness"] = uiHarnessSkillDir();
		}
	}
	// Drop our links that are no longer wanted, or that point at an old location.
	for (const [name, target] of Object.entries(state.shared)) {
		if (wanted[name] !== target) unlinkIf(join(SHARED_DIR, name), target);
	}
	const made = state.shared;
	state.shared = {};
	for (const [name, target] of Object.entries(wanted)) {
		const path = join(SHARED_DIR, name);
		const found = entry(path);
		if (found && real(path) !== real(target)) {
			report.push(`kept your own ${name} in ~/.agents/skills`);
			continue;
		}
		// A link the user made to the same Vibes skill already works, and stays theirs.
		if (!found) link(target, path);
		if (!found || made[name] === target) state.shared[name] = target;
	}
}

/** Move the user's own skills to the shared folder, leaving a link at the old path. */
function moveOwnSkills() {
	if (!existsSync(PI_DIR)) return;
	for (const name of readdirSync(PI_DIR)) {
		const old = join(PI_DIR, name);
		const resolved = real(old);
		if (name.startsWith(".") || !resolved || !existsSync(join(resolved, "SKILL.md"))) continue;
		if (resolved.startsWith(`${VIBES}/`)) continue;
		const path = join(SHARED_DIR, name);
		if (entry(path)) {
			if (real(path) !== resolved) report.push(`left ~/.pi/agent/skills/${name}: ~/.agents/skills already has a different ${name}`);
			continue;
		}
		const inRepo = spawnSync("git", ["-C", resolved, "rev-parse", "--show-toplevel"], { stdio: "ignore" }).status === 0;
		if (entry(old).isSymbolicLink() || inRepo) {
			// The user's own link, or a skill inside a repository: point the shared folder at the same
			// files and leave them where they are.
			link(resolved, path);
		} else {
			mkdirSync(SHARED_DIR, { recursive: true });
			renameSync(old, path);
			symlinkSync(path, old);
		}
		state.moved.push(name);
		report.push(`moved ${name} to ~/.agents/skills`);
	}
}

/** Claude Code reads only its own folder: give it a link to each shared skill it doesn't have. */
function mirrorToClaude(enabled) {
	const wanted = {};
	if (enabled && existsSync(dirname(CLAUDE_DIR)) && existsSync(SHARED_DIR)) {
		for (const name of readdirSync(SHARED_DIR)) {
			if (!name.startsWith(".") && real(join(SHARED_DIR, name))) wanted[name] = join(SHARED_DIR, name);
		}
	}
	for (const [name, target] of Object.entries(state.claude)) {
		if (wanted[name] !== target) unlinkIf(join(CLAUDE_DIR, name), target);
	}
	const made = state.claude;
	state.claude = {};
	for (const [name, target] of Object.entries(wanted)) {
		const path = join(CLAUDE_DIR, name);
		const found = entry(path);
		if (!found) link(target, path);
		if (!found || made[name] === target) state.claude[name] = target;
	}
}

/** The Pi package folder of the `pi` on PATH, which the pi-computer-use MCP server runs in. */
function piPackage() {
	const found = spawnSync("bash", ["-c", "command -v pi"], { encoding: "utf8" }).stdout.trim();
	for (let dir = dirname(real(found) ?? "/"); dir !== "/"; dir = dirname(dir)) {
		if (readJson(join(dir, "package.json"), {}).name === "@earendil-works/pi-coding-agent") return dir;
	}
	return undefined;
}

/** Claude Code's Computer Use server: UI Harness when opted in and built, else pi-computer-use bridge or Codex Computer Use. */
function computerUseSpec() {
	if (on("ui-harness")) {
		if (!uiHarnessBuilt()) return null;
		const { command, args, env } = uiHarnessMcpConfig();
		return { command, args, env, label: "UI Harness" };
	}
	const pi = on("pi-computer-use") && on("pi-computer-use-mcp") && piPackage();
	if (pi) {
		return { command: process.execPath, args: [join(VIBES, "scripts/pi-computer-use-mcp.mjs"), "--pi", pi], label: "pi-computer-use (experimental)" };
	}
	if (on("computer-use")) {
		return { command: process.execPath, args: [join(VIBES, "node_modules/codex-computer-use-mcp/dist/mcp-server.js")], label: "Computer Use" };
	}
	return null;
}

const sameEnv = (a, b) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});

/** Claude Code gets Vibes' Computer Use, unless it already has one. Codex has its own. */
function computerUse(enabled) {
	if (spawnSync("bash", ["-c", "command -v claude"], { stdio: "ignore" }).status !== 0) return true;
	const servers = readJson(join(home, ".claude.json"), {}).mcpServers ?? {};
	const spec = enabled ? computerUseSpec() : null;
	const ours = Boolean(state.computerUse && servers[COMPUTER_USE]?.command === state.computerUse.command
		&& JSON.stringify(servers[COMPUTER_USE]?.args) === JSON.stringify(state.computerUse.args)
		&& sameEnv(servers[COMPUTER_USE]?.env, state.computerUse.env));
	const current = Boolean(ours && spec && state.computerUse.command === spec.command
		&& JSON.stringify(state.computerUse.args) === JSON.stringify(spec.args)
		&& sameEnv(state.computerUse.env, spec.env));
	const claude = (...argv) => {
		const result = spawnSync("claude", argv, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 });
		if (result.status !== 0) console.error(`claude ${argv.join(" ")} failed: ${(result.stderr || result.stdout || result.error?.message || "").trim()}`);
		return result.status === 0;
	};
	if (ours && (!spec || !current)) {
		if (!claude("mcp", "remove", COMPUTER_USE, "-s", "user")) return false;
		state.computerUse = null;
	}
	if (!spec || current) return true;
	const elsewhere = Object.entries(servers).some(([name, server]) => name === COMPUTER_USE || JSON.stringify(server).includes("codex-computer-use-mcp"));
	if (elsewhere && !ours) report.push("left Claude Code's own Computer Use server alone");
	if (elsewhere && !ours) return true;
	const envFlags = Object.entries(spec.env ?? {}).flatMap(([key, value]) => ["-e", `${key}=${value}`]);
	if (!claude("mcp", "add", "-s", "user", COMPUTER_USE, ...envFlags, "--", spec.command, ...spec.args)) return false;
	state.computerUse = { command: spec.command, args: spec.args, ...(spec.env ? { env: spec.env } : {}) };
	report.push(`gave Claude Code ${spec.label}`);
	return true;
}

if (process.argv[2] !== "sync") {
	console.error("usage: agent-skills.mjs sync");
	process.exit(2);
}
const enabled = on("agent-skills");
if (!enabled && !existsSync(STATE)) process.exit(0);
shareVibesSkills(enabled);
if (enabled) moveOwnSkills();
mirrorToClaude(enabled);
const ok = computerUse(enabled);
writeFileSync(STATE, `${JSON.stringify(state, null, "\t")}\n`);
console.log(enabled
	? `Vibes skills are in ~/.agents/skills (${Object.keys(state.shared).length}) and ~/.claude/skills (${Object.keys(state.claude).length} links)${report.length ? `; ${report.join("; ")}` : ""}`
	: "agent-skills is off: removed Vibes' links from ~/.agents/skills and ~/.claude/skills");
process.exit(ok ? 0 : 1);
