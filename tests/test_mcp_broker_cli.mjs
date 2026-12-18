// vibes mcp-broker on|sync|off: which servers move, and that moving them turns the feature on.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const agent = mkdtempSync(join(tmpdir(), "vibes-mcp-broker-cli-"));
const script = new URL("../scripts/mcp-broker.mjs", import.meta.url).pathname;
const run = (...args) => {
	const result = spawnSync(process.execPath, [script, ...args], { env: { ...process.env, PI_CODING_AGENT_DIR: agent }, encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
	return result.stdout;
};
const json = (name) => JSON.parse(readFileSync(join(agent, name), "utf8"));
const mcp = (servers) => writeFileSync(join(agent, "mcp.json"), JSON.stringify({ mcpServers: servers }));
try {
	mcp({
		notion: { url: "https://mcp.notion.com/mcp" },
		linkedin: { command: "uvx", args: ["linkedin-scraper-mcp"] },
		"ui-harness": { command: "/x/ui-harness", args: ["mcp"] },
		helper: { command: "/x/tool", env: { BH_COMPUTER_USE_COMMAND: "/x/app" } },
		prod: { command: "/x/prod-mcp", args: ["--profile", "${AWS_PROFILE}"] },
	});

	// Sync does nothing while the feature is off.
	assert.equal(run("sync"), "");
	assert.ok(!existsSync(join(agent, "mcp-broker", "servers.json")));

	// On: moves what the broker can run, says why it leaves the rest, and turns the feature on.
	const said = run("on");
	assert.match(said, /ui-harness: left in mcp\.json, because it needs macOS permissions/);
	assert.match(said, /helper: left in mcp\.json, because it needs macOS permissions/);
	assert.match(said, /prod: left in mcp\.json, because it reads shell variables/);
	assert.deepEqual(Object.keys(json("mcp.json").mcpServers).sort(), ["helper", "notion", "prod", "ui-harness"]);
	assert.deepEqual(json("mcp-broker/servers.json").mcpServers, { linkedin: { command: "uvx", args: ["linkedin-scraper-mcp"], broker: { mode: "shared" } } });
	assert.deepEqual(json("vibes.json"), { features: { "mcp-broker": true } });
	assert.ok(readdirSync(agent).some((f) => f.startsWith("mcp.json.bak-")), "mcp.json is backed up");

	// Sync, as the nightly update runs it: moves a local server added since, quietly leaves the others.
	mcp({ ...json("mcp.json").mcpServers, colab: { command: "/x/colab-mcp" } });
	const synced = run("sync");
	assert.equal(synced.includes("left in mcp.json"), false);
	assert.match(synced, /colab: now run by the broker \(per-session\)/);
	assert.equal(run("sync"), "", "nothing more to move");

	// Named, a kept-out server moves anyway, with the reason.
	assert.match(run("on", "ui-harness"), /ui-harness: moving as asked, though it needs macOS permissions/);
	assert.ok("ui-harness" in json("mcp-broker/servers.json").mcpServers);

	// Off moves them back as they were, without the broker settings.
	run("off");
	assert.deepEqual(json("mcp.json").mcpServers.linkedin, { command: "uvx", args: ["linkedin-scraper-mcp"] });
	assert.deepEqual(json("mcp-broker/servers.json").mcpServers, {});

	// An existing vibes.json keeps its other choices when on turns the feature on.
	writeFileSync(join(agent, "vibes.json"), JSON.stringify({ features: { goal: true } }));
	run("on");
	assert.deepEqual(json("vibes.json"), { features: { goal: true, "mcp-broker": true } });
	console.log("mcp-broker CLI tests passed");
} finally {
	rmSync(agent, { recursive: true, force: true });
}
