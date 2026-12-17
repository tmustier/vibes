#!/usr/bin/env node
// Helpers for tests/mac_update_check.sh.
//
//   mac_update_check.mjs mcp <nonce-log>        a stdio MCP server whose one tool returns a fresh
//                                               random value and appends it to <nonce-log>
//   mac_update_check.mjs verify <evidence-dir>  check the real prompt's results from the files, the
//                                               MCP server's log and Pi's events, not the model's reply
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const [mode, path] = process.argv.slice(2);

if (mode === "mcp") {
	const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
	createInterface({ input: process.stdin }).on("line", (line) => {
		let request;
		try {
			request = JSON.parse(line);
		} catch {
			return;
		}
		const { id, method, params } = request;
		if (id === undefined) return; // notifications
		if (method === "initialize") {
			return send({ id, result: { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "nightly-probe", version: "1.0.0" } } });
		}
		if (method === "ping") return send({ id, result: {} });
		if (method === "tools/list") {
			return send({ id, result: { tools: [{ name: "nonce", description: "Return a fresh random value for the nightly install check.", inputSchema: { type: "object", properties: {} } }] } });
		}
		if (method === "tools/call" && params?.name === "nonce") {
			const nonce = `MCP_${randomBytes(6).toString("hex")}`;
			appendFileSync(path, nonce + "\n");
			return send({ id, result: { content: [{ type: "text", text: nonce }] } });
		}
		send({ id, error: { code: -32601, message: `unsupported: ${method}` } });
	});
} else if (mode === "verify") {
	const read = (name) => (existsSync(join(path, name)) ? readFileSync(join(path, name), "utf8").trim() : null);
	const expected = JSON.parse(readFileSync(join(path, "expected.json"), "utf8"));
	const events = readFileSync(join(path, "events.jsonl"), "utf8").split("\n").filter(Boolean).flatMap((line) => {
		try {
			return [JSON.parse(line)];
		} catch {
			return [];
		}
	});
	const calls = events.filter((event) => event.type === "tool_execution_start");
	const names = calls.map((event) => event.toolName);
	const nonces = (read("mcp-nonces.log") ?? "").split("\n").filter(Boolean);
	const problems = [];

	if (read("work/shell.txt") !== expected.shell) problems.push(`work/shell.txt is ${JSON.stringify(read("work/shell.txt"))}, expected ${JSON.stringify(expected.shell)}`);
	if (!names.some((name) => ["bash", "exec_command"].includes(name))) problems.push("the agent called no shell tool");

	if (!nonces.length) problems.push("the MCP server's tool was never called");
	else if (!nonces.includes(read("work/mcp.txt"))) problems.push(`work/mcp.txt does not hold a value the MCP server returned`);

	const started = events.filter((event) => event.type === "tool_execution_end" && event.toolName === "subagent" && !event.isError);
	if (!started.length) problems.push("the agent started no subagent");
	else if (!started.some((event) => event.result?.details?.asyncId || JSON.stringify(event.result ?? {}).includes("Async:"))) problems.push("the subagent did not run in the background");
	if (read("work/worker.txt") !== expected.worker) problems.push(`work/worker.txt is ${JSON.stringify(read("work/worker.txt"))}, expected the worker's token`);
	// The write must be in a child's own session (sessions/<parent>/<run>/run-N/session.jsonl).
	const childSessions = (function find(dir) {
		if (!existsSync(dir)) return [];
		return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
			const full = join(dir, entry.name);
			return entry.isDirectory() ? find(full) : entry.name === "session.jsonl" && /\/run-\d+\/session\.jsonl$/.test(full) ? [full] : [];
		});
	})(join(path, "sessions"));
	const childModels = new Set();
	const childWrote = childSessions.some((file) => readFileSync(file, "utf8").split("\n").filter(Boolean).some((line) => {
		let message;
		try {
			message = JSON.parse(line).message;
		} catch {
			return false;
		}
		if (message?.role !== "assistant") return false;
		childModels.add(`${message.provider}/${message.model}`);
		return message.content.some((part) => part.type === "toolCall" && JSON.stringify(part.arguments).includes(expected.worker));
	}));
	if (!childWrote) problems.push(`no background child session wrote the worker's token (${childSessions.length} child sessions)`);
	// The worker inherits the parent's tools, MCP included (settings.template.json, extensions/subagents.ts).
	const workerNonce = read("work/worker-mcp.txt");
	if (!workerNonce || !nonces.includes(workerNonce) || workerNonce === read("work/mcp.txt")) problems.push(`work/worker-mcp.txt is ${JSON.stringify(workerNonce)}, expected a second value the MCP server returned, so the worker reached MCP itself`);

	const errors = events.filter((event) => event.type === "extension_error" || (event.type === "message_end" && event.message?.stopReason === "error"));
	for (const event of errors) problems.push(`Pi reported an error: ${JSON.stringify(event).slice(0, 400)}`);
	if (!events.some((event) => event.type === "agent_end")) problems.push("the agent never finished a run");
	for (const line of (read("stderr.log") ?? "").split("\n").filter(Boolean)) {
		if (/^Warning: No models match pattern "(?:anthropic|claude-code)\//.test(line)) continue; // no Claude sign-in here
		if (/error|failed/i.test(line)) problems.push(`Pi wrote to stderr: ${line.slice(0, 300)}`);
		else console.log(`stderr: ${line.slice(0, 300)}`);
	}

	const models = [...new Set(events.filter((event) => event.type === "message_end" && event.message?.role === "assistant").map((event) => `${event.message.provider}/${event.message.model}`))];
	console.log(`tools called: ${[...new Set(names)].join(", ") || "none"}; main agent: ${models.join(", ") || "none"}; worker: ${[...childModels].join(", ") || "none"}`);
	if (problems.length) {
		console.error(`REAL PROMPT FAILED:\n- ${problems.join("\n- ")}`);
		process.exit(1);
	}
	console.log("real prompt verified: shell, MCP and background worker results checked from files");
} else {
	console.error("usage: mac_update_check.mjs mcp <nonce-log> | verify <evidence-dir>");
	process.exit(64);
}
