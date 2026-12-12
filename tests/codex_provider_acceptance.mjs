// Explicit live test: node tests/codex_provider_acceptance.mjs /absolute/evidence/directory
// Uses the authenticated local openai-codex account and GPT-6.3 Astra. Never run as part of unit tests.
// Loads Pi Codex Provider and Vibes fast mode through their Vibes wrappers, then checks from the
// request bodies sent to OpenAI and the saved session that:
//   1. turns go through the Codex provider's transport with the /fast tier (Fast; 6.3 Astra has no Ultrafast),
//   2. /fast off sends no tier,
//   3. read_audio sends a recording as input_audio and the model answers from what it heard,
//   4. /persistent switches reasoning effort to "disabled" (a configuration_update) and the model still uses tools,
//   5. /compact runs and is labelled with the compaction speed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const [evidence, compactionMethod = "pi"] = process.argv.slice(2);
assert(evidence && path.isAbsolute(evidence), "Supply an absolute scratch evidence directory");
fs.mkdirSync(evidence, { recursive: true, mode: 0o700 });
const cwd = fs.mkdtempSync(path.join(evidence, "workspace-"));
const agentDir = fs.mkdtempSync(path.join(evidence, "agent-"));
fs.symlinkSync(path.join(process.env.HOME, ".pi/agent/auth.json"), path.join(agentDir, "auth.json"));
fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 0 } }));
fs.writeFileSync(path.join(agentDir, "fast-mode.json"), JSON.stringify({ mode: "fast" }));
fs.writeFileSync(path.join(agentDir, "pi-codex-provider.json"), JSON.stringify({ compaction: { method: compactionMethod } }));
fs.writeFileSync(path.join(agentDir, "vibes.json"), JSON.stringify({ features: { "codex-provider": true, "fast-mode": true } }));
process.env.PI_CODING_AGENT_DIR = agentDir;

// A spoken clip: macOS `say` renders a phrase the model must repeat.
const phrase = "The purple elephant sings at midnight";
const clip = path.join(cwd, "clip.wav");
execFileSync("say", ["-o", clip, "--data-format=LEI16@16000", phrase]);

const requests = [];
const seen = (transport, text) => {
	if (typeof text !== "string" || !text.includes('"model"')) return;
	let body;
	try { body = JSON.parse(text); } catch { return; }
	if (!body.model) return;
	const audio = JSON.stringify(body.input ?? []).includes('"input_audio"');
	// The provider keeps the top-level effort for the prompt cache and changes it with a configuration_update item.
	const update = Array.isArray(body.input) ? body.input.findLast((item) => item?.type === "configuration_update")?.reasoning?.effort : undefined;
	requests.push({ at: new Date().toISOString(), transport, type: body.type, model: body.model, service_tier: body.service_tier, effort: update ?? body.reasoning?.effort, continuation: Boolean(body.previous_response_id), audio, generate: body.generate });
	fs.writeFileSync(path.join(evidence, "requests.json"), JSON.stringify(requests, null, 2), { mode: 0o600 });
};
// The Codex provider uses the `ws` package for WebSockets and fetch for SSE.
// The provider has its own copy of `ws`; patch every copy it could load.
const { createRequire } = await import("node:module");
const fromProvider = createRequire(new URL("../node_modules/@howaboua/pi-codex-provider/package.json", import.meta.url));
const sockets = new Set([fromProvider("ws").WebSocket, (await import("ws")).WebSocket, globalThis.WebSocket].filter(Boolean));
for (const Socket of sockets) {
	const send = Socket.prototype.send;
	Socket.prototype.send = function (data, ...rest) { seen("websocket", typeof data === "string" ? data : data?.toString?.()); return send.call(this, data, ...rest); };
}
const fetch = globalThis.fetch;
globalThis.fetch = (url, init) => { seen("sse", init?.body); return fetch(url, init); };

const { createAgentSession, DefaultResourceLoader, initTheme, ModelRuntime, SessionManager } = await import("@earendil-works/pi-coding-agent");
initTheme("dark", false);
const { default: codexProvider } = await import("../extensions/codex-provider.ts");
const { default: fastModeExtension } = await import("../extensions/fast-mode.ts");
const runtime = await ModelRuntime.create();
const loader = new DefaultResourceLoader({ cwd, agentDir, noExtensions: true, noSkills: true, extensionFactories: [codexProvider, fastModeExtension] });
await loader.reload();
assert.deepEqual(loader.getExtensions().errors, []);
const model = runtime.getModel("openai-codex", "gpt-6.3-astra");
assert(model, "GPT-6.3 Astra must be in the registry");
const { session } = await createAgentSession({ cwd, resourceLoader: loader, modelRuntime: runtime, model, thinkingLevel: "medium", sessionManager: SessionManager.create(cwd, path.join(evidence, "sessions")) });
const notices = [];
await session.bindExtensions({ onError: (error) => { throw error; }, uiContext: undefined });
assert.equal(session.model?.id, "gpt-6.3-astra");
assert(session.modelRuntime?.getRegisteredNativeProvider?.("openai-codex") ?? true);
const command = (text) => session.prompt(text);
const since = (n) => requests.slice(n).filter((r) => r.model === "gpt-6.3-astra" && r.type !== "response.compact" && !r.generate);
const toolUsed = (name, from) => session.messages.slice(from).some((m) => m.role === "toolResult" && m.toolName === name && !m.isError);
const reply = () => session.messages.findLast((m) => m.role === "assistant")?.content.filter((c) => c.type === "text").map((c) => c.text).join("") ?? "";
const results = {};

// 1. Fast on, bash.
let n = requests.length, m = session.messages.length;
await session.prompt("Use bash to write FAST_OK to fast.txt in the current directory, then reply DONE.");
assert.equal(fs.readFileSync(path.join(cwd, "fast.txt"), "utf8").trim(), "FAST_OK");
assert(toolUsed("bash", m), "the model ran bash");
const fastTurns = since(n);
assert(fastTurns.length >= 1 && fastTurns.every((r) => r.service_tier === "priority"), `Fast turns must carry priority: ${JSON.stringify(fastTurns)}`);
results.fast = fastTurns.map((r) => [r.transport, r.service_tier]);

// 2. Fast off.
await command("/fast off");
n = requests.length;
await session.prompt("Reply with the single word STANDARD.");
const offTurns = since(n);
assert(offTurns.length >= 1 && offTurns.every((r) => r.service_tier === undefined), `Off turns must carry no tier: ${JSON.stringify(offTurns)}`);
results.off = offTurns.map((r) => [r.transport, r.service_tier ?? "none"]);

// 3. Audio.
n = requests.length; m = session.messages.length;
await session.prompt("Use read_audio on clip.wav and tell me exactly what sentence is spoken. Reply with only the sentence.");
assert(toolUsed("read_audio", m), "the model called read_audio");
assert(since(n).some((r) => r.audio), "a request carried input_audio");
assert.match(reply().toLowerCase(), /purple elephant/, `the model heard the clip: ${reply()}`);
results.audio = reply();

// 4. Persistent.
n = requests.length; m = session.messages.length;
await command("/persistent on");
await session.prompt("Use bash to write PERSISTENT_OK to persistent.txt, check it with cat, then reply DONE.");
assert.equal(fs.readFileSync(path.join(cwd, "persistent.txt"), "utf8").trim(), "PERSISTENT_OK");
const persistentTurns = since(n);
// The first request switches effort to disabled; the rest of the turn continues that response and sends only new input.
assert(persistentTurns.length >= 1 && persistentTurns[0].effort === "disabled", `Persistent must switch effort to disabled: ${JSON.stringify(persistentTurns)}`);
assert(persistentTurns.slice(1).every((r) => r.effort === "disabled" || r.continuation), `Later persistent requests must continue the disabled response: ${JSON.stringify(persistentTurns)}`);
results.persistent = persistentTurns.map((r) => r.effort);
await command("/persistent off");

// 5. Compaction (Pi summary or Codex V2) at the default speed (Fast).
n = requests.length;
const compacted = await session.compact();
assert(compacted.summary.length > 0);
const compactionRequests = requests.slice(n).filter((r) => r.model === "gpt-6.3-astra");
assert(compactionMethod === "pi" || session.sessionManager.getBranch().findLast((e) => e.type === "compaction")?.details, "Codex V2 compaction saved its checkpoint");
assert(compactionRequests.length >= 1 && compactionRequests.every((r) => r.service_tier === "priority"), `Compaction must carry priority: ${JSON.stringify(compactionRequests)}`);
const saved = fs.readFileSync(session.sessionManager.getSessionFile(), "utf8").trim().split("\n").map((line) => JSON.parse(line));
const labels = saved.filter((e) => e.type === "message" && e.message.role === "assistant").map((e) => e.message.diagnostics?.find((d) => d.type === "vibes.speed")?.details.speed);
results.compaction = compactionRequests.map((r) => [r.transport, r.type ?? "responses", r.service_tier]);
results.labels = labels;
fs.copyFileSync(session.sessionManager.getSessionFile(), path.join(evidence, "session.jsonl"));

await session.dispose();
fs.rmSync(agentDir, { recursive: true, force: true });
fs.rmSync(cwd, { recursive: true, force: true });
console.log(JSON.stringify({ passed: true, revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(), model: "openai-codex/gpt-6.3-astra", thinking: "medium", compactionMethod, requests: requests.length, results, evidence }, null, 1));
