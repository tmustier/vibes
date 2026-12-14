import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import { prepareExtensionCompaction } from "@howaboua/pi-codex-wire/compaction";
import { registerBackground, withTail } from "../extensions/background-compaction.ts";

const message = (id, content) => ({ type: "message", id, message: { role: "user", content, timestamp: 1 } });
const result = { summary: "early", firstKeptEntryId: "b", tokensBefore: 700, estimatedTokensAfter: 120 };
function setup() {
	const hooks = {}, bus = new EventEmitter();
	const branch = [message("a", "old"), message("b", "kept")];
	const config = { keepRecentTokens: 10, modelOverrides: { "openai-codex/test": { reserveTokens: 500 } } };
	const pi = {
		on: (name, fn) => { hooks[name] = fn; }, getSettings: () => ({ compaction: config }),
		events: { emit: bus.emit.bind(bus), on: (name, fn) => { bus.on(name, fn); return () => bus.off(name, fn); } },
	};
	const ctx = {
		cwd: process.cwd(), model: { provider: "openai-codex", id: "test", input: ["text"], contextWindow: 1500 },
		sessionManager: { getBranch: () => branch, getSessionId: () => "session" },
	};
	const calls = [];
	registerBackground(pi, (_ctx, _entries, signal) => {
		const request = Promise.withResolvers();
		calls.push({ ...request, signal });
		return request.promise;
	});
	const turn = (tokens = 700) => {
		ctx.getContextUsage = () => ({ tokens });
		assert.equal(hooks.turn_end({ outcome: "completed" }, ctx), undefined);
	};
	const event = { reason: "threshold", branchEntries: branch, preparation: { tokensBefore: 1010 }, signal: new AbortController().signal };
	const consume = () => hooks.session_before_compact(event, ctx);
	return { turn, consume, calls, branch, ctx, pi, hooks, config, event };
}

test("one speculative call at 70% of the model threshold, shared with the provider hook", async () => {
	const { turn, consume, calls, branch, ctx, pi, event } = setup();
	turn(699);
	assert.equal(calls.length, 0);
	turn(); turn(800);
	assert.equal(calls.length, 1);
	branch.push(message("c", "later"));
	calls[0].resolve(result);
	const answer = await prepareExtensionCompaction(pi, event, ctx);
	assert.equal(answer, await consume());
	assert.equal(answer.compaction.firstKeptEntryId, "b");
	assert.equal(answer.compaction.tokensBefore, 1010);
	assert(answer.compaction.estimatedTokensAfter > 120);
});

test("disabled and already due windows never start a copy", () => {
	const { config, calls, turn } = setup();
	turn(1001);
	config.enabled = false;
	turn();
	assert.equal(calls.length, 0);
});

test("a late copy is aborted without waiting and cannot replace the following window", async () => {
	const { calls, turn, consume } = setup();
	turn();
	assert.equal(await consume(), undefined);
	assert(calls[0].signal.aborted);
	turn();
	calls[0].resolve(result);
	assert.equal(await consume(), undefined);
});

for (const [reason, change] of Object.entries({
	"edit with unchanged ID": s => { s.branch[0].message.content = "different"; },
	"context edit": s => s.branch.push({ type: "context_edit" }),
	"oversized tail": s => s.branch.push(message("c", "a".repeat(5000))),
	"manual": s => { s.event.reason = "manual"; },
	"overflow": s => { s.event.reason = "overflow"; },
	"instructions": s => { s.event.customInstructions = "focus"; },
	"model change": s => s.hooks.model_select(),
	"tree change": s => s.hooks.session_tree(),
	"session switch": s => { s.ctx.sessionManager.getSessionId = () => "other"; },
	"settings change": s => { s.config.keepRecentTokens++; },
})) test(`ordinary compaction on ${reason}`, async () => {
	const s = setup();
	s.turn();
	s.calls[0].resolve(result);
	await Promise.resolve();
	change(s);
	assert.equal(await s.consume(), undefined);
});

test("Codex replay includes late messages exactly once without modifying the prepared checkpoint", async () => {
	const { ctx } = setup();
	const details = { strategy: "openai-responses-compaction-v2", compactedWindow: [{ type: "compaction", encrypted_content: "opaque" }] };
	const ready = await withTail({ ...result, details }, [message("c", "late-marker")], ctx.model);
	assert.deepEqual(ready.details.compactedWindow[0], details.compactedWindow[0]);
	assert.equal(details.compactedWindow.length, 1);
	assert.equal(JSON.stringify(ready.details).split("late-marker").length, 2);
});
