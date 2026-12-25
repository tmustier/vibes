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
	registerBackground(pi, (_ctx, copied, signal) => {
		const request = Promise.withResolvers();
		calls.push({ ...request, signal, copied });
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

test("copies and checks only what the last compaction left in use", async () => {
	const { turn, consume, calls, branch } = setup();
	// Stands in for history too large to serialise.
	const old = { ...message("old", "old"), toJSON() { throw new RangeError("Invalid string length"); } };
	branch.unshift(old, message("k", "kept by the last compaction"), { type: "compaction", id: "z", firstKeptEntryId: "k", summary: "before" });
	turn();
	assert.deepEqual(calls[0].copied.map(entry => entry.id), ["k", "z", "a", "b"]);
	calls[0].resolve(result);
	assert.equal((await consume()).compaction.summary, "early");
});

test("a history that cannot be copied fails once and is recorded", async () => {
	const { turn, consume, compacted, calls, branch, entries } = setup();
	let attempts = 0;
	branch.push({ ...message("c", "huge"), toJSON() { attempts++; throw new RangeError("Invalid string length"); } });
	turn(); turn(900);
	assert.equal(attempts, 1);
	assert.equal(calls.length, 0);
	assert.equal(await consume(), undefined);
	compacted({});
	assert.deepEqual([entries.at(-1).data.outcome, entries.at(-1).data.reason], ["failed", "Invalid string length"]);
});

test("disabled and already due windows never start a copy", () => {
	const { config, calls, turn } = setup();
	turn(1001);
	config.enabled = false;
	turn();
	assert.equal(calls.length, 0);
});

test("compaction waits for a copy still being prepared and uses it", async () => {
	const { calls, turn, consume, compacted, entries } = setup();
	turn();
	const answer = consume();
	calls[0].resolve(result);
	assert.equal((await answer).compaction.summary, "early");
	compacted({ [MARKER]: {} });
	assert.equal(entries.at(-1).data.outcome, "used");
});

test("cancelling a compaction that waits for a copy stops the copy", async () => {
	const s = setup();
	s.turn();
	const controller = new AbortController();
	const answer = s.hooks.session_before_compact({ ...s.event, signal: controller.signal }, s.ctx);
	controller.abort();
	assert.equal(await answer, undefined);
	assert(s.calls[0].signal.aborted);
	s.turn();
	assert.equal(s.calls.length, 2, "the next window prepares again");
});

for (const [reason, change] of Object.entries({
	"edit with unchanged ID": s => { s.branch[0].message.content = "different"; },
	"removal of a message the summary covers": s => s.branch.push({ type: "context_edit", id: "e", targetId: "b", replacement: null }),
	"rewrite of a later message": s => s.branch.push(message("c", "later"), { type: "context_edit", id: "e", targetId: "c", replacement: { content: "new" } }),
	"oversized tail": s => s.branch.push(message("c", "a".repeat(5000))),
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

test("a failed reply Pi removed after the copy keeps the summary, and counts for nothing", async () => {
	const s = setup();
	s.turn();
	s.calls[0].resolve({ ...result, details: { strategy: "openai-responses-compaction-v2", compactedWindow: [] } });
	s.branch.push(message("c", "removed-marker".repeat(500)), { type: "context_edit", id: "e", targetId: "c", replacement: null }, message("d", "late-marker"));
	const { compaction } = await s.consume();
	assert.match(JSON.stringify(compaction.details.compactedWindow), /late-marker/);
	assert.doesNotMatch(JSON.stringify(compaction.details.compactedWindow), /removed-marker/);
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

test("/compact without instructions uses the prepared summary", async () => {
	const s = setup();
	s.turn();
	s.calls[0].resolve(result);
	const answer = await s.hooks.session_before_compact({ ...s.event, reason: "manual" }, s.ctx);
	assert.equal(answer.compaction.summary, "early");
	s.compacted(answer.compaction.details, "manual");
	assert.deepEqual(s.entries.at(-1).data.outcome, "used");
	assert.equal(s.entries.at(-1).data.trigger, "manual");
	assert.equal(s.usages.length, 0);
});

for (const [name, discard, note] of [
	["/compact with instructions", s => s.hooks.session_before_compact({ ...s.event, reason: "manual", customInstructions: "focus" }, s.ctx).then(() => s.compacted({}, "manual")), "the compaction had its own instructions"],
	["a model change", s => s.hooks.model_select(), "model changed"],
	["a branch change", s => s.hooks.session_tree(), "branch changed"],
	["overflow recovery", s => s.hooks.session_before_compact({ ...s.event, reason: "overflow" }, s.ctx), "overflow recovery"],
]) test(`a ready summary dropped by ${name} records its usage`, async () => {
	const s = setup();
	s.turn();
	s.calls[0].resolve(result);
	await Promise.resolve();
	await discard(s);
	assert.equal(s.usages.length, 1);
	assert.equal(s.usages[0].kind, "background_compaction_unused");
	assert.equal(s.usages[0].note, note);
});

test("records a copy that failed, one never started, and nothing for /compact with no copy", async () => {
	const s = setup();
	s.turn();
	s.calls[0].reject(new Error("offline"));
	assert.equal(await s.consume(), undefined);
	s.compacted({});
	assert.deepEqual([s.entries.at(-1).data.outcome, s.entries.at(-1).data.reason], ["failed", "offline"]);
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
