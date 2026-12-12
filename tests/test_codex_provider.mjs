import assert from "node:assert/strict";
import test from "node:test";

const { persistentSelected, registerPersistentMenu, supportsPersistent } = await import("../extensions/codex-provider.ts");

const astra = { provider: "openai-codex", api: "openai-codex-responses", id: "gpt-6.3-astra", compat: { supportsMidConvoEffort: true } };
const sol = { ...astra, id: "gpt-6.1-sol" };

/** A session whose `/persistent` command writes the entry the real provider writes. */
function harness(model = astra, { command = true, idle = true } = {}) {
	const entries = [];
	const handlers = new Map();
	const bus = new Map();
	const sent = [];
	let menu;
	const sessionManager = { getBranch: () => entries, getSessionId: () => "s1", getLeafId: () => String(entries.length) };
	const ctx = { get model() { return model; }, sessionManager, isIdle: () => idle };
	registerPersistentMenu({
		on: (name, handler) => handlers.set(name, handler),
		events: { on: (name, handler) => bus.set(name, handler), emit: (_name, data) => { menu = data; } },
		getCommands: () => command ? [{ name: "persistent", source: "extension" }] : [],
		sendUserMessage: (text, options) => {
			sent.push([text, options]);
			// Pi dispatches the command on a later tick.
			setTimeout(() => entries.push({ type: "custom", customType: "codex-persistent", data: { protocol: 1, sessionId: "s1", enabled: text.endsWith(" on") } }), 5);
		},
	});
	handlers.get("session_start")({}, ctx);
	return { menu: () => menu, sent, entries, handlers, ctx, setModel: (next) => { model = next; handlers.get("model_select")({}, ctx); } };
}

test("persistent is offered in the thinking list only on the model that supports it", () => {
	assert.equal(supportsPersistent(astra), true);
	assert.equal(supportsPersistent(sol), false);
	assert.equal(supportsPersistent({ ...astra, api: "openai-responses" }), false);
	assert.equal(supportsPersistent({ ...astra, compat: {} }), false);

	const session = harness();
	assert.equal(session.menu().extend, "thinking");
	assert.deepEqual(session.menu().items().map((item) => item.value), ["persistent"]);
	assert.equal(session.menu().current(), undefined);
	session.setModel(sol);
	assert.deepEqual(session.menu().items(), []);
	// With no /persistent command the text would be sent to the model, so the row is not offered.
	assert.deepEqual(harness(astra, { command: false }).menu().items(), []);
});

test("picking persistent runs /persistent on, and picking a level waits for /persistent off", async () => {
	const session = harness();
	await session.menu().onSelect("persistent");
	assert.deepEqual(session.sent, [["/persistent on", { expandPromptTemplates: true }]]);
	assert.equal(persistentSelected(session.ctx), true);
	assert.equal(session.menu().current(), "persistent");

	await session.menu().onDeselect();
	assert.deepEqual(session.sent.at(-1), ["/persistent off", { expandPromptTemplates: true }]);
	// Off before the caller goes on to set a thinking level.
	assert.equal(session.menu().current(), undefined);
});

test("persistent selected on a model that pauses it is not shown as the current mode", async () => {
	const session = harness();
	await session.menu().onSelect("persistent");
	session.setModel(sol);
	assert.equal(session.menu().current(), undefined);
	session.setModel(astra);
	assert.equal(session.menu().current(), "persistent");
});

test("a change is refused while a turn is running, as /persistent refuses it", async () => {
	const session = harness(astra, { idle: false });
	await assert.rejects(session.menu().onSelect("persistent"), /Stop the current turn/);
	assert.deepEqual(session.sent, []);
});

test("a fork does not inherit the original session's choice", () => {
	const entry = { type: "custom", customType: "codex-persistent", data: { protocol: 1, sessionId: "original", enabled: true } };
	assert.equal(persistentSelected({ sessionManager: { getBranch: () => [entry], getSessionId: () => "fork" } }), false);
	assert.equal(persistentSelected({ sessionManager: { getBranch: () => [entry], getSessionId: () => "original" } }), true);
});
