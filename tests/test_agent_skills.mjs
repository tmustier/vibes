// scripts/agent-skills.mjs: shares Vibes skills through ~/.agents/skills, moves the user's own Pi
// skills there without breaking old paths, mirrors to Claude Code, and never touches what it didn't make.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const root = realpathSync(resolve(import.meta.dirname, ".."));
const home = realpathSync(mkdtempSync(join(tmpdir(), "vibes-agent-skills-")));
const agent = join(home, ".pi/agent");
const bin = join(home, "bin");
const skill = (dir, name) => {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${dir}\n---\n`);
};
const isLink = (path) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
// The user's setup: a plain Pi skill, a linked one, one inside a repository, one whose name is taken
// in ~/.agents/skills, a Claude Code skill named like a Vibes one, and Vibes' surf switched off.
skill(join(agent, "skills/mine"), "mine");
skill(join(home, "projects/linked"), "linked");
mkdirSync(join(agent, "skills"), { recursive: true });
execFileSync("ln", ["-s", join(home, "projects/linked"), join(agent, "skills/linked")]);
skill(join(agent, "skills/repo"), "repo");
execFileSync("git", ["init", "-q", join(agent, "skills/repo")]);
skill(join(agent, "skills/clash"), "clash");
skill(join(home, ".agents/skills/clash"), "clash");
skill(join(home, ".claude/skills/visual-verify"), "visual-verify");
// Links the user already made to Vibes' own copies.
execFileSync("ln", ["-s", join(root, "skills/chrome-cookies"), join(home, ".agents/skills/chrome-cookies")]);
execFileSync("ln", ["-s", join(root, "skills/bro"), join(home, ".claude/skills/bro")]);
// A broken link the user left behind.
execFileSync("ln", ["-s", join(home, "gone"), join(home, ".claude/skills/linkedin-lookup")]);
writeFileSync(join(agent, "settings.json"), JSON.stringify({
	packages: [{ source: "git:github.com/tmustier/vibes", skills: ["-skills/google-workspace-stack/SKILL.md"] }],
}));
mkdirSync(bin);
// Like the real CLI, `claude mcp add/remove` records the server in ~/.claude.json.
writeFileSync(join(bin, "claude"), `#!${process.execPath}
const fs = require("node:fs"), file = ${JSON.stringify(join(home, ".claude.json"))}, args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(home, "claude-calls"))}, args.join(" ") + "\\n");
const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { mcpServers: {} };
if (args[1] === "add" && args[4] === "computer-use") { console.error('Cannot add MCP server "computer-use": this name is reserved.'); process.exit(1); }
if (args[1] === "add") {
	const sep = args.indexOf("--");
	const env = {};
	for (let i = 5; i < sep; i += 2) if (args[i] === "-e" && args[i + 1]) { const eq = args[i + 1].indexOf("="); env[args[i + 1].slice(0, eq)] = args[i + 1].slice(eq + 1); }
	const [command, ...rest] = args.slice(sep + 1);
	state.mcpServers[args[4]] = { type: "stdio", command, args: rest, ...(Object.keys(env).length ? { env } : {}) };
}
if (args[1] === "remove") delete state.mcpServers[args[2]];
fs.writeFileSync(file, JSON.stringify(state));
`);
chmodSync(join(bin, "claude"), 0o755);
const env = { ...process.env, HOME: home, PI_CODING_AGENT_DIR: agent, PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin` };
const sync = () => execFileSync(process.execPath, [join(root, "scripts/agent-skills.mjs"), "sync"], { env, encoding: "utf8" });
const shared = (name) => join(home, ".agents/skills", name);
const claude = (name) => join(home, ".claude/skills", name);
try {
	// A personal opt-out before the first sync must prevent all changes.
	writeFileSync(join(agent, "vibes.json"), JSON.stringify({ features: { "agent-skills": false } }));
	sync();
	assert.ok(!isLink(join(agent, "skills/mine")) && !existsSync(shared("mine")));
	assert.ok(!existsSync(join(agent, "vibes-agent-skills.json")) && !existsSync(join(home, "claude-calls")));
	assert.ok(!isLink(shared("pi")) && !isLink(claude("chrome-cookies")));

	writeFileSync(join(agent, "vibes.json"), JSON.stringify({ features: { surf: false } }));
	sync();
	// Vibes skills are linked into the shared folder; Pi-only ones and switched-off ones are not.
	assert.equal(readlinkSync(shared("amp-orbs")), join(root, "skills/amp-orbs"));
	assert.ok(existsSync(join(claude("amp-orbs"), "SKILL.md")));
	assert.ok(!isLink(shared("google-workspace-stack")), "respects exclusions on the public package");
	assert.equal(readlinkSync(shared("ask-granola")), join(root, "skills/ask-granola"));
	assert.equal(readlinkSync(shared("theory-of-mind")), join(root, "skills/theory-of-mind"));
	assert.equal(readlinkSync(shared("pi")), join(root, "agent-skills/pi"));
	assert.ok(!existsSync(shared("unslop")) && !existsSync(shared("extending-pi")));
	assert.ok(!existsSync(shared("surf")) && !existsSync(shared("deep-x-research")), "surf is switched off");

	// The user's own skills: a plain one moves and leaves a link; linked and repository ones stay put.
	assert.ok(!isLink(shared("mine")) && isLink(join(agent, "skills/mine")));
	assert.equal(readFileSync(join(agent, "skills/mine/SKILL.md"), "utf8"), readFileSync(join(shared("mine"), "SKILL.md"), "utf8"));
	assert.equal(readlinkSync(shared("linked")), join(home, "projects/linked"));
	assert.equal(readlinkSync(join(agent, "skills/linked")), join(home, "projects/linked"));
	assert.ok(!isLink(join(agent, "skills/repo")) && existsSync(join(agent, "skills/repo/.git")), "a repository stays put");
	assert.equal(realpathSync(shared("repo")), join(agent, "skills/repo"));
	assert.ok(!isLink(join(agent, "skills/clash")) && !isLink(shared("clash")), "a taken name leaves both alone");

	// Claude Code gets a link to everything shared, except names it already has.
	assert.equal(readlinkSync(claude("ask-granola")), shared("ask-granola"));
	assert.equal(readlinkSync(claude("mine")), shared("mine"));
	assert.ok(!isLink(claude("visual-verify")), "Claude Code's own visual-verify stays");
	assert.match(readFileSync(join(home, "claude-calls"), "utf8"), /^mcp add -s user vibes-computer-use -- .*codex-computer-use-mcp/m);

	// The user's own links to Vibes skills already do the job; they stay theirs and stay put.
	assert.equal(readlinkSync(shared("chrome-cookies")), join(root, "skills/chrome-cookies"));
	assert.equal(readlinkSync(claude("bro")), join(root, "skills/bro"));
	// A broken link is still the user's to clear.
	assert.equal(readlinkSync(claude("linkedin-lookup")), join(home, "gone"), "left for the user to clear");

	// Running again changes nothing.
	const calls = readFileSync(join(home, "claude-calls"), "utf8");
	sync();
	assert.equal(readFileSync(join(home, "claude-calls"), "utf8"), calls, "Computer Use is added once");
	assert.ok(!isLink(shared("mine")));

	writeFileSync(join(agent, "vibes.json"), JSON.stringify({ features: { surf: false, "amp-orbs": false } }));
	sync();
	assert.ok(!isLink(shared("amp-orbs")) && !isLink(claude("amp-orbs")), "Amp opt-out removes shared links");

	// The experimental pi-computer-use bridge replaces Codex Computer Use, run against the `pi` on PATH.
	const piRoot = join(home, "pi-install/lib/node_modules/@earendil-works/pi-coding-agent");
	mkdirSync(join(piRoot, "dist"), { recursive: true });
	writeFileSync(join(piRoot, "package.json"), JSON.stringify({ name: "@earendil-works/pi-coding-agent" }));
	writeFileSync(join(piRoot, "dist/cli.js"), "", { mode: 0o755 });
	execFileSync("ln", ["-s", join(piRoot, "dist/cli.js"), join(bin, "pi")]);
	const server = () => JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).mcpServers["vibes-computer-use"];
	writeFileSync(join(agent, "vibes.json"), JSON.stringify({ features: { "agent-skills": true, surf: false, "pi-computer-use-mcp": true } }));
	sync();
	assert.match(server().args[0], /codex-computer-use-mcp/, "the bridge needs pi-computer-use on too");
	writeFileSync(join(agent, "vibes.json"), JSON.stringify({ features: { "agent-skills": true, surf: false, "pi-computer-use": true, "pi-computer-use-mcp": true } }));
	sync();
	assert.deepEqual(server().args, [join(root, "scripts/pi-computer-use-mcp.mjs"), "--pi", piRoot]);
	writeFileSync(join(agent, "vibes.json"), JSON.stringify({ features: { "agent-skills": true, surf: false, "pi-computer-use": true } }));
	sync();
	assert.match(server().args[0], /codex-computer-use-mcp/, "switching the bridge off restores Codex Computer Use");

	// UI Harness: replaces surf/deep-x-research skills and Claude Code's Computer Use server once built.
	const uiHarnessRoot = join(agent, "vibes-ui-harness");
	const uiHarnessBin = join(uiHarnessRoot, "bin/ui-harness");
	const uiHarnessApp = process.platform === "darwin" ? join(uiHarnessRoot, "UI Harness Mac Tools.app") : null;
	const uiHarnessSkill = join(uiHarnessRoot, "skill");
	writeFileSync(join(agent, "vibes.json"), JSON.stringify({ features: { "amp-orbs": false, "ui-harness": true } }));
	sync();
	assert.equal(server(), undefined, "unbuilt ui-harness removes old Computer Use server instead of falling back");
	assert.ok(!isLink(shared("amp-orbs")) && !isLink(claude("amp-orbs")));
	assert.ok(!isLink(shared("ui-harness")), "never link an unbuilt skill");
	assert.ok(!existsSync(shared("surf")) && !existsSync(shared("deep-x-research")), "ui-harness disables surf skills");
	mkdirSync(dirname(uiHarnessBin), { recursive: true });
	writeFileSync(uiHarnessBin, "#!/bin/sh\n");
	skill(uiHarnessSkill, "ui-harness");
	if (uiHarnessApp) {
		mkdirSync(join(uiHarnessApp, "Contents/MacOS"), { recursive: true });
		writeFileSync(join(uiHarnessApp, "Contents/MacOS/ui-harness-mac-tools"), "#!/bin/sh\n");
	}
	const { PINNED_COMMIT } = await import("../lib/ui-harness.ts");
	writeFileSync(join(agent, "vibes-ui-harness.json"), JSON.stringify({ commit: PINNED_COMMIT, binary: uiHarnessBin, app: uiHarnessApp, skillDir: uiHarnessSkill }));
	sync();
	assert.equal(readlinkSync(shared("ui-harness")), uiHarnessSkill);
	assert.equal(readlinkSync(claude("ui-harness")), shared("ui-harness"));
	assert.equal(server().command, uiHarnessBin);
	assert.deepEqual(server().args, ["mcp"]);
	if (uiHarnessApp) assert.deepEqual(server().env, { BH_COMPUTER_USE_COMMAND: uiHarnessApp });

	// Off: Vibes' links go; moved skills, the user's links and everything else stay.
	writeFileSync(join(agent, "vibes.json"), JSON.stringify({ features: { "agent-skills": false } }));
	sync();
	for (const name of ["amp-orbs", "ask-granola", "theory-of-mind", "pi", "ui-harness"]) assert.ok(!isLink(shared(name)) && !isLink(claude(name)), name);
	assert.ok(!existsSync(claude("mine")));
	assert.ok(existsSync(join(shared("mine"), "SKILL.md")) && existsSync(join(agent, "skills/mine/SKILL.md")));
	assert.ok(existsSync(shared("clash")) && existsSync(claude("visual-verify")));
	assert.ok(isLink(shared("chrome-cookies")) && isLink(claude("bro")), "the user's own links stay when it is off");
	assert.match(readFileSync(join(home, "claude-calls"), "utf8"), /^mcp remove vibes-computer-use -s user$/m);
	assert.deepEqual(JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).mcpServers, {});
	console.log("ok");
} finally {
	rmSync(home, { recursive: true, force: true });
}
