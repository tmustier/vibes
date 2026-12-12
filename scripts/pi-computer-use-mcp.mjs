#!/usr/bin/env node
// Experimental hack (feature `pi-computer-use-mcp`, off by default): pi-computer-use's desktop tools
// for agents other than Pi, as an MCP server on stdio.
//
//   pi-computer-use-mcp.mjs --pi <pi-coding-agent package folder>
//
// It starts a Pi session with no model and only pi-computer-use loaded, and runs each MCP tool call
// through that extension's own tool code. It leans on Pi's SDK and the extension's tool contract, so
// a Pi or pi-computer-use update can break it. scripts/agent-skills.mjs registers it with Claude Code.
//
// Pi has to build the helper app first (lib/pi-computer-use.ts): with no helper, the extension would
// install upstream's prebuilt one, so this exits instead. Permissions are granted through Pi too;
// there is no prompt here.
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { helperBuilt, packageRoot } from "../lib/pi-computer-use.ts";

const VIBES = join(dirname(fileURLToPath(import.meta.url)), "..");
const MCP = join(VIBES, "node_modules/@modelcontextprotocol/sdk/dist/esm");
const BROWSER_TOOLS = new Set(["launch_browser", "navigate_browser", "evaluate_browser"]);

// MCP talks over stdout, so everything else goes to stderr.
console.log = console.info = console.warn = (...args) => console.error(...args);

const piRoot = process.argv[process.argv.indexOf("--pi") + 1];
if (!process.argv.includes("--pi") || !piRoot) {
	console.error("usage: pi-computer-use-mcp.mjs --pi <pi-coding-agent package folder>");
	process.exit(2);
}
if (process.platform !== "darwin" || !(await helperBuilt())) {
	console.error("pi-computer-use's helper app isn't built yet. Start Pi with the pi-computer-use feature on, let it build the helper, and grant its permissions.");
	process.exit(1);
}

const { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager, getAgentDir } = await import(pathToFileURL(join(piRoot, "dist/index.js")).href);
const { Server } = await import(pathToFileURL(join(MCP, "server/index.js")).href);
const { StdioServerTransport } = await import(pathToFileURL(join(MCP, "server/stdio.js")).href);
const { ListToolsRequestSchema, CallToolRequestSchema } = await import(pathToFileURL(join(MCP, "types.js")).href);

const cwd = process.cwd();
const agentDir = getAgentDir();
const extension = join(packageRoot, "extensions/computer-use.ts");
const resourceLoader = new DefaultResourceLoader({
	cwd, agentDir,
	noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
	additionalExtensionPaths: [extension],
});
await resourceLoader.reload();
const { session } = await createAgentSession({
	cwd, agentDir, resourceLoader,
	sessionManager: SessionManager.inMemory(cwd),
	settingsManager: SettingsManager.inMemory({}),
});
await session.bindExtensions({});

const tools = session.getAllTools().filter((tool) => tool.sourceInfo?.path === extension && !BROWSER_TOOLS.has(tool.name));
if (!tools.length) {
	console.error(`pi-computer-use registered no tools from ${extension}`);
	process.exit(1);
}

const server = new Server({ name: "pi-computer-use", version: "0.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
	tools: tools.map((tool) => ({
		name: tool.name,
		description: [tool.description, ...(tool.promptGuidelines ?? [])].join("\n"),
		inputSchema: tool.parameters,
	})),
}));
server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
	const name = request.params.name;
	const definition = tools.some((tool) => tool.name === name) && session.getToolDefinition(name);
	if (!definition) return { isError: true, content: [{ type: "text", text: `Unknown tool ${name}` }] };
	const id = randomUUID();
	try {
		const result = await definition.execute(id, request.params.arguments ?? {}, extra.signal, () => {}, session.extensionRunner.createToolContext(id, extra.signal));
		return {
			content: result.content.map((part) => (part.type === "image"
				? { type: "image", data: part.data, mimeType: part.mimeType }
				: { type: "text", text: part.text })),
		};
	} catch (error) {
		return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] };
	}
});

let closing = false;
const shutdown = async () => {
	if (closing) return;
	closing = true;
	// Lets the extension release its helper session.
	try { await session.extensionRunner.emit({ type: "session_shutdown" }); } catch {}
	session.dispose();
	process.exit(0);
};
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, shutdown);
process.stdin.on("close", shutdown);
await server.connect(new StdioServerTransport());
