// Aside: unit tests for the cache alignment and the message flow, with a fake provider.
// Run with `npx jiti tests/test_aside.mjs`. The live check is tests/aside_acceptance.mjs.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { alignWithMain, asidePrompt, createAside, earlierExchanges, ENTRY_TYPE, NOTE_OPEN, noteFor, progressSince, stripNotes } from "../lib/aside.ts";

const mark = { type: "ephemeral" };
const markers = (messages) => messages.flatMap((m, i) => (Array.isArray(m.content) ? m.content : []).flatMap((b, j) => (b.cache_control ? [[i, j]] : [])));

// Anthropic-style: main's own messages and marker are kept; the question is added unmarked.
{
	const main = { model: "m", thinking: { type: "adaptive" }, tools: [{ name: "t" }], system: [{ type: "text", text: "S", cache_control: mark }], messages: [
		{ role: "user", content: [{ type: "text", text: "do it" }] },
		{ role: "assistant", content: [{ type: "thinking", thinking: "x" }, { type: "tool_use", id: "1" }] },
		{ role: "user", content: [{ type: "tool_result", tool_use_id: "1", cache_control: mark }] },
	] };
	const fork = { model: "m", thinking: { type: "disabled" }, messages: [
		{ role: "user", content: [{ type: "text", text: "do it" }] },
		{ role: "assistant", content: [{ type: "thinking", thinking: "x" }, { type: "tool_use", id: "1" }] },
		{ role: "user", content: [{ type: "tool_result", tool_use_id: "1" }] },
		{ role: "user", content: [{ type: "text", text: "Q", cache_control: mark }] },
	] };
	const { payload, alignment } = alignWithMain(main, fork);
	assert.deepEqual(payload.thinking, main.thinking, "main's settings are kept, so the cache key matches");
	assert.equal(payload.tools, main.tools);
	assert.equal(payload.messages.length, 4);
	assert.deepEqual(markers(payload.messages), [[2, 0]], "only main's marker remains: the question writes nothing");
	assert.deepEqual(alignment, { copiedMain: true, lead: 0, common: 3, mainLength: 3, forkLength: 4 });

	// A provider that merges consecutive user turns puts the question in main's last message.
	const merged = { ...fork, messages: [...fork.messages.slice(0, 2), { role: "user", content: [{ type: "tool_result", tool_use_id: "1" }, { type: "text", text: "Q", cache_control: mark }] }] };
	const m2 = alignWithMain(main, merged).payload;
	assert.equal(m2.messages.length, 3);
	assert.deepEqual(m2.messages[2].content, [{ type: "tool_result", tool_use_id: "1", cache_control: mark }, { type: "text", text: "Q" }]);

	// Main carries a leading message the side conversion does not make.
	const led = { ...main, messages: [{ role: "user", content: [{ type: "text", text: "system as message" }] }, ...main.messages] };
	const m3 = alignWithMain(led, fork);
	assert.equal(m3.alignment.lead, 1);
	assert.equal(m3.payload.messages[0].content[0].text, "system as message");
	assert.deepEqual(markers(m3.payload.messages), [[3, 0]]);

	// Main has moved on past the side request's prefix: its marker is copied to the shared end.
	const ahead = { ...main, messages: [...main.messages.map((m) => ({ ...m, content: m.content.map(({ cache_control, ...b }) => b) })),
		{ role: "assistant", content: [{ type: "text", text: "more" }] }, { role: "user", content: [{ type: "text", text: "next", cache_control: { type: "ephemeral", ttl: "1h" } }] }] };
	const m4 = alignWithMain(ahead, fork).payload;
	assert.deepEqual(markers(m4.messages), [[2, 0]]);
	assert.deepEqual(m4.messages[2].content[0].cache_control, { type: "ephemeral", ttl: "1h" });

	// No main payload (another model): one marker at the end of the shared prefix, none on the question.
	const alone = alignWithMain(undefined, fork);
	assert.equal(alone.alignment.copiedMain, false);
	assert.deepEqual(markers(alone.payload.messages), [[2, 0]]);
	assert.deepEqual(markers(alignWithMain({ ...main, model: "other" }, fork).payload.messages), [[2, 0]]);
}

// Responses-style: main's leading tool item and fields are kept, then the side input follows.
{
	const main = { model: "g", reasoning: { effort: "medium" }, input: [{ type: "additional_tools" }, { role: "developer", c: 1 }, { role: "user", c: 2 }, { type: "function_call_output", c: 3 }] };
	const fork = { model: "g", tools: [{}], input: [{ role: "developer", c: 1 }, { role: "user", c: 2 }, { type: "function_call_output", c: 3 }, { role: "user", c: "Q" }] };
	const { payload, alignment } = alignWithMain(main, fork);
	assert.deepEqual(payload.input, [...main.input, { role: "user", c: "Q" }]);
	assert.equal(payload.tools, undefined);
	assert.deepEqual(payload.reasoning, main.reasoning);
	assert.deepEqual(alignment, { copiedMain: true, lead: 1, common: 3, mainLength: 4, forkLength: 4 });
}

// The main request can differ from the side request's copy of the conversation anywhere before the
// newest message: the two meet at the latest message both hold, and main's side is kept up to there.
{
	const text = (t) => ({ type: "text", text: t });
	const result = (id) => ({ type: "tool_result", tool_use_id: id });
	const call = (id) => ({ role: "assistant", content: [{ type: "tool_use", id }] });
	const copy = [
		{ role: "user", content: [text("go")] }, call("1"), { role: "user", content: [result("1")] },
		call("2"), { role: "user", content: [result("2")] },
		{ role: "user", content: [{ ...text("Q"), cache_control: mark }] },
	];
	const fork = { model: "m", messages: copy };
	// A subagent's notice was added to the first tool result on its way out.
	const noticed = { role: "user", content: [result("1"), text("<subagent-notice>done</subagent-notice>")] };
	const main = { model: "m", tools: [{ name: "t" }], messages: [copy[0], copy[1], noticed, copy[3], { role: "user", content: [{ ...result("2"), cache_control: mark }] }] };
	const { payload, alignment } = alignWithMain(main, fork);
	assert.deepEqual(payload.messages, [...main.messages, { role: "user", content: [text("Q")] }], "all of main as sent, notice included, then the question");
	assert.deepEqual(alignment, { copiedMain: true, lead: 0, common: 5, mainLength: 5, forkLength: 6 });

	// The notice arrived with the newest message: main is kept up to the one before it.
	const newest = { model: "m", messages: [copy[0], copy[1], { role: "user", content: [{ ...result("1"), cache_control: mark }] }, copy[3],
		{ role: "user", content: [result("2"), { ...text("<subagent-notice>done</subagent-notice>"), cache_control: mark }] }] };
	const late = alignWithMain(newest, fork).payload.messages;
	assert.deepEqual(late.slice(0, 4), newest.messages.slice(0, 4));
	assert.deepEqual(late.slice(4), [{ role: "user", content: [result("2")] }, { role: "user", content: [text("Q")] }]);
	assert.deepEqual(markers(late), [[2, 0]]);

	// Claude Code ends each request with its own notes: main's are left out, the copy's stay last.
	const note = { role: "system", content: [text("Today's date is 2026-12-26.")] };
	const noted = alignWithMain({ ...main, messages: [...main.messages, note] }, { model: "m", messages: [...copy, note] }).payload.messages;
	assert.deepEqual(noted, [...main.messages, { role: "user", content: [text("Q")] }, note]);

	// The same message twice: each pairs with its own occurrence.
	const again = { role: "user", content: [text("continue")] };
	const twice = [copy[0], call("1"), again, call("2"), again];
	const repeated = alignWithMain({ model: "m", messages: [...twice.slice(0, 4), { role: "user", content: [{ ...text("continue"), cache_control: mark }] }] },
		{ model: "m", messages: [...twice, copy[5]] });
	assert.equal(repeated.payload.messages.length, 6);
	assert.equal(repeated.alignment.common, 5);

	// Responses-style: an item the copy lacks, in the middle.
	const items = [{ role: "user", c: 1 }, { type: "function_call", c: 2 }, { type: "function_call_output", c: 3 }, { type: "function_call", c: 4 }, { type: "function_call_output", c: 5 }];
	const sent = [{ type: "additional_tools" }, ...items.slice(0, 3), { role: "user", c: "notice" }, ...items.slice(3)];
	const responses = alignWithMain({ model: "g", input: sent }, { model: "g", input: [...items, { role: "user", c: "Q" }] });
	assert.deepEqual(responses.payload.input, [...sent, { role: "user", c: "Q" }]);
	assert.deepEqual(responses.alignment, { copiedMain: true, lead: 2, common: 5, mainLength: 7, forkLength: 6 });
}

// Prompts and progress.
assert.match(asidePrompt("hi", "steer"), /at your next step/);
assert.match(asidePrompt("hi", "followUp"), /once the current work is finished/);
assert.match(asidePrompt("hi", "steer"), /<message>\nhi\n<\/message>/);
assert.equal(stripNotes(`hello\n\n${noteFor("ok")}`), "hello");
assert.equal(progressSince([]), "");
const progress = progressSince([
	{ role: "assistant", content: [{ type: "text", text: "Building." }, { type: "toolCall", id: "a", name: "bash", arguments: { command: "make" } }, { type: "toolCall", id: "b", name: "read", arguments: {} }] },
	{ role: "toolResult", toolCallId: "b", toolName: "read", isError: false, content: [{ type: "text", text: "file" }] },
]);
assert.match(progress, /You wrote: Building\./);
assert.match(progress, /You called bash\(\{"command":"make"\}\)\. It is still running/);
assert.match(progress, /You called read\(\{\}\)\n/);
assert.match(progress, /read returned: file/);

// The flow, with a fake Pi and provider.
function harness({ reply = "On it.", api = "anthropic-messages", delay = 0 } = {}) {
	const handlers = new Map();
	const entries = [], usage = [], calls = [], observed = [], widgets = [];
	let release;
	const bus = new Map(), notes = [];
	let idle = false;
	const pi = {
		events: {
			on: (name, handler) => bus.set(name, handler),
			emit: (name, data) => { if (name === "pi-queue-steer:note") notes.push(data); },
		},
		on: (event, handler) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
		registerMarkdownTransformer() {}, registerEntryRenderer() {},
		appendEntry: (type, data) => entries.push({ type, data }),
		appendUsage: (u) => usage.push(u),
		getThinkingLevel: () => "medium",
	};
	createAside((event) => observed.push(event))(pi);
	const respond = (signal) => {
		const answer = { role: "assistant", provider: "p", model: "m", stopReason: "stop", content: [{ type: "text", text: reply }],
			usage: { input: 1, output: 1, cacheRead: 9, cacheWrite: 0, totalTokens: 11, cost: { total: 0 } } };
		if (!delay) return Promise.resolve(answer);
		return new Promise((resolve) => {
			release = () => resolve(answer);
			signal.addEventListener("abort", () => resolve({ ...answer, stopReason: "aborted", content: [] }));
		});
	};
	const ctx = {
		hasUI: true,
		isIdle: () => idle,
		ui: { setWidget: (key, content) => widgets.push(content ? content(null, { fg: (_c, t) => t }).render(200).map((l) => l.trim()).filter(Boolean).join("\n") : undefined) },
		model: { provider: "p", id: "m", api },
		sessionManager: { getSessionId: () => "s", getBranch: () => [], getLeafId: () => "leaf" },
		modelRegistry: {
			complete: (model, context, options) => { calls.push({ kind: "complete", context, options }); return respond(options.signal); },
			streamSimple: (model, context, options) => { calls.push({ kind: "streamSimple", context, options }); return { result: () => respond(options.signal) }; },
		},
	};
	const emit = async (event, payload) => {
		let result;
		for (const handler of handlers.get(event) ?? []) result = (await handler({ type: event, ...payload }, ctx)) ?? result;
		return result;
	};
	const queue = (name, data) => bus.get(`pi-queue-steer:${name}`)({ source: "interactive", ...data });
	return { emit, queue, notes, setIdle: (value) => { idle = value; }, entries, usage, calls, observed, widgets, release: () => release?.(), ctx };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const user = (text) => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 });

{
	const h = harness();
	await h.emit("context_with_system", { messages: [{ role: "system", content: "S", timestamp: 0 }, user("build it")] });
	await h.emit("message_end", { message: { role: "assistant", content: [{ type: "toolCall", id: "1", name: "bash", arguments: { command: "make" } }], stopReason: "toolUse" } });
	for (const [source, lane, text] of [["interactive", undefined, "idle"], ["extension", "steer", "from an extension"], ["interactive", "steer", "/compact"], ["interactive", "steer", "!ls"]]) {
		assert.deepEqual(await h.emit("input", { source, streamingBehavior: lane, text }), { action: "continue" });
	}
	assert.equal(h.calls.length, 0, "only a person's own message typed mid-run gets a reply");
	assert.deepEqual(await h.emit("input", { source: "interactive", streamingBehavior: "steer", text: "how's it going?" }), { action: "continue" });
	await tick(); await tick();
	assert.equal(h.calls.length, 1);
	const [call] = h.calls;
	assert.equal(call.kind, "complete");
	assert.equal(call.options.disableContinuation, true);
	assert.equal(call.context.messages.length, 3, "the latest main request, then the question");
	const question = call.context.messages[2].content[0].text;
	assert.match(question, /You called bash\(\{"command":"make"\}\)\. It is still running/);
	assert.match(question, /<message>\nhow's it going\?\n<\/message>/);
	assert.deepEqual(h.entries.map((e) => e.type), ["side-call"], "the reply waits in the widget, not the transcript");
	assert.equal(h.widgets.at(-1), "↳ On it.", "the reply shows under the queued message at once");
	assert.equal(h.usage[0].kind, "aside_reply");
	const delivered = await h.emit("message_end", { message: user("how's it going?") });
	assert.equal(h.widgets.at(-1), undefined, "the widget clears once the agent has the message");
	assert.deepEqual(h.entries.map((e) => e.type), ["side-call"], "recorded only after Pi shows the message");
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	assert.deepEqual(h.entries.map((e) => e.type), ["side-call", ENTRY_TYPE]);
	assert.deepEqual(h.entries[1].data, { text: "how's it going?", reply: "On it.", lane: "steer", summary: "On it." }, "summary is what traceline's folded line shows");
	assert.equal(delivered.message.content.length, 2);
	assert.ok(delivered.message.content[1].text.startsWith(NOTE_OPEN));
	assert.match(delivered.message.content[1].text, /"On it\."/);
	assert.equal(await h.emit("message_end", { message: user("how's it going?") }), undefined, "the note goes with the message once");
}

{
	// Delivered before the reply is ready: the request is cancelled and nothing is shown or noted.
	const h = harness({ delay: 1 });
	await h.emit("input", { source: "interactive", streamingBehavior: "followUp", text: "also add tests" });
	await tick();
	assert.match(h.calls[0].context.messages.at(-1).content[0].text, /once the current work is finished/);
	assert.equal(await h.emit("message_end", { message: user("also add tests") }), undefined);
	h.release();
	await tick(); await tick();
	assert.deepEqual(h.entries.filter((e) => e.type === ENTRY_TYPE), []);
	assert.deepEqual(h.observed.map((e) => e.type), ["started", "cancelled"]);
}

{
	// Claude Code copies the working agent's request like every other provider, and carries no
	// session ID: Claude Code keeps one process per session, and a side request must not replace it.
	const h = harness({ api: "claude-code-stream-json" });
	await h.emit("input", { source: "interactive", streamingBehavior: "steer", text: "status?" });
	await tick();
	assert.equal(h.calls[0].kind, "complete");
	assert.equal(typeof h.calls[0].options.onPayload, "function");
	assert.equal(h.calls[0].options.sessionId, undefined);
	const other = harness();
	await other.emit("input", { source: "interactive", streamingBehavior: "steer", text: "status?" });
	await tick();
	assert.equal(other.calls[0].options.sessionId, "s");
}

{
	// The run ends with the message never delivered (for example after Escape): a pending request is dropped.
	const h = harness({ delay: 1 });
	await h.emit("input", { source: "interactive", streamingBehavior: "steer", text: "wait" });
	await tick();
	await h.emit("agent_settled", {});
	h.release();
	await tick(); await tick();
	assert.deepEqual(h.observed.map((e) => e.type), ["started", "cancelled"]);
	assert.deepEqual(h.entries.filter((e) => e.type === ENTRY_TYPE), []);
}

{
	// A reply already shown waits through a stopped run (queue-steer pauses the message), and the
	// note still goes with the message when the person resumes.
	const h = harness();
	await h.emit("input", { source: "interactive", streamingBehavior: "steer", text: "stop please" });
	await tick(); await tick();
	assert.equal(h.widgets.at(-1), "↳ On it.");
	await h.emit("agent_settled", {});
	assert.equal(h.widgets.at(-1), "↳ On it.", "still shown under the paused queue");
	const resumed = await h.emit("message_end", { message: user("stop please") });
	assert.ok(resumed.message.content[1].text.startsWith(NOTE_OPEN));

	// Not delivered by the end of the next run either (the person deleted it): kept in the transcript, then dropped.
	await h.emit("input", { source: "interactive", streamingBehavior: "steer", text: "never sent" });
	await tick(); await tick();
	await h.emit("agent_settled", {});
	await h.emit("agent_settled", {});
	assert.equal(h.widgets.at(-1), undefined);
	assert.deepEqual(h.entries.filter((e) => e.type === ENTRY_TYPE).map((e) => e.data.text), ["stop please", "never sent"]);
}

{
	// Two waiting replies each say which message they answer.
	const h = harness();
	await h.emit("input", { source: "interactive", streamingBehavior: "steer", text: "how's it going?" });
	await h.emit("input", { source: "interactive", streamingBehavior: "followUp", text: "then list the files you made" });
	await tick(); await tick();
	assert.equal(h.widgets.at(-1), "↳ “how's it going?” On it.\n↳ “then list the files you made” On it.");
}

{
	// With pi-queue-steer, the reply goes to the message's row and stays as long as the row does.
	const h = harness();
	const question = (call) => call.context.messages.at(-1).content[0].text;
	const recorded = () => h.entries.filter((e) => e.type === ENTRY_TYPE).map((e) => e.data.text);
	const settle = async () => { await tick(); await tick(); };
	const type = async (id, lane, text) => {
		await h.emit("input", { source: "interactive", streamingBehavior: lane, text });
		h.queue("queued", { id, lane, text });
		await settle();
	};
	await type("f1", "followUp", "use jev");
	assert.deepEqual(h.notes, [{ id: "f1", text: "On it." }]);
	assert.equal(h.widgets.at(-1), undefined, "no separate widget for a message with a row");
	await h.emit("agent_settled", {});
	await h.emit("agent_settled", {});
	assert.deepEqual(recorded(), [], "a row can wait through several runs");

	// Edited: asked again in its place, with the new text.
	await type("f2", "followUp", "then test it");
	h.queue("edited", { id: "f1", lane: "followUp", text: "use jev on all of them", removed: false });
	await settle();
	assert.equal(h.calls.length, 3);
	assert.match(question(h.calls[2]), /<message>\nuse jev on all of them\n<\/message>/);
	assert.ok(!question(h.calls[2]).includes("<earlier_messages>"), "a later message is not earlier");
	assert.deepEqual(h.notes.at(-1), { id: "f1", text: "On it." });

	// Moved to steering: asked again, because the reply says when the message is picked up.
	h.queue("edited", { id: "f2", lane: "steer", text: "then test it", removed: false });
	await settle();
	assert.match(question(h.calls[3]), /at your next step/);

	// Delivered: the note goes with the edited text, and only for the delivered row.
	assert.equal(await h.emit("message_end", { message: user("use jev on all of them") }), undefined, "still queued");
	h.queue("delivery", { id: "f1" });
	const delivered = await h.emit("message_end", { message: user("use jev on all of them") });
	assert.ok(delivered.message.content[1].text.startsWith(NOTE_OPEN));

	// Removed, turned into a command, or edited while idle: the reply goes and nothing new is asked.
	h.queue("edited", { id: "f2", lane: "steer", text: "then test it", removed: true });
	await type("f3", "followUp", "tidy up");
	h.queue("edited", { id: "f3", lane: "followUp", text: "/compact", removed: false });
	await type("f4", "followUp", "commit it");
	h.setIdle(true);
	h.queue("edited", { id: "f4", lane: "followUp", text: "commit and push it", removed: false });
	await settle();
	assert.equal(h.calls.length, 6);
	await h.emit("agent_settled", {});
	assert.deepEqual(recorded(), ["use jev on all of them"], "replies to removed or changed messages are not kept");
}

{
	// Edited while its reply is still being written: the old request is cancelled and only the new reply shows.
	const h = harness({ delay: 1 });
	await h.emit("input", { source: "interactive", streamingBehavior: "followUp", text: "old" });
	h.queue("queued", { id: "f1", lane: "followUp", text: "old" });
	await tick();
	h.queue("edited", { id: "f1", lane: "followUp", text: "new", removed: false });
	await tick();
	assert.equal(h.calls[0].options.signal.aborted, true);
	h.release();
	await tick(); await tick();
	assert.deepEqual(h.observed.map((e) => [e.type, e.text]), [["started", "old"], ["cancelled", "old"], ["started", "new"], ["replied", "new"]]);
	assert.equal(h.notes.length, 1);
}

// The working agent's request is copied into a side request only for the provider and API it went
// to: claude-code and anthropic serve the same model id with different tools and system prompts.
{
	const h = harness();
	const main = { model: "m", tools: [{ name: "mcp__pi__read" }], system: [{ type: "text", text: "Claude Code's prompt" }],
		messages: [{ role: "user", content: [{ type: "text", text: "build it", cache_control: mark }] }] };
	const fork = { model: "m", tools: [{ name: "read" }], messages: [
		{ role: "user", content: [{ type: "text", text: "build it" }] }, { role: "user", content: [{ type: "text", text: "Q", cache_control: mark }] }] };
	const ask = async () => {
		await h.emit("input", { source: "interactive", streamingBehavior: "steer", text: "a question" });
		await tick(); await tick();
		return h.calls.at(-1).options.onPayload(structuredClone(fork));
	};
	await h.emit("context_with_system", { messages: [{ role: "system", content: "S", timestamp: 0 }, user("build it")] });
	await h.emit("before_provider_request", { payload: main });
	assert.deepEqual((await ask()).tools, main.tools, "same provider and API: main's request is copied");
	h.ctx.model = { ...h.ctx.model, provider: "anthropic" };
	assert.deepEqual((await ask()).tools, fork.tools, "another provider: the side request keeps its own tools");
}

// Pi's input event stops at the first extension that handles a message, and queue-steer handles
// every message typed mid-run, so the aside wrapper must load first.
{
	// A follow-up sees the earlier messages the working agent has not received yet, with their replies.
	const h = harness();
	const question = (call) => call.context.messages.at(-1).content[0].text;
	await h.emit("context_with_system", { messages: [{ role: "system", content: "S", timestamp: 0 }, user("build it")] });
	await h.emit("input", { source: "interactive", streamingBehavior: "steer", text: "also write colour.txt" });
	await tick(); await tick();
	assert.ok(!question(h.calls[0]).includes("<earlier_messages>"), "nothing earlier for the first message");
	await h.emit("input", { source: "interactive", streamingBehavior: "followUp", text: "will that be the only other file?" });
	await tick(); await tick();
	assert.ok(question(h.calls[1]).includes("<message>\nalso write colour.txt\n</message>\n<your_reply>\nOn it.\n</your_reply>"));
	assert.ok(question(h.calls[1]).indexOf("<earlier_messages>") < question(h.calls[1]).indexOf("<aside_instructions>"));
	// Delivered but not yet in a request: still earlier. Once the agent's next request includes it: not.
	await h.emit("message_end", { message: user("also write colour.txt") });
	await h.emit("input", { source: "interactive", streamingBehavior: "followUp", text: "third" });
	await tick(); await tick();
	assert.ok(question(h.calls[2]).includes("also write colour.txt"));
	assert.ok(question(h.calls[2]).includes("will that be the only other file?"));
	await h.emit("context_with_system", { messages: [{ role: "system", content: "S", timestamp: 0 }, user("build it"), user("also write colour.txt")] });
	await h.emit("input", { source: "interactive", streamingBehavior: "followUp", text: "fourth" });
	await tick(); await tick();
	assert.ok(!question(h.calls[3]).includes("<message>\nalso write colour.txt"));
	assert.ok(question(h.calls[3]).includes("<message>\nthird\n</message>"));
	// Delivered before its reply was ready: still earlier, without a reply.
	const slow = harness({ delay: 1 });
	await slow.emit("input", { source: "interactive", streamingBehavior: "steer", text: "use port 8080" });
	await slow.emit("message_end", { message: user("use port 8080") });
	await slow.emit("input", { source: "interactive", streamingBehavior: "steer", text: "which port?" });
	assert.ok(question(slow.calls[1]).includes("<message>\nuse port 8080\n</message>\n<your_reply>(not answered)</your_reply>"));
	slow.release();
	assert.equal(earlierExchanges([]), "");
	assert.ok(earlierExchanges([{ text: "x" }]).includes("<your_reply>(not answered)</your_reply>"));
}

const wrappers = readdirSync(fileURLToPath(new URL("../extensions", import.meta.url))).filter((f) => f.endsWith(".ts")).sort();
assert.ok(wrappers.indexOf("aside.ts") < wrappers.indexOf("queue-steer.ts"), "aside loads before queue-steer");

console.log("aside tests passed");
