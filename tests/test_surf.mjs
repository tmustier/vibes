// Load the real wrapper and bundled extension without starting a browser or running tools.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import surf from "../extensions/surf.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "vibes-surf-wrapper-"));
const previousAgent = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = scratch;
try {
	const handlers = new Map();
	await surf({
		exec: async () => ({ code: 0, stdout: scratch }),
		on: (name, handler) => handlers.set(name, handler),
		registerTool: () => {},
	});
	const result = handlers.get("tool_result");
	const sessionStart = handlers.get("session_start");
	assert.equal(typeof result, "function");
	const event = (text, toolName = "bash", input = { command: "surf js 'return 1'" }) =>
		({ toolName, input, content: [{ type: "text", text }], structuredContent: { kept: true } });
	const notes = (output) => (output ? output.content.slice(1).map((part) => part.text) : []);

	// The first Surf result in a session points at the pinned version's traps, once.
	const traps = (texts) => texts.filter((text) => text.includes("docs/surf-traps.md"));
	assert.equal(traps(notes(result(event("OK", "grep", { pattern: "surf " })))).length, 0, "Traps note on a non-Surf tool");
	const first = result(event("OK"));
	assert.equal(traps(notes(first)).length, 1, "Missing traps note on the first Surf result");
	assert(fs.existsSync(traps(notes(first))[0].match(/read (\S+surf-traps\.md)/)[1]), "Traps note names a missing file");
	assert.equal(result(event("OK")), undefined, "Traps note repeated in the same session");
	sessionStart();
	assert.equal(traps(notes(result(event("OK", "surf_read", {})))).length, 1, "Missing traps note after a new session");

	for (const text of [
		"extension_identity_missing",
		"Unknown tool: session.ensure",
		"surf: version mismatch (cli 2.26.0, host 2.26.0, extension 2.25.0). Run `surf update`.",
	]) {
		const input = event(text);
		const output = result(input);
		assert(output, `Missing extension reload guidance for ${text}`);
		assert.deepEqual(output.content[0], input.content[0]);
		assert.equal(output.structuredContent, input.structuredContent);
		assert.match(output.content[1].text, /chrome:\/\/extensions/);
	}
	for (const text of [
		"OK",
		"Unknown tool: reload",
		"surf: version mismatch (cli 2.26.0, host 2.25.0, extension 2.26.0). Run `surf update`.",
		"surf: version mismatch (cli 2.26.0, host 2.25.0, extension unknown). Run `surf update`.",
	]) assert(!notes(result(event(text))).some((note) => note.includes("chrome://extensions")), `Not a confirmed extension mismatch: ${text}`);
	const skew = "surf: version mismatch (cli 2.26.0, host 2.26.0, extension 2.25.0). Run `surf update`.";
	assert(result(event(skew, "surf_read", {})), "Missing reload guidance for a Surf tool result");
	assert(result(event(skew, "bash", { command: "cd /tmp && surf page.read" })), "Missing reload guidance for a shell surf command");
	for (const [toolName, input] of [
		["read", { path: "extensions/surf.ts" }],
		["bash", { command: "grep -n mismatch extensions/surf.ts" }],
		["codemode", { code: "await read('docs/existing-setups.md')" }],
	]) assert.equal(result(event(skew, toolName, input)), undefined, `Not a Surf command: ${toolName}`);

	// Upstream errors with a known workaround get it appended.
	for (const [text, hint] of [
		["Error: t is not iterable [browser_error]", /surf do 'type "42"'/],
		["Error: t.includes is not a function [browser_error]", /surf do 'key "5"'/],
		["Error: Unknown tool: reload", /surf tab\.reload/],
	]) assert(notes(result(event(text))).some((note) => hint.test(note)), `Missing workaround for ${text}`);
	console.log("ok: Surf results get reload guidance, workarounds and a once-per-session traps note; non-Surf tools do not");
} finally {
	if (previousAgent === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = previousAgent;
	fs.rmSync(scratch, { recursive: true, force: true });
}
