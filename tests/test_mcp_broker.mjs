// The MCP broker, end to end with Pi's own MCP client over HTTP and a real stdio server behind it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpClient, StreamableHttpTransport } from "@earendil-works/pi-mcp";
import { ensureBroker } from "../lib/mcp-broker/client.mjs";
import { BROKER_VERSION } from "../lib/mcp-broker/version.mjs";

const agentDir = mkdtempSync(join(tmpdir(), "vibes-mcp-broker-"));
const dir = join(agentDir, "mcp-broker");
const starts = join(agentDir, "starts.log");
// A stdio MCP server that logs each start and returns its own pid, so the test sees which copy answered.
const fake = join(agentDir, "fake.mjs");
writeFileSync(fake, `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
appendFileSync(${JSON.stringify(starts)}, process.argv[2] + " " + process.pid + "\\n");
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
	const { id, method, params } = JSON.parse(line);
	if (id === undefined) return;
	if (method === "initialize") return send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" }, instructions: "Fake server " + process.argv[2] } });
	if (method === "tools/list") return send({ id, result: { tools: [{ name: "whoami", description: "pid of this copy", inputSchema: { type: "object", properties: {} } }] } });
	if (method === "tools/call" && params.name === "whoami") return setTimeout(() => send({ id, result: { content: [{ type: "text", text: String(process.pid) }] } }), 50);
	if (method === "ping") return send({ id, result: {} });
	send({ id, error: { code: -32601, message: method } });
});
`);
writeFileSync(join(agentDir, "servers.json"), "");
const { mkdirSync } = await import("node:fs");
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "servers.json"), JSON.stringify({ mcpServers: {
	solo: { command: process.execPath, args: [fake, "solo"] },
	team: { command: process.execPath, args: [fake, "team"], broker: { mode: "shared", idleSeconds: 1 } },
} }));
process.env.VIBES_MCP_BROKER_SWEEP_MS = "200";
process.env.VIBES_MCP_BROKER_LINGER_MS = "1000";

const startLines = () => (existsSync(starts) ? readFileSync(starts, "utf8").trim().split("\n").filter(Boolean) : []);
const alive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const until = async (test, what, ms = 5000) => {
	for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (await test()) return;
	assert.fail(`timed out waiting for ${what}`);
};

// A stand-in Pi process: the broker reaps a client's per-session servers when this pid exits.
const piProcess = () => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });

async function connect(broker, name, pid, clientId, headers = {}) {
	headers = { "X-Vibes-Cwd": agentDir, ...headers };
	const client = new McpClient({ name: "test", version: "1" });
	await client.connect(new StreamableHttpTransport({
		url: `http://127.0.0.1:${broker.port}/mcp/${name}`,
		headers: { Authorization: `Bearer ${broker.token}`, "X-Vibes-Pid": String(pid), "X-Vibes-Client": clientId, ...headers },
	}));
	return client;
}
const whoami = async (client) => Number((await client.callTool("whoami")).content[0].text);

const piA = piProcess();
const piB = piProcess();
let broker;
try {
	broker = await ensureBroker(agentDir);
	assert.equal((await ensureBroker(agentDir)).port, broker.port, "a second Pi process finds the running broker");

	// First connection with no cache: the server starts once to read its tools, then stops.
	const a = await connect(broker, "solo", piA.pid, "client-a");
	assert.deepEqual((await a.listTools()).map((t) => t.name), ["whoami"]);
	await until(() => startLines().length === 1, "the catalog start");
	// Cached now: listing again from another client starts nothing.
	// Another Pi process in another folder: the tool list is the same, so it comes from the cache too.
	const b = await connect(broker, "solo", piB.pid, "client-b", { "X-Vibes-Cwd": tmpdir() });
	assert.deepEqual((await b.listTools()).map((t) => t.name), ["whoami"]);
	assert.match(b.instructions ?? "", /Fake server solo/, "server instructions are passed through from the cache");
	await new Promise((r) => setTimeout(r, 300));
	assert.equal(startLines().length, 1, "listing tools from the cache starts no server");

	// Per-session: each Pi process gets its own copy, started on its first call and reused after.
	const pidA = await whoami(a);
	const pidB = await whoami(b);
	assert.notEqual(pidA, pidB, "two Pi processes get separate per-session copies");
	assert.equal(await whoami(a), pidA, "a Pi process keeps its copy between calls");
	assert.equal(startLines().length, 3);

	// Shared: both Pi processes reach one copy.
	const ta = await connect(broker, "team", piA.pid, "client-a");
	const tb = await connect(broker, "team", piB.pid, "client-b");
	const shared = await whoami(ta);
	assert.equal(await whoami(tb), shared, "a shared server is one copy for every Pi process");
	const [x, y] = await Promise.all([whoami(ta), whoami(tb)]);
	assert.equal(x, shared);
	assert.equal(y, shared, "concurrent calls from two Pi processes reach the same copy");

	// A Pi process that exits takes its per-session copy with it; the other's and the shared one stay.
	piA.kill();
	await until(() => !alive(pidA), "client A's per-session server to stop");
	assert.ok(alive(pidB), "client B's per-session server keeps running");
	assert.ok(alive(shared), "the shared server keeps running");
	assert.equal(await whoami(b), pidB);

	// Only callers with the token, addressing 127.0.0.1 by name, get in.
	const noToken = await fetch(`http://127.0.0.1:${broker.port}/health`);
	assert.equal(noToken.status, 401);
	const status = await fetch(`http://127.0.0.1:${broker.port}/status`, { headers: { authorization: `Bearer ${broker.token}` } }).then((r) => r.json());
	assert.equal(status.version, BROKER_VERSION);
	assert.equal(status.backends.filter((s) => s.running).length, 2, "client B's copy and the shared copy run");
	// A shared server stops after its idle time, and starts again on the next call.
	await until(() => !alive(shared), "the idle shared server to stop");
	const again = await whoami(tb);
	assert.notEqual(again, shared, "an idle-stopped shared server starts again on its next call");

	await a.close().catch(() => {});
	await b.close();
	await ta.close().catch(() => {});
	await tb.close();
	// When the last Pi process has gone, the broker stops its servers and leaves.
	piB.kill();
	const state = JSON.parse(readFileSync(join(dir, `broker-${BROKER_VERSION}.json`), "utf8"));
	await until(() => !alive(state.pid), "the broker to exit", 10_000);
	assert.ok(!alive(pidB) && !alive(again), "no server outlives the broker");
	console.log("MCP broker: ok");
} finally {
	piA.kill();
	piB.kill();
	try {
		const state = JSON.parse(readFileSync(join(dir, `broker-${BROKER_VERSION}.json`), "utf8"));
		process.kill(state.pid);
	} catch {}
	rmSync(agentDir, { recursive: true, force: true });
}
