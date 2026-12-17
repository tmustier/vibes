import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isFeatureEnabled } from "../lib/features.ts";
import { inheritedPermissions } from "../lib/ui-harness-permissions.mjs";
import { binaryPath, helperAppPath, helperExecutablePath, MCP_SERVER_NAME, PINNED_COMMIT, skillDir, statePath, uiHarnessBuilt, uiHarnessMcpConfig } from "../lib/ui-harness.ts";

assert.equal(isFeatureEnabled("ui-harness", {}), true, "ui-harness defaults on");
assert.equal(isFeatureEnabled("ui-harness", { "ui-harness": false }), false, "ui-harness: false turns browser and desktop control off");

const scratch = mkdtempSync(join(tmpdir(), "vibes-ui-harness-test-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = scratch;

try {
	const { default: uiHarnessExtension } = await import("../extensions/ui-harness.ts");

	const loadExtension = async () => {
		const registeredServers = new Map();
		const commands = new Map();
		const handlers = new Map();
		const pi = {
			registerMcpServer(name, config) {
				registeredServers.set(name, config);
			},
			registerCommand(name, def) {
				commands.set(name, def);
			},
			on(event, fn) {
				handlers.set(event, [...(handlers.get(event) ?? []), fn]);
			},
		};
		await uiHarnessExtension(pi);
		return { registeredServers, commands, handlers };
	};

	// Turned off: registers nothing, and the build script creates nothing.
	writeFileSync(join(scratch, "vibes.json"), JSON.stringify({ features: { "ui-harness": false } }));
	execFileSync(process.execPath, [join(import.meta.dirname, "../scripts/ui-harness-helper.mjs"), "install"], { env: { ...process.env, HOME: scratch } });
	assert.deepEqual(readdirSync(scratch), ["vibes.json"], "a disabled helper does not create build directories");
	const off = await loadExtension();
	assert.equal(off.registeredServers.size, 0);
	assert.equal(off.commands.size, 0);
	assert.equal(off.handlers.size, 0);

	// On by default, not built yet: schedules background build on session_start, registers no MCP server yet.
	writeFileSync(join(scratch, "vibes.json"), JSON.stringify({ features: {} }));
	assert.equal(uiHarnessBuilt(), false);
	const unbuilt = await loadExtension();
	assert.equal(unbuilt.registeredServers.size, 0);
	assert.equal(unbuilt.commands.size, 0);
	assert.equal((unbuilt.handlers.get("session_start") ?? []).length, 1);
	// Only an interactive Pi starts the build: not RPC/print runs, and not the hidden `vibes check`.
	const [startBuild] = unbuilt.handlers.get("session_start");
	const notices = [];
	const ui = { notify: (message) => notices.push(message) };
	startBuild({}, { hasUI: true, mode: "rpc", ui });
	process.env.VIBES_CHECK_READY = join(scratch, "ready");
	startBuild({}, { hasUI: true, mode: "tui", ui });
	delete process.env.VIBES_CHECK_READY;
	assert.deepEqual(notices, []);

	// Built at pinned commit: registers MCP server, discovers skill, registers /ui-harness-setup.
	const bin = binaryPath();
	const skill = skillDir();
	const app = process.platform === "darwin" ? helperAppPath() : null;
	mkdirSync(dirname(bin), { recursive: true });
	writeFileSync(bin, "#!/bin/sh\n");
	mkdirSync(skill, { recursive: true });
	writeFileSync(join(skill, "SKILL.md"), "---\nname: ui-harness\ndescription: test\n---\n");
	if (app) {
		mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
		writeFileSync(join(app, "Contents", "MacOS", "ui-harness-mac-tools"), "#!/bin/sh\n");
	}
	writeFileSync(statePath(), JSON.stringify({ commit: "stale", binary: bin, app, skillDir: skill }));
	assert.equal(uiHarnessBuilt(), false, "an old commit must be rebuilt");
	writeFileSync(statePath(), JSON.stringify({ commit: PINNED_COMMIT, binary: bin, app, skillDir: skill }));
	assert.equal(uiHarnessBuilt(), true);

	const built = await loadExtension();
	assert.equal(built.registeredServers.has(MCP_SERVER_NAME), true);
	const server = built.registeredServers.get(MCP_SERVER_NAME);
	assert.equal(server.command, bin);
	assert.deepEqual(server.args, ["mcp"]);
	assert.equal(server.exposure, "codemode");
	// The stub helper cannot report permissions, so the helper runs as its own app with the app's grants.
	if (app) assert.deepEqual(server.env, { BH_COMPUTER_USE_COMMAND: app });
	assert.equal(built.commands.has("ui-harness-setup"), true);

	// A helper that reports both permissions as a child of this process runs as Pi's child, using the terminal's grants.
	const fakeHelper = join(scratch, "fake-helper.mjs");
	const answer = (granted) => `#!${process.execPath}
import { createInterface } from "node:readline";
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
	const { id, method, params } = JSON.parse(line);
	if (id === undefined) return;
	if (method === "initialize") return send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } });
	if (method === "tools/call") return send({ id, result: { content: [], structuredContent: { accessibility: true, screen_recording: ${granted} } } });
	send({ id, result: {} });
});
`;
	writeFileSync(fakeHelper, answer(true), { mode: 0o755 });
	assert.equal(await inheritedPermissions(fakeHelper), true);
	writeFileSync(fakeHelper, answer(false), { mode: 0o755 });
	assert.equal(await inheritedPermissions(fakeHelper), false, "both permissions are needed");
	assert.equal(await inheritedPermissions(join(scratch, "missing")), false);
	assert.deepEqual(uiHarnessMcpConfig("darwin", true).env, { BH_COMPUTER_USE_COMMAND: helperExecutablePath() });
	assert.deepEqual(uiHarnessMcpConfig("darwin", false).env, { BH_COMPUTER_USE_COMMAND: helperAppPath() });
	const discover = built.handlers.get("resources_discover") ?? [];
	assert.equal(discover.length, 1);
	assert.deepEqual(await discover[0](), { skillPaths: [skill] });

	console.log("ok: ui-harness default, build detection, and MCP registration");
} finally {
	if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
	rmSync(scratch, { recursive: true, force: true });
}
