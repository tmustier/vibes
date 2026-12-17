import assert from "node:assert/strict";
import { execFile, type ExecFileOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { archivedError, ThreadState, type Checkpoint } from "./protocol.ts";

function amp(args: string[], options: ExecFileOptions): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = execFile("amp", args, { ...options, encoding: "utf8", maxBuffer: 1024 * 1024 }, (error, stdout) => error ? reject(error) : resolve(String(stdout)));
		// Amp also reads piped stdin in execute mode, even with a literal argument.
		child.stdin?.end();
	});
}
const ampOrigin = () => new URL(process.env.AMP_URL ?? "https://ampcode.com/").origin;

/** The active CLI account's credential for this server: matching server, user and login session. */
async function apiKey(origin: string): Promise<string> {
	if (process.env.AMP_API_KEY) return process.env.AMP_API_KEY;
	const root = join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "amp");
	const read = async (file: string) => JSON.parse(await readFile(join(root, file), "utf8"));
	const server = `${origin}/`;
	try {
		const accounts = await read("accounts.json");
		const account = accounts.accounts.find((a: { userID: string; serverURL: string }) => a.userID === accounts.active[server] && a.serverURL === server);
		const [file, key] = account.legacy
			? ["secrets.json", `apiKey@${account.legacyURL ?? server}`]
			: ["accounts/secrets.json", `apiKey@${server}#cli-account=${account.userID}&session=${account.sessionID}`];
		const secret = (await read(file))[key];
		if (typeof secret === "string" && secret) return secret;
	} catch {}
	throw new Error("Amp CLI credential unavailable; run amp login (or set AMP_API_KEY)");
}

/** POST JSON to Amp with the CLI credential, refreshing it once through the CLI on 401. */
async function post(origin: string, path: string, body: unknown, signal: AbortSignal): Promise<Response> {
	const request = async () => fetch(`${origin}${path}`, { method: "POST", signal, headers: { Authorization: `Bearer ${await apiKey(origin)}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
	const response = await request();
	if (response.status !== 401 || process.env.AMP_API_KEY) return response;
	// Let the CLI own OAuth refresh and its account store. Never copy refresh tokens.
	await amp(["usage"], { signal, timeout: 30000 }).catch(() => { throw new Error("Amp credential refresh failed; run amp login"); });
	return request();
}

/**
 * Amp's web app reaches thread actors through the Rivet gateway at `<origin>/actors`, namespace `default`, with
 * a public `pk_` token compiled into one of the page's script chunks (checked against Amp on 8 December 2026).
 * Read the chunks as text only, in page order, and stop at the first token. No downloaded JavaScript executes.
 */
async function discoverGatewayToken(origin: string, signal: AbortSignal): Promise<string> {
	const page = await fetch(origin, { signal });
	const chunks = page.ok ? [...new Set((await page.text()).match(/\/_app\/immutable\/[\w./-]+\.js/g))] : [];
	for (const chunk of chunks) {
		const response = await fetch(`${origin}${chunk}`, { signal });
		const token = response.ok ? /`(pk_[A-Za-z0-9]+)`/.exec(await response.text())?.[1] : undefined;
		if (token) return token;
	}
	throw new Error("Amp actor endpoint discovery changed; update amp-orbs");
}
// One discovery per origin per Pi process. The gateway's token refusal clears it, so a rotated token is found again.
const gatewayTokens = new Map<string, Promise<string>>();
function gatewayToken(origin: string, signal: AbortSignal) {
	let token = gatewayTokens.get(origin);
	if (!token) {
		token = discoverGatewayToken(origin, signal);
		gatewayTokens.set(origin, token);
		token.catch(() => gatewayTokens.delete(origin));
	}
	return token;
}

type Socket = Pick<WebSocket, "send" | "close" | "addEventListener">;
type OpenActor = (threadId: string, capability: "read" | "write", signal: AbortSignal) => Promise<{ socket: Socket; version: number }>;
export const openActor: OpenActor = async (threadId, capability, signal) => {
	const origin = ampOrigin();
	const response = await post(origin, "/api/thread-actors", { threadId, capability }, signal);
	if (!response.ok) {
		// Read only Amp's machine-readable code; other error bodies may carry private detail.
		const code = response.status === 409 ? await response.json().then((body) => body?.code, () => undefined) : undefined;
		throw new Error(code === "THREAD_ARCHIVED" ? archivedError : `Amp actor authorization failed (HTTP ${response.status})`);
	}
	const { wsToken, threadVersion } = await response.json();
	if (typeof wsToken !== "string" || typeof threadVersion !== "number") throw new Error("Amp actor authorization response changed; update amp-orbs");

	const discovered = gatewayToken(origin, signal);
	const token = await discovered;
	const url = new URL(`${origin}/actors/gateway/threadActor/websocket/`);
	url.search = new URLSearchParams({
		"rvt-namespace": "default", "rvt-method": "get", "rvt-key": threadId,
		"rvt-token": token, "rvt-skip-ready-wait": "true",
	}).toString();
	const params = encodeURIComponent(JSON.stringify({ wsToken, transport: "json-rpc" }));
	const socket = new WebSocket(url, ["rivet", "rivet_encoding.bare", "rivet_skip_ready_wait", `rivet_conn_params.${params}`]);
	// Rivet refuses a stale token with close code 1008 and an `auth.` reason (seen as `auth.invalid_token#<ray id>`).
	socket.addEventListener("close", (event) => {
		if (event.code === 1008 && event.reason.startsWith("auth.") && gatewayTokens.get(origin) === discovered) gatewayTokens.delete(origin);
	});
	return { socket, version: threadVersion };
};

type Observable = { subscribe(listener: () => void): () => void };
/** Resolve true once done() holds after a change, or false on timeout. Abort rejects; remote work is untouched. */
export function waitFor(threads: Observable[], done: () => boolean, signal?: AbortSignal, timeoutMs?: number): Promise<boolean> {
	return new Promise((resolve, reject) => {
		const finish = (settle: () => void) => {
			clearTimeout(timer); offs.forEach((off) => off()); signal?.removeEventListener("abort", abort);
			settle();
		};
		const abort = () => finish(() => reject(new Error("Amp wait cancelled; remote work continues")));
		const check = () => { if (done()) finish(() => resolve(true)); };
		const timer = timeoutMs === undefined ? undefined : setTimeout(() => finish(() => resolve(false)), timeoutMs);
		const offs = threads.map((thread) => thread.subscribe(check));
		signal?.addEventListener("abort", abort, { once: true });
		if (signal?.aborted) abort(); else check();
	});
}

export class ThreadConnection {
	readonly state: ThreadState;
	private listeners = new Set<() => void>();
	private socket?: Socket;
	private controller?: AbortController;
	private retry?: ReturnType<typeof setTimeout>;
	private handshake?: ReturnType<typeof setTimeout>;
	private generation = 0;
	private attempt = 0;
	private requestId = 1;
	private pending = new Map<number, { resolve: (accepted: boolean) => void; reject: (error: Error) => void }>();
	private capability: "read" | "write" = "read";
	private open: OpenActor;

	constructor(threadId: string, checkpoint: Checkpoint = {}, open = openActor) {
		this.state = new ThreadState(threadId, ampOrigin(), checkpoint);
		this.open = open;
	}
	subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
	private changed() { for (const listener of this.listeners) listener(); }

	/** Close the transport and cancel any reconnect. Events from it are ignored from now on. */
	stop() {
		this.generation++;
		clearTimeout(this.retry); clearTimeout(this.handshake);
		this.controller?.abort(); this.socket?.close();
	}
	/** (Re)connect with a fresh authorization, then synchronize a snapshot and resume acknowledgement. */
	start() {
		this.stop();
		const generation = this.generation;
		const current = () => generation === this.generation;
		this.controller = new AbortController();
		const fail = (message: string) => {
			if (!current()) return;
			this.stop();
			const archived = message === archivedError;
			const failures = ++this.attempt;
			if (archived) this.state.archive(); else this.state.disconnect(message, failures);
			for (const pending of this.pending.values()) pending.reject(new Error("Amp disconnected; message acknowledgement unknown."));
			this.changed();
			// Reconnect only after a transport failure, never poll idle work or an archived thread.
			if (!archived) this.retry = setTimeout(() => this.start(), Math.min(30000, 1000 * 2 ** Math.min(failures - 1, 5)));
		};
		const receive = (data: string) => {
			if (data === "pong") return;
			const frame = JSON.parse(data);
			if (frame.id === 1 && frame.error) return fail("Amp resume rejected");
			if (frame.id > 1) this.pending.get(frame.id)?.resolve(!frame.error && frame.result?.ok === true);
			else this.state.apply(frame);
			if (this.state.status.connection === "connected") { clearTimeout(this.handshake); this.attempt = 0; }
			this.changed();
		};
		this.state.resetConnection(); this.changed();
		this.handshake = setTimeout(() => fail("Amp actor synchronization timed out"), 30000);
		// Report only our own errors: platform errors can quote URLs that carry tokens.
		this.open(this.state.status.threadId, this.capability, this.controller.signal).then(({ socket }) => {
			if (!current()) return socket.close();
			this.socket = socket;
			// A new observer has no message cache. The authorization version skips stored replies,
			// so resume from zero to hydrate the latest reply before evaluating the live state.
			socket.addEventListener("open", () => socket.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "client_resume", params: { version: 0 } })));
			socket.addEventListener("close", () => fail("Amp actor disconnected"));
			socket.addEventListener("error", () => fail("Amp actor transport error"));
			socket.addEventListener("message", (event) => {
				if (!current()) return;
				try { receive(String(event.data)); } catch { fail("Invalid Amp actor frame"); }
			});
		}, (error) => fail(error instanceof Error && error.message.startsWith("Amp ") ? error.message : "Amp actor connection failed"));
	}
	/** Wait until synchronized; reconnect at once if disconnected. */
	async ready(signal?: AbortSignal) {
		if (this.state.status.connection === "disconnected") this.start();
		await waitFor([this], () => this.state.status.connection !== "connecting", signal);
		if (this.state.status.connection !== "connected") throw new Error(this.state.status.connectionError);
	}
	/**
	 * Append text as a message from a Pi session, as Amp threads message each other: Amp's app labels it as
	 * an agent's, and a hidden note, modelled on Amp's own, tells the orb who sent it.
	 */
	async send(text: string, { sessionId, opening }: PiSender, signal?: AbortSignal) {
		if (this.capability === "read") { this.capability = "write"; this.start(); }
		await this.ready(signal);
		this.state.assertCanSend();
		const id = ++this.requestId;
		const messageId = `M-${randomUUID().replaceAll("-", "").slice(0, 22)}`;
		this.state.rearm(messageId);
		// Amp shows the label as "Message from Pi <id> plugin". agent-default (not a user rule): 2026-10-28. The last
		// 8 characters of the session ID tell sessions apart; its start is a timestamp that sessions share.
		const meta = { generatedByPlugin: `Pi ${sessionId.slice(-8)}` };
		const content = piContent(text, { sessionId, opening });
		this.socket!.send(JSON.stringify({ jsonrpc: "2.0", id, method: "client_append_user_msg", params: { content, meta, agentMode: this.state.status.agentMode, messageId, steer: true } }));
		const accepted = await new Promise<boolean>((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			const deadline = AbortSignal.any([AbortSignal.timeout(30000), ...(signal ? [signal] : [])]);
			deadline.addEventListener("abort", () => reject(new Error("Amp acknowledgement not received; delivery may have occurred.")));
		}).catch((error: Error) => {
			throw new Error(`${error.message} Message ${messageId}: read get_thread_status before retrying; sent.delivery becomes "accepted" once the thread has it.`);
		}).finally(() => this.pending.delete(id));
		if (!accepted) {
			// Nothing was appended. Restore settling and read a fresh snapshot; never retry the write.
			this.state.cancelRearm(messageId);
			this.start();
			throw new Error("Amp rejected the message");
		}
		this.state.accept(messageId);
		return { accepted, messageId };
	}
}

export type PiSender = { sessionId: string; opening: boolean };
function piContent(text: string, { sessionId, opening }: PiSender, hidden = true) {
	const note = `\n\nThread message metadata: this message was sent by Pi session \`${sessionId}\`, an agent on the user's computer, not directly by the user.${opening ? "" : " Start acting on it without first replying to it in text."} Pi watches this thread and reads your final response, so include the outcome and anything Pi must decide or act on there.`;
	return [{ type: "text", text }, { type: "text", text: note, hidden }];
}
type LaunchOptions = { cwd: string; mode: string; prompt: string; title?: string; project?: string; features?: string[]; effort?: string; sessionId: string };
/**
 * Create an orb as `amp -ox` does, in the named project or else the one matching cwd's Git remotes. Amp cannot
 * label a thread's first message. Native threads use a placeholder before the caller sends the labelled task;
 * external agents require the actual task at creation, with Pi attribution in its hidden metadata instead.
 */
export async function launch({ cwd, mode, prompt, title, project, features = [], effort, sessionId }: LaunchOptions, signal?: AbortSignal): Promise<string> {
	const projects = (args: string[]) => amp(["projects", ...args, "--json"], { cwd, signal, timeout: 30000 }).then(JSON.parse);
	const projectID: string | null = project
		? (await projects(["get", project]).catch(() => { throw new Error(`No accessible Amp project matches ${project}`); })).id
		: await projects(["status"]).then((found) => {
			assert(["matched", "unmatched"].includes(found.status), "Several Amp projects match this directory's Git remotes; pass project");
			return found.project?.id ?? null;
		});
	const external = mode.startsWith("external-agent:");
	// Amp runs a model at the effort in `reasoningEffort`, as `amp -ox --effort` sends it; Claude Code
	// takes its effort as a feature instead (both checked against Amp on 17 December 2026).
	const params = {
		agentMode: mode, projectID, executeMode: true, title,
		features: effort && external && !features.some((f) => f.startsWith("effort:")) ? [...features, `effort:${effort}`] : features,
		...(effort && !external ? { reasoningEffort: effort } : {}),
		// External agents keep only the visible text of a thread's first message.
		content: external ? piContent(prompt, { sessionId, opening: true }, false)
			: [{ type: "text", text: `Pi session \`${sessionId}\` is starting this thread. Its first message follows immediately; do not reply to this one.`, hidden: true }],
		userState: { currentlyVisibleFiles: [], timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
		threadMeta: { visibility: "thread_workspace_shared" },
	};
	// agent-default (not a user rule): 2026-10-28. The 2 minute limit the CLI launch had.
	const deadline = AbortSignal.any([AbortSignal.timeout(120000), ...(signal ? [signal] : [])]);
	const failure = (message: string) => new Error(`${message}; check amp threads list before retrying (a remote thread may already exist).${projectID === null ? ` No Amp project matched ${cwd}; pass project if this launch needs one.` : ""}`);
	const response = await post(ampOrigin(), "/api/internal?createRemoteExecutorThread", { method: "createRemoteExecutorThread", params }, deadline)
		.catch(() => { throw failure("Amp orb launch failed or was cancelled"); });
	// A proxy or server failure may not return JSON. Preserve its status, not its arbitrary body.
	const body = await response.json().catch(() => { throw failure(`Amp orb launch returned invalid JSON (HTTP ${response.status})`); });
	if (!response.ok || !body?.ok) {
		const detail = typeof body?.error?.message === "string" ? body.error.message.slice(0, 500) : "Unknown launch error";
		throw failure(`Amp refused to create the orb: ${detail} (HTTP ${response.status})`);
	}
	return body.result.threadID;
}
