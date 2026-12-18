import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import { prepareExtensionCompaction } from "@howaboua/pi-codex-wire/compaction";
import { MARKER, OUTCOME_ENTRY, registerBackground, withTail } from "../extensions/background-compaction.ts";

const message = (id, content) => ({ type: "message", id, message: { role: "user", content, timestamp: 1 } });
const usage = { input: 600, output: 40, cacheRead: 0, cacheWrite: 0, totalTokens: 640, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const result = { summary: "early", firstKeptEntryId: "b", tokensBefore: 700, estimatedTokensAfter: 120, usage };
function setup() {
	const hooks = {}, bus = new EventEmitter(), entries = [], usages = [];
	const branch = [message("a", "old"), message("b", "kept")];
	const config = { keepRecentTokens: 10, modelOverrides: { "openai-codex/test": { reserveTokens: 500 } } };
	const pi = {
		on: (name, fn) => { hooks[name] = fn; }, getSettings: () => ({ compaction: config }),
		appendEntry: (type, data) => entries.push({ type, data }), appendUsage: (record) => usages.push(record),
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
	const turn = (tokens = 850) => {
		ctx.getContextUsage = () => ({ tokens });
		assert.equal(hooks.turn_end({ outcome: "completed" }, ctx), undefined);
	};
	const event = { reason: "threshold", branchEntries: branch, preparation: { tokensBefore: 1010 }, signal: new AbortController().signal };
	const consume = () => hooks.session_before_compact(event, ctx);
	// Pi writes the compaction (with the winning extension's details, if any), then fires session_compact.
	const compacted = (details, reason = "threshold") => hooks.session_compact({ reason, compactionEntry: { details } }, ctx);
	return { turn, consume, calls, branch, ctx, pi, hooks, config, event, entries, usages, compacted };
}

test("one speculative call at 85% of the model threshold, shared with the provider hook", async () => {
	const { turn, consume, calls, branch, ctx, pi, event } = setup();
	turn(849);
	assert.equal(calls.length, 0);
	turn(); turn(900);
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

test("records a used summary on the compaction and in the session, without extra usage", async () => {
	const { turn, consume, calls, entries, usages, compacted } = setup();
	turn();
	calls[0].resolve(result);
	const answer = await consume();
	assert.deepEqual(Object.keys(answer.compaction.details[MARKER]).sort(), ["laterEntries", "preparedMs"]);
	compacted(answer.compaction.details);
	assert.equal(entries.length, 1);
	assert.equal(entries[0].type, OUTCOME_ENTRY);
	assert.equal(entries[0].data.outcome, "used");
	assert.equal(usages.length, 0, "the compaction entry already carries this usage");
});

test("records an unused summary with its reason and its usage", async () => {
	const s = setup();
	s.turn();
	s.calls[0].resolve(result);
	await Promise.resolve();
	s.branch.push(message("c", "a".repeat(5000)));
	assert.equal(await s.consume(), undefined);
	s.compacted({ readFiles: [] });
	assert.deepEqual([s.entries[0].data.outcome, s.entries[0].data.reason], ["unused", "later turns do not fit"]);
	assert.deepEqual(s.usages, [{ kind: "background_compaction_unused", provider: "openai-codex", model: "test", usage, note: "later turns do not fit" }]);
});

test("says when another extension's summary replaced a prepared one", async () => {
	const s = setup();
	s.turn();
	s.calls[0].resolve(result);
	assert(await s.consume());
	s.compacted({ owner: "other-extension" });
	assert.deepEqual([s.entries[0].data.outcome, s.entries[0].data.reason], ["unused", "another extension wrote the summary"]);
	assert.equal(s.usages[0].note, "another extension wrote the summary");
	s.turn();
	assert.equal(s.calls.length, 1, "no more copies once another extension owns the summary");
});

test("records a copy that was not ready, one never started, and nothing for manual compaction", async () => {
	const s = setup();
	s.turn();
	assert.equal(await s.consume(), undefined);
	s.compacted({});
	assert.equal(s.entries.at(-1).data.outcome, "not-ready");
	assert.equal(s.usages.length, 0);
	// Pi passes a new event for each compaction; the shared hook answers once per event.
	const next = (reason) => s.hooks.session_before_compact({ ...s.event, reason }, s.ctx);
	assert.equal(await next("threshold"), undefined);
	s.compacted({});
	assert.equal(s.entries.at(-1).data.outcome, "no-copy");
	assert.equal(await next("manual"), undefined);
	s.compacted({}, "manual");
	assert.equal(s.entries.length, 2);
});
