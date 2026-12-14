#!/usr/bin/env node
// vibes mcp-broker on|off|status|list
//
//   on      move local (stdio) servers from ~/.pi/agent/mcp.json to the broker's list, with a backup of mcp.json.
//           Pass server names to move only those. Remote (url) servers stay in mcp.json: they start no process.
//   off     move them back, exactly as they were.
//   status  what the running broker serves: Pi processes, servers running, their calls and memory.
//   list    the brokered servers and their cached tools, without starting anything (`pi mcp list` cannot see them,
//           because it does not load extensions).
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brokerDir, serversFile } from "../lib/mcp-broker/client.mjs";
import { catalogKeyOf, launchOf } from "../lib/mcp-broker/backend.mjs";
import { BROKER_VERSION } from "../lib/mcp-broker/version.mjs";

const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(process.env.HOME, ".pi", "agent");
const mcpFile = join(agentDir, "mcp.json");
const [command = "status", ...names] = process.argv.slice(2);

// agent-default (not a user rule): 2026-12-14. Servers that already hold one shared resource themselves (LinkedIn
// keeps one browser for every client, with its own lock) are shared; everything else gets a copy per Pi process.
const SHARED_BY_DEFAULT = new Set(["linkedin"]);

const read = (file, fallback) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback);
const write = (file, value) => {
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};
const backup = (file) => {
	if (!existsSync(file)) return;
	const copy = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`;
	copyFileSync(file, copy);
	console.log(`Backed up ${file} to ${copy}`);
};

if (command === "on") {
	const mcp = read(mcpFile, { mcpServers: {} });
	const brokered = read(serversFile(agentDir), { mcpServers: {} });
	const local = Object.entries(mcp.mcpServers ?? {}).filter(([name, config]) => config.command && (!names.length || names.includes(name)));
	if (!local.length) {
		console.log("No local servers to move.");
		process.exit(0);
	}
	backup(mcpFile);
	for (const [name, config] of local) {
		brokered.mcpServers[name] = { ...config, ...(SHARED_BY_DEFAULT.has(name) && !config.broker ? { broker: { mode: "shared" } } : {}) };
		delete mcp.mcpServers[name];
		console.log(`${name}: now run by the broker (${brokered.mcpServers[name].broker?.mode ?? "per-session"})`);
	}
	write(serversFile(agentDir), brokered);
	write(mcpFile, mcp);
	console.log("Restart Pi, or /reload, to use the broker.");
} else if (command === "off") {
	const mcp = read(mcpFile, { mcpServers: {} });
	const brokered = read(serversFile(agentDir), { mcpServers: {} });
	const moving = Object.keys(brokered.mcpServers).filter((name) => !names.length || names.includes(name));
	backup(mcpFile);
	for (const name of moving) {
		const { broker, ...config } = brokered.mcpServers[name];
		mcp.mcpServers[name] = config;
		delete brokered.mcpServers[name];
		console.log(`${name}: back in mcp.json`);
	}
	write(mcpFile, mcp);
	write(serversFile(agentDir), brokered);
	console.log("Restart Pi, or /reload, to use the change.");
} else if (command === "list") {
	const brokered = read(serversFile(agentDir), { mcpServers: {} }).mcpServers;
	if (!Object.keys(brokered).length) console.log("No servers are run by the broker.");
	for (const [name, config] of Object.entries(brokered)) {
		const mode = config.broker?.mode ?? "per-session";
		const cacheFile = join(brokerDir(agentDir), "cache", `${encodeURIComponent(name)}-${catalogKeyOf(launchOf(config, process.cwd())).slice(0, 16)}.json`);
		const cache = read(cacheFile, undefined);
		const tools = cache?.tools?.map((t) => t.name) ?? [];
		console.log(`${name}: ${mode}${config.enabled === false ? ", disabled" : ""}; ${cache ? `${tools.length} tools cached ${cache.at}` : "no cached tools yet (they load on first use)"}`);
		if (tools.length) console.log(`  tools: ${tools.join(", ")}`);
	}
} else if (command === "status") {
	const state = read(join(brokerDir(agentDir), `broker-${BROKER_VERSION}.json`), undefined);
	if (!state) {
		console.log("The MCP broker is not running.");
		process.exit(0);
	}
	let status;
	try {
		const response = await fetch(`http://127.0.0.1:${state.port}/status`, { headers: { authorization: `Bearer ${state.token}` }, signal: AbortSignal.timeout(2_000) });
		status = await response.json();
	} catch {
		console.log(`The MCP broker (pid ${state.pid}) does not answer.`);
		process.exit(1);
	}
	const rss = (pid) => {
		try {
			const table = execFileSync("ps", ["-A", "-o", "pid=,ppid=,rss="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
			const tree = [pid];
			for (let i = 0; i < tree.length; i++) for (const [p, pp] of table) if (pp === tree[i]) tree.push(p);
			return Math.round(table.filter(([p]) => tree.includes(p)).reduce((s, [, , r]) => s + r, 0) / 1024);
		} catch {
			return undefined;
		}
	};
	console.log(`MCP broker v${status.version}, pid ${status.pid} (${rss(status.pid)} MB with its servers), ${status.clients.length} Pi process(es)`);
	for (const b of status.backends) {
		const where = b.mode === "shared" ? "shared" : `for Pi client ${b.client.slice(0, 8)}`;
		const state = b.running ? `running, pid ${b.pid}, ${rss(b.pid)} MB, ${b.inFlight} in flight` : "stopped";
		console.log(`  ${b.name} (${where}): ${state}; ${b.calls} calls, ${b.starts} starts${b.lastError ? `; last error: ${b.lastError}` : ""}`);
	}
} else {
	console.error("usage: vibes mcp-broker on [server...] | off [server...] | status | list");
	process.exit(2);
}
