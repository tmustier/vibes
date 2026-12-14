// Find the running MCP broker of this version, or start one, and say how a Pi process reaches it.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { request as httpRequest, createServer } from "node:http";
import { existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BROKER_VERSION } from "./version.mjs";

const SERVER = fileURLToPath(new URL("./server.mjs", import.meta.url));

export const brokerDir = (agentDir) => join(agentDir, "mcp-broker");
export const serversFile = (agentDir) => join(brokerDir(agentDir), "servers.json");

export function brokeredServers(agentDir) {
	try {
		return JSON.parse(readFileSync(serversFile(agentDir), "utf8")).mcpServers ?? {};
	} catch {
		return {};
	}
}

function readState(dir) {
	try {
		return JSON.parse(readFileSync(join(dir, `broker-${BROKER_VERSION}.json`), "utf8"));
	} catch {
		return undefined;
	}
}

async function healthy(state) {
	if (!state) return false;
	try {
		const response = await fetch(`http://127.0.0.1:${state.port}/health`, {
			headers: { authorization: `Bearer ${state.token}` },
			// The broker is on this machine; a second without an answer means it is gone or hung.
			// agent-default (not a user rule): 2026-12-14
			signal: AbortSignal.timeout(1_000),
		});
		return response.ok && (await response.json()).version === BROKER_VERSION;
	} catch {
		return false;
	}
}

/** The running broker of this version, started if needed: { port, token }. */
export async function ensureBroker(agentDir) {
	const dir = brokerDir(agentDir);
	let state = readState(dir);
	if (await healthy(state)) return state;
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	// Detached, in its own process group: closing or killing one Pi must not take the broker from every other.
	const out = openSync(join(dir, "broker.stderr.log"), "a");
	spawn(process.execPath, [SERVER, dir], { detached: true, stdio: ["ignore", out, out], cwd: dir, env: process.env }).unref();
	// Up to 5 s for a new broker to listen. agent-default (not a user rule): 2026-12-14
	for (let i = 0; i < 100; i++) {
		await new Promise((resolve) => setTimeout(resolve, 50));
		state = readState(dir);
		if (await healthy(state)) return state;
	}
	throw new Error(`The MCP broker did not start; see ${join(dir, "broker.log")} and broker.stderr.log`);
}

export const brokerAvailable = (agentDir) => existsSync(serversFile(agentDir));

// Refused means no broker is listening, so the request never ran. Any other failure (such as the broker dying
// mid-call) is reported, not repeated: the tool may have run.
const unreachable = (error) => error?.code === "ECONNREFUSED";

/**
 * A relay inside the Pi process, on its own 127.0.0.1 port, that forwards each request to the broker. When the
 * broker is gone (it crashed, or exited just as this process connected), the relay starts a new one and sends the
 * request again: the request never reached a broker, so nothing ran twice. The new broker does not know the old MCP
 * sessions and answers 404, and Pi opens a new session and repeats the call. Resolves to { url, token }.
 */
export async function startRelay(agentDir) {
	let broker = await ensureBroker(agentDir);
	let restarting;
	const restart = () => (restarting ??= ensureBroker(agentDir).then((state) => (broker = state)).finally(() => (restarting = undefined)));
	const token = randomBytes(24).toString("hex");
	const forward = (req, body, target) =>
		new Promise((resolve, reject) => {
			const headers = { ...req.headers, host: `127.0.0.1:${target.port}`, authorization: `Bearer ${target.token}` };
			const upstream = httpRequest({ host: "127.0.0.1", port: target.port, method: req.method, path: req.url, headers }, resolve);
			upstream.on("error", reject);
			upstream.end(body);
		});
	const server = createServer(async (req, res) => {
		if (req.headers.host !== `127.0.0.1:${server.address().port}` || req.headers.authorization !== `Bearer ${token}`) {
			res.writeHead(403).end();
			return;
		}
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const body = Buffer.concat(chunks);
		let upstream;
		try {
			upstream = await forward(req, body, broker);
		} catch (error) {
			if (!unreachable(error)) return void res.writeHead(502).end(String(error?.message ?? error));
			try {
				upstream = await forward(req, body, await restart());
			} catch (again) {
				return void res.writeHead(502).end(`MCP broker unavailable: ${again?.message ?? again}`);
			}
		}
		res.writeHead(upstream.statusCode ?? 502, upstream.headers);
		upstream.pipe(res);
		res.on("close", () => upstream.destroy());
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	server.unref();
	return { url: `http://127.0.0.1:${server.address().port}`, token };
}
