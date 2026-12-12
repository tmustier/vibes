import assert from "node:assert/strict";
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
	predictions({
		on: (name, fn) => { events[name] = fn; },
		registerCommand: (name, command) => { commands[name] = command; },
		appendUsage: record => usage.push(record),
		appendEntry: (name, value) => session.appendCustomEntry(name, value),
	});
	const emit = (name, fields = {}) => events[name]?.({ type: name, ...fields }, ctx);
	emit("session_start");
	emit("resources_discover");
	const run = (source = "interactive", aborted = false) => {
		emit("input", { source });
		emit("agent_start");
		emit("agent_settled", { aborted });
	};
	const finish = async suggestion => {
		requests.at(-1).resolve(response(JSON.stringify({ suggestion })));
		await setImmediate();
	};
	return { ctx, session, editor, forwarded, requests, usage, emit, run, finish, command: args => commands.predictions.handler(args, ctx) };
}

test("an unrelated background entry does not discard a prediction; Tab only inserts the draft", async () => {
	const f = fixture();
	f.run();
	const [{ target, context, options }] = f.requests;
	assert.equal(target, model);
	assert.equal(options.disableContinuation, true);
	assert.equal(context.messages.length, 1);
	assert.match(context.messages[0].content, /ok diagnose it first/);
	assert.doesNotMatch(context.messages[0].content, /original wording|raw file/);
	f.session.appendCustomEntry("traceline-summary-usage", { tokens: 15 });
	const before = f.session.getLeafId();
	await f.finish("ok rewrite it now 📝");
	const row = f.editor.render(48)[1];
	assert.match(row, /ok rewrite it now 📝  \[Tab\]/);
	assert.ok(row.includes(CURSOR_MARKER + renderFakeCursor(" ")));
	assert.equal(visibleWidth(row), 48);
	assert.equal(f.editor.getText(), "");
	assert.equal(f.usage[0].kind, "composer_prediction");
	f.editor.handleInput("\t");
	assert.equal(f.editor.getText(), "ok rewrite it now 📝");
	assert.deepEqual(f.forwarded, []);
	assert.equal(f.session.getLeafId(), before);
	assert.equal(f.requests.length, 1);
});

test("a narrow HUD keeps both borders and inserts the entire draft, not the ellipsis", async () => {
	const f = fixture();
	f.run();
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
	f.run();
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

test("focus changes preserve the suggestion; Escape dismisses it for this reply only", async () => {
	const f = fixture();
	f.run();
	await f.finish("try again");
	const preview = f.editor.render(50);
	f.editor.handleInput("\x1b[O"); // Terminal focus out
	f.editor.focused = false;
	assert.doesNotMatch(f.editor.render(50).join(""), /try again/);
	f.editor.focused = true;
	f.editor.handleInput("\x1b[I"); // Terminal focus in
	assert.deepEqual(f.editor.render(50), preview);
	f.editor.handleInput("\x1b");
	assert.deepEqual(f.forwarded, ["\x1b[O", "\x1b[I"]);
	f.editor.handleInput("x");
	f.editor.handleInput("\x7f");
	assert.doesNotMatch(f.editor.render(50).join(""), /try again/);
	f.run();
	await f.finish("new idea");
	assert.match(f.editor.render(50).join(""), /new idea/);
});

test("a prediction that arrives while typing waits for an empty editor and expires on send", async () => {
	const f = fixture();
	f.run();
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
	f.run();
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
		f.run();
		f.emit(event);
		assert.equal(f.requests[0].options.signal.aborted, true, event);
		await f.finish("stale suggestion");
		assert.doesNotMatch(f.editor.render(50).join(""), /stale suggestion/);
	}
});

test("only a completed interactive turn with a free editor triggers a request", async () => {
	for (const mode of ["print", "rpc", "json"]) {
		const f = fixture(mode);
		f.run();
		assert.equal(f.requests.length, 0);
	}
	const f = fixture();
	f.run("extension");
	f.run("interactive", true);
	f.editor.setText("already typing");
	f.run();
	f.editor.setText("");
	f.ctx.hasPendingMessages = () => true;
	f.run();
	f.ctx.hasPendingMessages = () => false;
	await f.command("off");
	f.run();
	assert.equal(f.requests.length, 0);
	const reloaded = fixture("tui", f.session);
	reloaded.run();
	assert.equal(reloaded.requests.length, 0);
	await f.command("on");
	f.run();
	assert.equal(f.requests.length, 1);
	await f.finish(null);
	assert.doesNotMatch(f.editor.render(50).join(""), /Tab/);
});

test("an invalid reply or command never becomes a draft", async () => {
	for (const raw of ["not JSON", ...["!date", "/new", "a\nb", "\u001b[2J", 42].map(suggestion => JSON.stringify({ suggestion }))]) {
		const f = fixture();
		f.run();
		f.requests[0].resolve(response(raw));
		await setImmediate();
		assert.doesNotMatch(f.editor.render(50).join(""), /Tab/);
		f.editor.handleInput("\t");
		assert.deepEqual(f.forwarded, ["\t"]);
	}
});
