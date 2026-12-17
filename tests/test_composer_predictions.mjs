import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { setImmediate } from "node:timers/promises";
import { CustomEditor, SessionManager } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, getKeybindings, matchesKey, renderFakeCursor, visibleWidth } from "@earendil-works/pi-tui";
import predictions from "../extensions/composer-predictions.ts";

const scratch = mkdtempSync(join(tmpdir(), "vibes-predictions-"));
process.env.PI_CODING_AGENT_DIR = scratch;
after(() => rmSync(scratch, { recursive: true, force: true }));

const model = { provider: "test-provider", id: "active-model" };
const response = text => ({
	role: "assistant", provider: model.provider, model: model.id, stopReason: "stop",
	content: [{ type: "text", text }], usage: { totalTokens: 10 }, timestamp: Date.now(),
});

function fixture(mode = "tui", session = SessionManager.inMemory()) {
	const events = {}, commands = {}, requests = [], usage = [];
	const user = session.appendMessage({ role: "user", content: "original wording", timestamp: Date.now() });
	session.appendContextEdit(user, { content: "ok diagnose it first" });
	session.appendMessage({ role: "toolResult", toolName: "read", content: [{ type: "text", text: "raw file" }] });
	session.appendMessage(response("The deadline is buried."));
	const keys = getKeybindings();
	const tui = { terminal: { rows: 25 }, requestRender() {} };
	const editor = new CustomEditor(tui, { borderColor: s => s, selectList: { selectedText: s => s } }, keys);
	editor.focused = true;
	const render = editor.render.bind(editor);
	editor.render = width => render(width - 2).map(line => `│${line}│`);
	const forwarded = [];
	const input = editor.handleInput.bind(editor);
	editor.handleInput = data => { forwarded.push(data); input(data); };
	const ctx = {
		model, mode, sessionManager: session, isIdle: () => true, hasPendingMessages: () => false,
		modelRegistry: { streamSimple(target, context, options) {
			const { promise, resolve } = Promise.withResolvers();
			requests.push({ target, context, options, resolve });
			return { result: () => promise };
		} },
		ui: {
			theme: { fg: (_, s) => s }, notify() {}, getEditorText: () => editor.getText(),
			getEditorComponent: () => () => editor,
			setEditorComponent(factory) {
				assert.equal(factory(tui, {}, {
					getKeys: id => keys.getKeys(id),
					matches: (data, id) => id === "app.interrupt" ? matchesKey(data, "escape") : keys.matches(data, id),
				}), editor);
			},
		},
	};
	const bus = new EventEmitter();
	predictions({
		events: bus,
		on: (name, fn) => { events[name] = fn; },
		registerCommand: (name, command) => { commands[name] = command; },
		appendUsage: record => usage.push(record),
		appendEntry: (name, value) => session.appendCustomEntry(name, value),
	});
	const emit = (name, fields = {}) => events[name]?.({ type: name, ...fields }, ctx);
	emit("session_start");
	emit("resources_discover");
	const run = async (source = "interactive", aborted = false) => {
		emit("input", { source });
		emit("agent_start");
		emit("agent_settled", { aborted });
		await setImmediate();
	};
	const finish = async suggestion => {
		requests.at(-1).resolve(response(JSON.stringify({ suggestion })));
		await setImmediate();
	};
	const custom = type => session.getEntries().filter(e => e.type === "custom" && e.customType === type).map(e => e.data);
	const outcomes = () => custom("side-call-outcome").map(e => e.outcome);
	return { ctx, session, editor, forwarded, requests, usage, bus, emit, run, finish, custom, outcomes, command: args => commands.predictions.handler(args, ctx) };
}

test("an unrelated background entry does not discard a prediction; Tab only inserts the draft", async () => {
	const f = fixture();
	await f.run();
	const [{ target, context, options }] = f.requests;
	assert.equal(target, model);
	assert.equal(options.cacheRetention, "none");
	assert.equal("maxTokens" in options, false);
	assert.equal("sessionId" in options, false);
	assert.equal(context.messages.length, 1);
	assert.match(context.messages[0].content, /ok diagnose it first/);
	assert.doesNotMatch(context.messages[0].content, /original wording|raw file/);
	f.session.appendCustomEntry("traceline-summary-usage", { tokens: 15 });
	await f.finish("ok rewrite it now 📝");
	const [call] = f.custom("side-call");
	assert.equal(call.kind, "composer_prediction");
	assert.equal(call.response, JSON.stringify({ suggestion: "ok rewrite it now 📝" }));
	const before = f.session.getLeafId();
	const row = f.editor.render(48)[1];
	assert.match(row, /ok rewrite it now 📝  \[Tab\]/);
	assert.ok(row.includes(CURSOR_MARKER + renderFakeCursor(" ")));
	assert.equal(visibleWidth(row), 48);
	assert.equal(f.editor.getText(), "");
	assert.equal(f.usage[0].kind, "composer_prediction");
	f.editor.handleInput("\t");
	assert.equal(f.editor.getText(), "ok rewrite it now 📝");
	assert.deepEqual(f.forwarded, []);
	assert.equal(f.session.getEntry(f.session.getLeafId()).parentId, before);
	assert.deepEqual(f.outcomes(), ["accepted"]);
	f.emit("input", { source: "interactive" });
	assert.deepEqual(f.outcomes(), ["accepted"]);
	assert.equal(f.requests.length, 1);
});

test("a narrow HUD keeps both borders and inserts the entire draft, not the ellipsis", async () => {
	const f = fixture();
	await f.run();
	const prompt = "我想看看修改后的版本 📝";
	await f.finish(prompt);
	for (let width = 5; width < 55; width++) {
		const line = f.editor.render(width)[1];
		assert.equal(visibleWidth(line), width);
		assert.ok(line.startsWith("│") && line.endsWith("│"));
	}
	assert.match(f.editor.render(20)[1], /….*\[Tab\]/);
	f.editor.handleInput("\t");
	assert.equal(f.editor.getText(), prompt);
});

test("typing and accepting with Tab hide the same suggestion until the draft is cleared", async () => {
	const f = fixture();
	await f.run();
	await f.finish("try again");
	const preview = f.editor.render(50);
	assert.match(preview.join(""), /try again  \[Tab\]/);
	for (const [key, draft] of [["x", "x"], ["\t", "try again"]]) {
		f.editor.handleInput(key);
		assert.equal(f.editor.getText(), draft);
		assert.doesNotMatch(f.editor.render(50).join(""), /\[Tab\]/);
		f.editor.handleInput("\x15"); // Ctrl+U
		assert.equal(f.editor.getText(), "");
		assert.deepEqual(f.editor.render(50), preview);
	}
	assert.equal(f.requests.length, 1);
	assert.equal(f.usage.length, 1);
});

test("focus changes and Escape preserve the suggestion; Escape still reaches Pi", async () => {
	const f = fixture();
	await f.run();
	await f.finish("try again");
	const preview = f.editor.render(50);
	f.editor.handleInput("\x1b[O"); // Terminal focus out
	f.editor.focused = false;
	assert.doesNotMatch(f.editor.render(50).join(""), /try again/);
	f.editor.focused = true;
	f.editor.handleInput("\x1b[I"); // Terminal focus in
	assert.deepEqual(f.editor.render(50), preview);
	// Escape, or Escape twice to open the history, must not cost the suggestion.
	f.editor.handleInput("\x1b");
	f.editor.handleInput("\x1b");
	assert.deepEqual(f.forwarded, ["\x1b[O", "\x1b[I", "\x1b", "\x1b"]);
	assert.deepEqual(f.editor.render(50), preview);
	f.editor.handleInput("x");
	assert.doesNotMatch(f.editor.render(50).join(""), /try again/);
	f.editor.handleInput("\x7f");
	assert.deepEqual(f.editor.render(50), preview);
	await f.run();
	await f.finish("new idea");
	assert.match(f.editor.render(50).join(""), /new idea/);
});

test("a prediction that arrives while typing waits for an empty editor and expires on send", async () => {
	const f = fixture();
	await f.run();
	f.editor.handleInput("x");
	await f.finish("try again");
	assert.equal(f.editor.getText(), "x");
	assert.doesNotMatch(f.editor.render(50).join(""), /try again/);
	f.editor.handleInput("\x7f");
	assert.match(f.editor.render(50).join(""), /try again  \[Tab\]/);
	assert.equal(f.requests.length, 1);
	f.emit("input", { source: "interactive" });
	assert.doesNotMatch(f.editor.render(50).join(""), /try again/);
});

test("Escape closes autocomplete without dismissing a hidden suggestion", async () => {
	const f = fixture();
	f.editor.setAutocompleteProvider({
		getSuggestions: () => ({ prefix: "", items: ["one", "two"].map(value => ({ value, label: value })) }),
	});
	await f.run();
	f.editor.handleInput("\t");
	await f.finish("try again");
	assert.equal(f.editor.isShowingAutocomplete(), true);
	assert.doesNotMatch(f.editor.render(50).join(""), /try again/);
	f.editor.handleInput("\x1b");
	assert.equal(f.editor.isShowingAutocomplete(), false);
	assert.match(f.editor.render(50).join(""), /try again  \[Tab\]/);
	assert.deepEqual(f.forwarded, ["\t", "\x1b"]);
});

test("late responses cannot cross a submission, turn, branch, model or session change", async () => {
	for (const event of ["input", "agent_start", "session_before_tree", "session_before_compact", "model_select", "session_shutdown"]) {
		const f = fixture();
		await f.run();
		f.emit(event);
		assert.equal(f.requests[0].options.signal.aborted, true, event);
		await f.finish("stale suggestion");
		// A late response may still have cost tokens. Never put it on another branch or in a new session.
		assert.equal(f.usage.length, event === "session_before_tree" || event === "session_shutdown" ? 0 : 1, event);
		assert.deepEqual(f.outcomes(), []);
		assert.doesNotMatch(f.editor.render(50).join(""), /stale suggestion/);
	}
});

test("only a completed interactive turn with a free editor triggers a request", async () => {
	for (const mode of ["print", "rpc", "json"]) {
		const f = fixture(mode);
		await f.run();
		assert.equal(f.requests.length, 0);
	}
	const f = fixture();
	await f.run("extension");
	await f.run("interactive", true);
	f.editor.setText("already typing");
	await f.run();
	f.editor.setText("");
	f.ctx.hasPendingMessages = () => true;
	await f.run();
	f.ctx.hasPendingMessages = () => false;
	await f.command("off");
	await f.run();
	assert.equal(f.requests.length, 0);
	const reloaded = fixture("tui", f.session);
	await reloaded.run();
	assert.equal(reloaded.requests.length, 0);
	await f.command("on");
	await f.run();
	assert.equal(f.requests.length, 1);
	await f.finish(null);
	assert.doesNotMatch(f.editor.render(50).join(""), /Tab/);
});

test("an invalid reply or command never becomes a draft", async () => {
	for (const raw of ["not JSON", ...["!date", "/new", "a\nb", "\u001b[2J", 42].map(suggestion => JSON.stringify({ suggestion }))]) {
		const f = fixture();
		await f.run();
		f.requests[0].resolve(response(raw));
		await setImmediate();
		assert.doesNotMatch(f.editor.render(50).join(""), /Tab/);
		f.editor.handleInput("\t");
		assert.deepEqual(f.forwarded, ["\t"]);
	}
});

test("each shown suggestion records one outcome; one that never appeared is not ignored", async () => {
	const f = fixture();
	await f.run();
	await f.finish("try again");
	f.editor.render(50);
	f.editor.handleInput("\t");
	f.editor.setText("");
	f.emit("input", { source: "interactive" });
	await f.run();
	await f.finish("next step");
	f.editor.render(50);
	f.emit("input", { source: "interactive" });
	await f.run();
	f.editor.handleInput("x");
	await f.finish("hidden while typing");
	f.editor.render(50);
	f.emit("input", { source: "interactive" });
	assert.deepEqual(f.outcomes(), ["accepted", "ignored"]);
	assert.equal(f.custom("side-call").length, 3);
	const ids = f.session.getEntries().filter(e => e.customType === "side-call").map(e => e.id);
	assert.deepEqual(f.custom("side-call-outcome").map(e => e.sideCallId), ids.slice(0, 2));
});

test("a deleted queued row cannot make identical automated input eligible", async () => {
	for (const queued of [false, true]) {
		const f = fixture();
		f.emit("input", { source: "interactive", text: "same", streamingBehavior: "followUp" });
		// Removed before delivery. The extension then submits the same text directly or via the queue.
		f.emit("input", { source: "extension", text: "same" });
		if (queued) f.bus.emit("pi-queue-steer:delivery", { id: "follow-up-2", source: "extension" });
		f.emit("agent_start");
		f.emit("agent_settled", { aborted: false });
		await setImmediate();
		assert.equal(f.requests.length, 0);
	}
});

test("edited queued follow-ups get one suggestion after the last one, and autonomous prompts none", async () => {
	const f = fixture();
	// pi-queue-steer takes the human's queued rows and re-sends each as extension input.
	f.emit("input", { source: "interactive" });
	f.emit("agent_start");
	f.emit("input", { source: "interactive", text: "first", streamingBehavior: "followUp" });
	f.emit("input", { source: "interactive", text: "second", streamingBehavior: "followUp" });
	f.emit("input", { source: "extension", text: "first", streamingBehavior: "followUp" });
	f.bus.emit("pi-queue-steer:delivery", { id: "follow-up-1", source: "interactive" });
	f.emit("agent_settled", { aborted: false });
	// A row sent from agent_settled starts after the settled handlers return.
	f.emit("input", { source: "extension", text: "edited second" });
	f.bus.emit("pi-queue-steer:delivery", { id: "follow-up-2", source: "interactive" });
	await setImmediate();
	f.emit("agent_start");
	assert.equal(f.requests.length, 0);
	f.emit("agent_settled", { aborted: false });
	await setImmediate();
	assert.equal(f.requests.length, 1);
	await f.finish("thanks");
	f.emit("input", { source: "extension", text: "wake up and check CI" });
	f.emit("agent_start");
	f.emit("agent_settled", { aborted: false });
	await setImmediate();
	f.emit("input", { source: "extension", text: "second" });
	f.emit("agent_start");
	f.emit("agent_settled", { aborted: false });
	await setImmediate();
	assert.equal(f.requests.length, 1);
});
