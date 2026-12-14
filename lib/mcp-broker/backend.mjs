// One local MCP server behind the broker: started on its first call, stopped when idle, its tool list kept on disk
// so sessions see every tool while it is stopped.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { McpClient, StdioTransport } from "@earendil-works/pi-mcp";

// A server that hangs while starting must not hold every later call. Generous, because some servers install or
// sign in on first start. agent-default (not a user rule): 2026-12-14
const CONNECT_TIMEOUT_MS = 120_000;
// Call gaps kept per server, for `vibes mcp-broker status`; bounds memory. agent-default (not a user rule): 2026-12-14
const MAX_GAPS = 500;

const expandHome = (value) => (typeof value === "string" && value.startsWith("~/") ? join(homedir(), value.slice(2)) : value);

/** A server's launch settings as they will run, for the cache key and to tell copies apart. */
export function launchOf(config, cwd) {
	return {
		command: expandHome(config.command),
		args: (config.args ?? []).map(expandHome),
		env: config.env ?? {},
		cwd: resolve(cwd, expandHome(config.cwd ?? ".")),
	};
}

// Environment values are hashed into the key, never written out.
export const keyOf = (launch) => createHash("sha256").update(JSON.stringify([launch.command, launch.args, launch.env, launch.cwd])).digest("hex");
// A tool list belongs to how a server is started, not where: per-session copies in different folders share one.
export const catalogKeyOf = (launch) => createHash("sha256").update(JSON.stringify([launch.command, launch.args, launch.env])).digest("hex");

export class Backend {
	/**
	 * @param {object} o
	 * @param {string} o.name server name from the user's config
	 * @param {object} o.launch launchOf() result
	 * @param {string} o.cacheDir where tool lists are kept
	 * @param {number} o.idleMs stop after this long without a call; 0 keeps it running
	 * @param {(line: string) => void} o.log
	 * @param {() => void} [o.onToolsChanged] the live tool list differs from the cached one
	 */
	constructor({ name, launch, cacheDir, idleMs, log, onToolsChanged = () => {} }) {
		Object.assign(this, { name, launch, idleMs, log, onToolsChanged });
		this.key = keyOf(launch);
		this.catalogKey = catalogKeyOf(launch);
		this.cacheFile = join(cacheDir, `${encodeURIComponent(name)}-${this.catalogKey.slice(0, 16)}.json`);
		this.client = undefined;
		this.starting = undefined;
		this.inFlight = 0;
		this.timer = undefined;
		this.lastUsed = 0;
		this.lastError = undefined;
		this.calls = 0;
		this.starts = 0;
		this.gaps = []; // seconds between consecutive calls, to choose idle times from evidence
	}

	get running() {
		return Boolean(this.client);
	}

	get pid() {
		return this.transport?.pid;
	}

	cached() {
		try {
			const value = JSON.parse(readFileSync(this.cacheFile, "utf8"));
			return value.key === this.catalogKey ? value : undefined;
		} catch {
			return undefined;
		}
	}

	writeCache(data) {
		mkdirSync(dirname(this.cacheFile), { recursive: true });
		const tmp = `${this.cacheFile}.${process.pid}.tmp`;
		writeFileSync(tmp, JSON.stringify({ ...data, key: this.catalogKey, at: new Date().toISOString() }));
		renameSync(tmp, this.cacheFile);
	}

	/** Tools and instructions from the cache, or from a short start when there is none. */
	async catalog() {
		const cached = this.cached();
		if (cached) return cached;
		await this.use(async () => {});
		return this.cached() ?? { tools: [], instructions: undefined };
	}

	/** One start, however many callers ask at once. A failed start is tried again on the next call. */
	start() {
		if (this.client) return Promise.resolve(this.client);
		if (this.starting) return this.starting;
		this.starting = (async () => {
			const transport = new StdioTransport({ ...this.launch, stderr: "pipe" });
			const client = new McpClient({ name: "vibes-mcp-broker", version: "1", connectTimeoutMs: CONNECT_TIMEOUT_MS, requestTimeoutMs: 0 });
			try {
				await client.connect(transport);
				const tools = client.serverCapabilities?.tools ? await client.listTools() : [];
				const data = { tools, instructions: client.instructions ?? null, serverInfo: client.serverInfo ?? null };
				const before = this.cached();
				if (!before || JSON.stringify([before.tools, before.instructions]) !== JSON.stringify([data.tools, data.instructions])) {
					this.writeCache(data);
					if (before) this.onToolsChanged();
				}
			} catch (error) {
				await client.close().catch(() => {});
				this.lastError = transport.stderr.trim().split("\n").slice(-3).join(" | ") || String(error?.message ?? error);
				this.log(`${this.name}: start failed: ${this.lastError}`);
				throw new Error(`Could not start ${this.name}: ${this.lastError}`);
			}
			client.onNotification("notifications/tools/list_changed", () => {
				client.listTools().then((tools) => {
					this.writeCache({ ...this.cached(), tools });
					this.onToolsChanged();
				}, () => {});
			});
			client.onClose(() => {
				if (this.client !== client) return;
				this.log(`${this.name}: exited`);
				this.client = undefined;
				this.transport = undefined;
				clearTimeout(this.timer);
			});
			Object.assign(this, { client, transport, lastError: undefined });
			this.starts++;
			this.log(`${this.name}: started, pid ${transport.pid}`);
			this.arm();
			return client;
		})().finally(() => {
			this.starting = undefined;
		});
		return this.starting;
	}

	/** Run fn against the started server; the idle timer never fires while a call runs. */
	async use(fn) {
		const now = Date.now();
		if (this.lastUsed) this.gaps.push(Math.round((now - this.lastUsed) / 1000));
		if (this.gaps.length > MAX_GAPS) this.gaps.shift();
		this.calls++;
		const client = await this.start();
		this.inFlight++;
		clearTimeout(this.timer);
		try {
			return await fn(client);
		} finally {
			this.inFlight--;
			this.lastUsed = Date.now();
			this.arm();
		}
	}

	arm() {
		clearTimeout(this.timer);
		if (!this.client || this.idleMs <= 0 || this.inFlight > 0) return;
		this.timer = setTimeout(() => {
			if (this.inFlight === 0) void this.stop(`idle ${Math.round(this.idleMs / 1000)}s`);
		}, this.idleMs);
		this.timer.unref?.();
	}

	async stop(why) {
		const client = this.client;
		clearTimeout(this.timer);
		this.client = undefined;
		this.transport = undefined;
		if (!client) return;
		this.log(`${this.name}: stopped (${why})`);
		await client.close().catch(() => {});
	}

	status() {
		return {
			name: this.name,
			running: this.running,
			pid: this.pid,
			inFlight: this.inFlight,
			calls: this.calls,
			starts: this.starts,
			lastUsed: this.lastUsed ? new Date(this.lastUsed).toISOString() : null,
			lastError: this.lastError ?? null,
			cachedTools: this.cached()?.tools?.length ?? null,
			gapsSeconds: this.gaps.slice(-50),
		};
	}
}
