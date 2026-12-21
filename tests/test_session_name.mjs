// When a session is named, and whose names are kept, with a fake Pi and provider.
// Run with `npx jiti tests/test_session_name.mjs`.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The wrapper reads the person's vibes.json; use an empty one.
process.env.PI_CODING_AGENT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "session-name-"));
const { default: sessionName, namingPrompt, parseName } = await import("../extensions/session-name.ts");

assert.equal(parseName(' "Aside cache misses".\n'), "Aside cache misses");
assert.equal(parseName("vibes.json features"), "vibes.json features");
for (const bad of ["", "two\nlines", "x".repeat(61), "a\u001b]0;b"]) assert.equal(parseName(bad), undefined);
assert.doesNotMatch(namingPrompt(undefined), /The name is now/);
assert.match(namingPrompt("Old topic"), /The name is now "Old topic"/);

function harness({ mode = "tui", entries = [], name } = {}) {
	const handlers = new Map(), calls = [];
	const h = { calls, entries, name, answer: "Parser rewrite", stopReason: "stop", hold: undefined };
	sessionName({
		on: (event, handler) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
		appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
		appendUsage() {}, getThinkingLevel: () => "medium",
		getSessionName: () => h.name, setSessionName: (value) => { h.name = value; },
	});
	const ctx = {
		mode, model: { provider: "p", id: "m", api: "anthropic-messages" },
		sessionManager: { getSessionId: () => "s", getLeafId: () => "leaf", getEntries: () => entries, getBranch: () => entries },
		modelRegistry: { complete: async (_model, context) => {
			calls.push(context.messages.at(-1).content[0].text);
			await h.hold;
			return { role: "assistant", provider: "p", model: "m", stopReason: h.stopReason, content: [{ type: "text", text: h.answer }],
				usage: { input: 1, output: 1, cacheRead: 9, cacheWrite: 0, totalTokens: 11, cost: { total: 0 } } };
		} },
	};
	h.emit = async (type, payload = {}) => {
		for (const handler of handlers.get(type) ?? []) await handler({ type, ...payload }, ctx);
		await new Promise((resolve) => setTimeout(resolve, 0));
	};
	h.request = () => h.emit("context_with_system", { messages: [{ role: "user", content: "hi", timestamp: 1 }] });
	h.reply = (stopReason = "stop") => h.emit("message_end", { message: { role: "assistant", content: [{ type: "text", text: "Done." }], stopReason } });
	h.turn = async () => { await h.request(); await h.reply(); await h.emit("agent_settled", { aborted: false }); };
	return h;
}

{ // Named once the agent finishes, then left alone until a compaction.
	const h = harness();
	await h.emit("session_start");
	await h.request(); await h.reply("toolUse");
	assert.equal(h.calls.length, 0, "not mid-run");
	await h.reply(); await h.emit("agent_settled", { aborted: false });
	assert.equal(h.name, "Parser rewrite");
	assert.match(h.calls[0], /Done\./, "the question carries what the agent just produced");
	await h.turn();
	assert.equal(h.calls.length, 1);

	h.answer = "Release notes";
	await h.emit("session_compact");
	await h.reply(); await h.emit("agent_settled", { aborted: false });
	assert.equal(h.calls.length, 1, "waits for a request that holds the summary");
	await h.request(); await h.reply("error");
	assert.equal(h.calls.length, 1, "a failed reply does not use up the check");
	await h.request(); await h.reply("toolUse");
	assert.equal(h.calls.length, 2, "checked at the first reply, even mid-run");
	assert.match(h.calls[1], /The name is now "Parser rewrite"/);
	assert.equal(h.name, "Release notes");
	await h.turn();
	assert.equal(h.calls.length, 2, "one check per compaction");
}

{ // The person's names are kept.
	const h = harness({ name: "pinet" });
	await h.turn(); await h.emit("session_compact"); await h.turn();
	assert.deepEqual([h.calls.length, h.name], [0, "pinet"]);

	const renamed = harness();
	await renamed.turn();
	renamed.name = "mine";
	await renamed.emit("session_compact"); await renamed.turn();
	assert.deepEqual([renamed.calls.length, renamed.name], [1, "mine"]);

	const during = harness();
	let release; during.hold = new Promise((resolve) => { release = resolve; });
	await during.turn();
	during.name = "typed meanwhile";
	release(); await during.emit("noop");
	assert.equal(during.name, "typed meanwhile");
}

{ // After a resume, its own name is still its own, and a compaction with no reply after it is still checked.
	const entries = [{ type: "custom", customType: "session-name", data: { name: "Old topic" } }, { type: "compaction" }];
	const h = harness({ entries, name: "Old topic" });
	await h.emit("session_start"); await h.turn();
	assert.equal(h.name, "Parser rewrite");
}

{ // No name from an interrupted run, a session without a terminal, a failed request or an unusable answer.
	const aborted = harness();
	await aborted.request(); await aborted.emit("agent_settled", { aborted: true });
	assert.equal(aborted.calls.length, 0);
	const print = harness({ mode: "print" });
	await print.turn();
	assert.equal(print.calls.length, 0);
	const failed = harness(); failed.stopReason = "error";
	await failed.turn();
	assert.equal(failed.name, undefined);
	failed.stopReason = "stop"; await failed.turn();
	assert.equal(failed.name, "Parser rewrite", "tried again when the agent next finishes");
	const closed = harness();
	let release; closed.hold = new Promise((resolve) => { release = resolve; });
	await closed.turn(); await closed.emit("session_shutdown");
	release(); await closed.emit("noop");
	assert.equal(closed.name, undefined);
}
fs.rmSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });
console.log("session name tests passed");
