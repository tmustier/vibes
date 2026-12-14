#!/usr/bin/env node
// The MCP broker: one process per user and broker version that runs the user's local MCP servers for every Pi
// session. Sessions reach it over HTTP on 127.0.0.1, one endpoint per server (/mcp/<name>), so each server keeps
// its own name and tools. A server starts on its first call and stops when idle; tool lists come from disk.
//
//   server.mjs <state-dir>
//
// <state-dir>/servers.json  { "mcpServers": { "<name>": { command, args?, env?, cwd?, broker?: { mode, idleSeconds } } } }
// <state-dir>/broker-<version>.json  written here: { pid, port, token, version } (mode 0600)
//
// Modes: "per-session" (default) gives each Pi process its own copy, started on its first call there.
// "shared" gives every Pi process with the same launch settings one copy.
import { randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, isInitializeRequest, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Backend, launchOf } from "./backend.mjs";
import { BROKER_VERSION } from "./version.mjs";

// agent-default (not a user rule): 2026-12-14. Shared servers stop after 10 idle minutes, the common default
// (fx, pi-mcp-adapter, mcp-ondemand); per-session servers live as long as their Pi process, because they may hold
// state (a REPL's variables, a notebook connection). Both are per-server settings; the call gaps the broker records
// are there to replace these guesses with evidence.
const DEFAULT_IDLE_SECONDS = { shared: 600, "per-session": 0 };
// How long the broker stays after its last Pi process has gone and its last server has stopped, so a quick
// succession of short Pi runs reuses one broker. agent-default (not a user rule): 2026-12-14
const LINGER_MS = Number(process.env.VIBES_MCP_BROKER_LINGER_MS ?? 60_000);
// How often the broker looks for Pi processes that have exited, to stop their per-session servers.
// agent-default (not a user rule): 2026-12-14
const SWEEP_MS = Number(process.env.VIBES_MCP_BROKER_SWEEP_MS ?? 15_000);

const stateDir = process.argv[2] ?? join(homedir(), ".pi", "agent", "mcp-broker");
mkdirSync(stateDir, { recursive: true, mode: 0o700 });
const logFile = join(stateDir, "broker.log");
const log = (line) => {
	try {
		appendFileSync(logFile, `${new Date().toISOString()} [${process.pid}] ${line}\n`);
	} catch {}
};

function readServers() {
	try {
		return JSON.parse(readFileSync(join(stateDir, "servers.json"), "utf8")).mcpServers ?? {};
	} catch {
		return {};
	}
}

// ${NAME} and ${NAME:-fallback} from the broker's environment, which it inherited from the Pi that started it.
const expandEnv = (value) =>
	typeof value !== "string"
		? value
		: value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, name, fallback) => process.env[name] ?? fallback ?? "");

const backends = new Map(); // scope key -> Backend
const clients = new Map(); // client id -> { pid, cwd, connections: Set<sessionId>, lastSeen }
const connections = new Map(); // MCP session id -> { transport, server, name, client }

function modeOf(config) {
	return config.broker?.mode === "shared" ? "shared" : "per-session";
}

/** The backend serving `name` for `client`, created on first need. */
function backendFor(name, client) {
	const config = readServers()[name];
	if (!config) throw new Error(`No brokered MCP server named ${name}`);
	const mode = modeOf(config);
	const launch = launchOf({ ...config, env: Object.fromEntries(Object.entries(config.env ?? {}).map(([k, v]) => [k, expandEnv(v)])) }, mode === "shared" ? homedir() : client.cwd);
	const probe = new Backend({ name, launch, cacheDir: join(stateDir, "cache"), idleMs: 0, log });
	const scope = mode === "shared" ? `shared:${probe.key}` : `client:${client.id}:${probe.key}`;
	let backend = backends.get(scope);
	if (!backend) {
		const idleSeconds = config.broker?.idleSeconds ?? DEFAULT_IDLE_SECONDS[mode];
		backend = new Backend({
			name,
			launch,
			cacheDir: join(stateDir, "cache"),
			idleMs: idleSeconds * 1000,
			log,
			onToolsChanged: () => {
				for (const c of connections.values()) if (c.name === name) c.server.sendToolListChanged().catch(() => {});
			},
		});
		backend.mode = mode;
		backend.scope = scope;
		backend.clientId = mode === "shared" ? undefined : client.id;
		backends.set(scope, backend);
	}
	return backend;
}

function mcpServerFor(name, client) {
	const instructions = instructionsFor(name, client);
	const server = new Server(
		{ name: `vibes-broker/${name}`, version: BROKER_VERSION },
		{ capabilities: { tools: { listChanged: true } }, ...(instructions ? { instructions } : {}) },
	);
	server.setRequestHandler(ListToolsRequestSchema, async () => {
		const backend = backendFor(name, client);
		const catalog = backend.cached() ?? (await catalogOnce(backend));
		return { tools: catalog.tools ?? [] };
	});
	server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
		const backend = backendFor(name, client);
		const token = request.params._meta?.progressToken;
		try {
			return await backend.use((upstream) =>
				upstream.callTool(request.params.name, request.params.arguments ?? {}, {
					signal: extra.signal,
					timeoutMs: 0,
					onProgress:
						token === undefined
							? undefined
							: (progress) => extra.sendNotification({ method: "notifications/progress", params: { ...progress, progressToken: token } }).catch(() => {}),
				}),
			);
		} catch (error) {
			if (extra.signal.aborted) throw error;
			const crashed = !backend.running;
			return {
				isError: true,
				content: [{ type: "text", text: `${name}: ${error?.message ?? error}${crashed ? " (the server stopped during the call; the tool may have run)" : ""}` }],
			};
		}
	});
	return server;
}

// Tool lists for a server nobody has started yet: start it once, read its tools, stop it unless it is in use.
const catalogs = new Map();
function catalogOnce(backend) {
	if (!catalogs.has(backend.catalogKey)) {
		catalogs.set(
			backend.catalogKey,
			(async () => {
				const wasRunning = backend.running;
				try {
					await backend.start();
					return backend.cached() ?? { tools: [] };
				} finally {
					if (!wasRunning && backend.inFlight === 0 && backend.calls === 0) await backend.stop("tool list read");
					catalogs.delete(backend.catalogKey);
				}
			})(),
		);
	}
	return catalogs.get(backend.catalogKey);
}

function instructionsFor(name, client) {
	try {
		return backendFor(name, client).cached()?.instructions ?? undefined;
	} catch {
		return undefined;
	}
}

const token = randomBytes(24).toString("hex");
const alive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === "EPERM";
	}
};

async function handle(req, res) {
	const port = server.address().port;
	// Only this machine's clients, by name too: a web page cannot rebind a hostname onto this port.
	if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host ?? "")) return reply(res, 403, "bad host");
	if (req.headers.authorization !== `Bearer ${token}`) return reply(res, 401, "bad token");
	const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
	if (url.pathname === "/health") return reply(res, 200, JSON.stringify({ ok: true, version: BROKER_VERSION, pid: process.pid }));
	if (url.pathname === "/status") return reply(res, 200, JSON.stringify(status(), null, 2));
	const match = /^\/mcp\/([A-Za-z0-9_-]+)$/.exec(url.pathname);
	if (!match) return reply(res, 404, "not found");
	const name = match[1];
	if (!readServers()[name]) return reply(res, 404, `no brokered server ${name}`);
	const sessionId = req.headers["mcp-session-id"];
	if (typeof sessionId === "string") {
		const connection = connections.get(sessionId);
		if (!connection) return reply(res, 404, "unknown session");
		connection.client.lastSeen = Date.now();
		return connection.transport.handleRequest(req, res);
	}
	// A new connection: the Pi process says who it is.
	const pid = Number(req.headers["x-vibes-pid"]);
	const clientId = String(req.headers["x-vibes-client"] ?? "");
	if (!Number.isInteger(pid) || !clientId) return reply(res, 400, "missing client identity");
	const body = await readJson(req);
	if (!isInitializeRequest(body)) return reply(res, 400, "expected initialize");
	let client = clients.get(clientId);
	if (!client) {
		client = { id: clientId, pid, cwd: String(req.headers["x-vibes-cwd"] ?? homedir()), connections: new Set(), lastSeen: Date.now() };
		clients.set(clientId, client);
		log(`client ${clientId} (pid ${pid}) connected`);
	}
	const mcp = mcpServerFor(name, client);
	const transport = new StreamableHTTPServerTransport({
		sessionIdGenerator: () => randomUUID(),
		onsessioninitialized: (id) => {
			connections.set(id, { transport, server: mcp, name, client });
			client.connections.add(id);
		},
	});
	transport.onclose = () => {
		const id = transport.sessionId;
		if (!id) return;
		connections.delete(id);
		client.connections.delete(id);
	};
	await mcp.connect(transport);
	await transport.handleRequest(req, res, body);
}

function readJson(req) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let size = 0;
		req.on("data", (chunk) => {
			size += chunk.length;
			if (size > 4 * 1024 * 1024) req.destroy(new Error("request too large"));
			else chunks.push(chunk);
		});
		req.on("end", () => {
			try {
				resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
			} catch (error) {
				reject(error);
			}
		});
		req.on("error", reject);
	});
}

function reply(res, code, text) {
	res.writeHead(code, { "content-type": code === 200 ? "application/json" : "text/plain" }).end(text);
}

function status() {
	return {
		version: BROKER_VERSION,
		pid: process.pid,
		clients: [...clients.values()].map((c) => ({ id: c.id, pid: c.pid, connections: c.connections.size })),
		backends: [...backends.values()].map((b) => ({ ...b.status(), mode: b.mode, client: b.clientId ?? null })),
	};
}

// A Pi process that exited takes its per-session servers with it. The broker leaves once nothing needs it.
let quietSince = Date.now();
const sweep = setInterval(async () => {
	for (const client of clients.values()) {
		if (alive(client.pid)) continue;
		log(`client ${client.id} (pid ${client.pid}) gone`);
		for (const id of client.connections) await connections.get(id)?.transport.close().catch(() => {});
		for (const [scope, backend] of backends) {
			if (backend.clientId !== client.id) continue;
			await backend.stop("its Pi process exited");
			backends.delete(scope);
		}
		clients.delete(client.id);
	}
	const busy = clients.size > 0 || [...backends.values()].some((b) => b.running);
	if (busy) quietSince = Date.now();
	else if (Date.now() - quietSince >= LINGER_MS) await exit("no Pi processes left");
}, SWEEP_MS);

const stateFile = join(stateDir, `broker-${BROKER_VERSION}.json`);
let exiting = false;
async function exit(why) {
	if (exiting) return;
	exiting = true;
	clearInterval(sweep);
	log(`exiting: ${why}`);
	try {
		if (JSON.parse(readFileSync(stateFile, "utf8")).pid === process.pid) rmSync(stateFile);
	} catch {}
	await Promise.all([...backends.values()].map((b) => b.stop(why)));
	server.close();
	process.exit(0);
}
process.on("SIGTERM", () => void exit("SIGTERM"));
process.on("SIGINT", () => void exit("SIGINT"));
// One bad request or server must not take every session down.
process.on("uncaughtException", (error) => log(`uncaught: ${error?.stack ?? error}`));
process.on("unhandledRejection", (error) => log(`unhandled rejection: ${error?.stack ?? error}`));

const server = createServer((req, res) => {
	handle(req, res).catch((error) => {
		log(`request failed: ${error?.stack ?? error}`);
		if (!res.headersSent) reply(res, 500, "broker error");
		else res.end();
	});
});
server.listen(0, "127.0.0.1", () => {
	const tmp = `${stateFile}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify({ pid: process.pid, port: server.address().port, token, version: BROKER_VERSION }), { mode: 0o600 });
	renameSync(tmp, stateFile);
	log(`ready on 127.0.0.1:${server.address().port}, version ${BROKER_VERSION}`);
});
