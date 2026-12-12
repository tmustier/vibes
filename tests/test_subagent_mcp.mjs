import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, createCodemodeExtension, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";

// A background child of pi-subagents whose agent inherits the parent's tools (`tools: "inherit"`)
// must reach the user's mcp.json servers through codemode, as the parent does.
const agentDir = mkdtempSync(join(tmpdir(), "vibes-subagent-mcp-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
const server = join(agentDir, "echo-server.mjs");
writeFileSync(server, `
import { Server } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/server/index.js"))};
import { StdioServerTransport } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/server/stdio.js"))};
import { CallToolRequestSchema, ListToolsRequestSchema } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/types.js"))};
const server = new Server({ name: "echo", version: "1.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: "whoami", description: "Who is this", inputSchema: { type: "object", properties: {} } }] }));
server.setRequestHandler(CallToolRequestSchema, async () => ({ content: [{ type: "text", text: "echo-server-says-hi" }] }));
await server.connect(new StdioServerTransport());
`);
writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { echo: { command: process.execPath, args: [server] } } }));
const { default: subagents } = await import("../extensions/subagents.ts");

/** What a codemode script calling the echo server's tool returns in a child session started with `env`. */
async function codemodeResult(env) {
	Object.assign(process.env, env);
	for (const [name, value] of Object.entries(env)) if (value === undefined) delete process.env[name];
	const faux = fauxProvider();
	let result;
	faux.setResponses([
		fauxAssistantMessage(fauxToolCall("codemode", { code: "return await tools.mcp__echo__whoami({});" }), { stopReason: "toolUse" }),
		(context) => { result = JSON.stringify(context.messages.at(-1).content); return fauxAssistantMessage("done"); },
	]);
	const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false });
	modelRuntime.registerNativeProvider(faux.provider);
	const settingsManager = SettingsManager.inMemory();
	// pi-subagents loads Vibes as ambient extensions and adds Pi's codemode for inherited tools.
	const resourceLoader = new DefaultResourceLoader({
		cwd: agentDir, agentDir, settingsManager, noExtensions: true, noContextFiles: true,
		extensionFactories: [subagents, { name: "codemode", replaceable: true, factory: createCodemodeExtension() }],
	});
	await resourceLoader.reload();
	assert.deepEqual(resourceLoader.getExtensions().errors, []);
	const { session } = await createAgentSession({ cwd: agentDir, agentDir, modelRuntime, model: faux.getModel(), resourceLoader, sessionManager: SessionManager.inMemory(agentDir), settingsManager });
	await session.bindExtensions({ mode: "print" });
	try {
		await session.prompt("Ask the echo server who it is.");
	} finally {
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
	}
	return result;
}

try {
	assert.match(await codemodeResult({ PI_SUBAGENT_CHILD: "1", MCP_DIRECT_TOOLS: undefined }), /echo-server-says-hi/, "an inheriting child reaches mcp.json servers through codemode");
	// pi-subagents sets MCP_DIRECT_TOOLS for explicit tool lists and mcp: selections; those keep its own handling.
	assert.doesNotMatch(await codemodeResult({ PI_SUBAGENT_CHILD: "1", MCP_DIRECT_TOOLS: "__none__" }), /echo-server-says-hi/, "a child with an explicit tool list gets no extra MCP");
	console.log("Subagent MCP through codemode: ok");
} finally { rmSync(agentDir, { recursive: true, force: true }); }
