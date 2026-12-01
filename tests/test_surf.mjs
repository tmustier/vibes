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
	assert.equal(typeof result, "function");
	const event = (text) => ({ content: [{ type: "text", text }], structuredContent: { kept: true } });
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
	]) assert.equal(result(event(text)), undefined, `Not a confirmed extension mismatch: ${text}`);
	console.log("ok: Surf extension-version skew gets reload guidance; host-only skew and unknown versions do not");
} finally {
	if (previousAgent === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = previousAgent;
	fs.rmSync(scratch, { recursive: true, force: true });
}
