// scripts/agent-skills.mjs: shares Vibes skills through ~/.agents/skills, moves the user's own Pi
// skills there without breaking old paths, mirrors to Claude Code, and never touches what it didn't make.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
// in ~/.agents/skills, a Claude Code skill named like a Vibes one, and a retired surf choice.
skill(join(agent, "skills/mine"), "mine");
skill(join(home, "projects/linked"), "linked");
mkdirSync(join(agent, "skills"), { recursive: true });
execFileSync("ln", ["-s", join(home, "projects/linked"), join(agent, "skills/linked")]);
skill(join(agent, "skills/repo"), "repo");
execFileSync("git", ["init", "-q", join(agent, "skills/repo")]);
skill(join(agent, "skills/clash"), "clash");
skill(join(home, ".agents/skills/clash"), "clash");
skill(join(home, ".claude/skills/visual-verify"), "visual-verify");
// Links the user already made to Vibes' own copies, like the hand-made Claude Code links we found.
execFileSync("ln", ["-s", join(root, "skills/chrome-cookies"), join(home, ".agents/skills/chrome-cookies")]);
execFileSync("ln", ["-s", join(root, "skills/bro"), join(home, ".claude/skills/bro")]);
// A broken link the user left behind.
execFileSync("ln", ["-s", join(home, "gone"), join(home, ".claude/skills/linkedin-lookup")]);
writeFileSync(join(agent, "vibes.json"), JSON.stringify({ features: { "agent-skills": true, surf: false } }));
// What an earlier Vibes recorded: links to Surf's skills, which are gone with surf-cli, and Codex
// Computer Use as Claude Code's server.
const oldSurf = join(root, "node_modules/surf-cli/skills/surf");
const oldCodex = { command: process.execPath, args: [join(root, "node_modules/codex-computer-use-mcp/dist/mcp-server.js")] };
mkdirSync(join(home, ".agents/skills"), { recursive: true });
execFileSync("ln", ["-s", oldSurf, join(home, ".agents/skills/surf")]);
execFileSync("ln", ["-s", join(home, ".agents/skills/surf"), join(home, ".claude/skills/surf")]);
writeFileSync(join(agent, "vibes-agent-skills.json"), JSON.stringify({ shared: { surf: oldSurf }, claude: { surf: join(home, ".agents/skills/surf") }, moved: [], computerUse: oldCodex }));
writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: { "vibes-computer-use": { type: "stdio", ...oldCodex } } }));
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
	sync();
	// Vibes skills are linked into the shared folder; Pi-only ones and switched-off ones are not.
	assert.equal(readlinkSync(shared("amp-orbs")), join(root, "skills/amp-orbs"));
	assert.equal(readlinkSync(shared("ask-granola")), join(root, "skills/ask-granola"));
	assert.equal(readlinkSync(shared("theory-of-mind")), join(root, "skills/theory-of-mind"));
	assert.equal(readlinkSync(shared("pi")), join(root, "agent-skills/pi"));
	assert.ok(!existsSync(shared("unslop")) && !existsSync(shared("extending-pi")));
	assert.ok(!isLink(shared("surf")) && !isLink(claude("surf")), "the recorded links to Surf's removed skills go");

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
	// The recorded Codex Computer Use server goes, and nothing replaces it until UI Harness is built.
	assert.equal(readFileSync(join(home, "claude-calls"), "utf8"), "mcp remove vibes-computer-use -s user\n");
	assert.deepEqual(JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).mcpServers, {});

	// The user's own links to Vibes skills already do the job; they stay theirs and stay put.
	assert.equal(readlinkSync(shared("chrome-cookies")), join(root, "skills/chrome-cookies"));
	assert.equal(readlinkSync(claude("bro")), join(root, "skills/bro"));
	// A broken link is not the user's skill: nothing loads from it, so Vibes doesn't keep it either.
	assert.equal(readlinkSync(claude("linkedin-lookup")), join(home, "gone"), "left for the user to clear");

	// Rex may appear after the first sync. Use its shared loader, never --force or hook setup.
	const rex = join(bin, "rex");
	const rexCalls = join(home, "rex-calls");
	writeFileSync(rex, `#!/bin/sh
echo "$*" >> "$HOME/rex-calls"
mkdir -p "$HOME/.agents/skills/rex"
echo loader > "$HOME/.agents/skills/rex/SKILL.md"
`, { mode: 0o755 });
	sync();
	assert.equal(readFileSync(rexCalls, "utf8"), "skill setup --agent pi\n");
	assert.equal(readlinkSync(claude("rex")), shared("rex"));

	// Running again changes nothing.
	const calls = readFileSync(join(home, "claude-calls"), "utf8");
	sync();
	assert.equal(readFileSync(join(home, "claude-calls"), "utf8"), calls, "nothing more to add or remove");
	assert.ok(!isLink(shared("mine")));

	assert.equal(readFileSync(rexCalls, "utf8"), "skill setup --agent pi\n", "existing loader skips Rex entirely");
	rmSync(shared("rex"), { recursive: true });
	writeFileSync(rex, "#!/bin/sh\necho unsupported >&2\nexit 1\n");
	assert.match(sync(), /Rex skill setup skipped: unsupported/);
	skill(shared("rex"), "rex");
	assert.doesNotMatch(sync(), /Rex skill setup/, "a custom skill also skips setup");
	rmSync(rex);

	// UI Harness: Claude Code's browser and desktop server, and a shared skill, once built.
	const server = () => JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).mcpServers["vibes-computer-use"];
	const uiHarnessRoot = join(agent, "vibes-ui-harness");
	const uiHarnessBin = join(uiHarnessRoot, "bin/ui-harness");
	const uiHarnessApp = process.platform === "darwin" ? join(uiHarnessRoot, "UI Harness Mac Tools.app") : null;
	const uiHarnessSkill = join(uiHarnessRoot, "skill");
	writeFileSync(join(agent, "vibes.json"), JSON.stringify({ features: { "agent-skills": true, "ui-harness": true } }));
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
	for (const name of ["amp-orbs", "ask-granola", "theory-of-mind", "pi"]) assert.ok(!existsSync(shared(name)) && !existsSync(claude(name)), name);
	assert.ok(!existsSync(claude("mine")));
	assert.ok(!isLink(claude("rex")) && existsSync(join(shared("rex"), "SKILL.md")));
	assert.ok(existsSync(join(shared("mine"), "SKILL.md")) && existsSync(join(agent, "skills/mine/SKILL.md")));
	assert.ok(existsSync(shared("clash")) && existsSync(claude("visual-verify")));
	assert.ok(isLink(shared("chrome-cookies")) && isLink(claude("bro")), "the user's own links stay when it is off");
	assert.match(readFileSync(join(home, "claude-calls"), "utf8"), /^mcp remove vibes-computer-use -s user$/m);
	assert.deepEqual(JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).mcpServers, {});

	const copy = join(home, "vibes-copy");
	mkdirSync(join(copy, "scripts"), { recursive: true });
	copyFileSync(join(root, "scripts/agent-skills.mjs"), join(copy, "scripts/agent-skills.mjs"));
	symlinkSync(join(root, "lib"), join(copy, "lib"));
	mkdirSync(join(copy, "skills/bro"), { recursive: true });
	skill(join(copy, "skills/ask-granola"), "ask-granola");
	writeFileSync(join(agent, "vibes.json"), JSON.stringify({ features: { "ui-harness": false } }));
	execFileSync(process.execPath, [join(copy, "scripts/agent-skills.mjs"), "sync"], { env });
	assert.ok(!isLink(shared("bro")), "a folder without SKILL.md is not a skill");
	assert.equal(readlinkSync(shared("ask-granola")), join(copy, "skills/ask-granola"));
	console.log("ok");
} finally {
	rmSync(home, { recursive: true, force: true });
}
