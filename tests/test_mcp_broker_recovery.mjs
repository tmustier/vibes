// The MCP broker recovers on its own: a server that failed to start is tried again on the next call, and a Pi
// process whose broker has gone starts a new one through its relay.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpClient, McpSessionExpiredError, StreamableHttpTransport } from "@earendil-works/pi-mcp";
import { startRelay } from "../lib/mcp-broker/client.mjs";
import { BROKER_VERSION } from "../lib/mcp-broker/version.mjs";

const agentDir = mkdtempSync(join(tmpdir(), "vibes-mcp-broker-recovery-"));
const dir = join(agentDir, "mcp-broker");
mkdirSync(dir, { recursive: true });
const flag = join(agentDir, "flaky-fails");
// Answers whoami with its pid. Exits at once while the flag file exists, like a server whose network is down.
const fake = join(agentDir, "fake.mjs");
writeFileSync(fake, `
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
if (existsSync(${JSON.stringify(flag)})) { console.error("network down"); process.exit(1); }
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
	const { id, method, params } = JSON.parse(line);
	if (id === undefined) return;
	if (method === "initialize") return send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } });
	if (method === "tools/list") return send({ id, result: { tools: [{ name: "whoami", inputSchema: { type: "object", properties: {} } }] } });
	if (method === "tools/call") return send({ id, result: { content: [{ type: "text", text: String(process.pid) }] } });
	send({ id, result: {} });
});
`);
writeFileSync(join(dir, "servers.json"), JSON.stringify({ mcpServers: { solo: { command: process.execPath, args: [fake] } } }));
process.env.VIBES_MCP_BROKER_SWEEP_MS = "200";
process.env.VIBES_MCP_BROKER_LINGER_MS = "1000";

const brokerPid = () => JSON.parse(readFileSync(join(dir, `broker-${BROKER_VERSION}.json`), "utf8")).pid;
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

const relay = await startRelay(agentDir);
// Pi's MCP runtime does this on a 404 for a known session: drop the session, open a new one, repeat the call.
let client;
const connect = async () => {
	client = new McpClient({ name: "test", version: "1" });
	await client.connect(new StreamableHttpTransport({
		url: `${relay.url}/mcp/solo`,
		headers: { Authorization: `Bearer ${relay.token}`, "X-Vibes-Pid": String(process.pid), "X-Vibes-Client": "client-a", "X-Vibes-Cwd": agentDir },
	}));
};
const call = async () => {
	try {
		return (await client.callTool("whoami")).content[0].text;
	} catch (error) {
		if (!(error instanceof McpSessionExpiredError)) throw error;
		await client.close();
		await connect();
		return (await client.callTool("whoami")).content[0].text;
	}
};

try {
	await connect();
	// A failed start is reported with the server's own error, and the very next call tries again.
	writeFileSync(flag, "");
	const failed = await client.callTool("whoami");
	assert.equal(failed.isError, true);
	assert.match(failed.content[0].text, /network down/);
	rmSync(flag);
	const first = Number(await call());
	assert.ok(alive(first), "the next call after a failed start starts the server");

	// The broker dies: the next call starts a new broker and a new copy of the server, and succeeds.
	const oldBroker = brokerPid();
	process.kill(oldBroker, "SIGKILL");
	await until(() => !alive(oldBroker), "the broker to die");
	const second = Number(await call());
	assert.notEqual(brokerPid(), oldBroker, "a new broker was started");
	assert.ok(alive(second) && second !== first, "the call reached a new copy of the server");
	console.log("MCP broker recovery: ok");
} finally {
	await client?.close().catch(() => {});
	// The broker writes its final state during shutdown. Don't remove its directory underneath it.
	let pid;
	try { pid = brokerPid(); } catch {}
	if (pid && alive(pid)) {
		process.kill(pid);
		await until(() => !alive(pid), "the replacement broker to exit");
	}
	if (existsSync(agentDir)) rmSync(agentDir, { recursive: true, force: true });
}
