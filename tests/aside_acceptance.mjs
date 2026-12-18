// Explicit live test: npx jiti tests/aside_acceptance.mjs /absolute/scratch/evidence [provider/model]
// Runs a real agent on a real model, sends a message while a slow tool runs, and checks that the
// aside reply arrives during the tool, reads the main conversation's cache without writing any,
// reaches the working agent with the message, that a follow-up sent during the same tool knows the
// earlier message, and that a message delivered first is not answered. Then it checks the note's
// wording on the working agent: an out-of-date reply is left alone, and a wrong one is corrected.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Type } from "typebox";
import { createAgentSession, DefaultResourceLoader, getAgentDir, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createAside, NOTE_OPEN, noteFor } from "../lib/aside.ts";

const evidence = process.argv[2];
const reference = process.argv[3] ?? "claude-code/claude-opus-5-5";
assert(evidence && path.isAbsolute(evidence), "Supply an absolute scratch evidence directory");
fs.mkdirSync(evidence, { recursive: true, mode: 0o700 });
const cwd = fs.mkdtempSync(path.join(evidence, "workspace-"));
const events = [];
const record = (event) => { events.push({ at: Date.now(), ...event }); fs.writeFileSync(path.join(evidence, "events.json"), JSON.stringify(events, null, 2), { mode: 0o600 }); };

// Only this checkout's Claude Code provider, so the test does not depend on personal packages.
const root = path.resolve(import.meta.dirname, "..");
const settingsManager = SettingsManager.inMemory({ ...SettingsManager.create(cwd, getAgentDir()).getSettings(),
	packages: [{ source: root, extensions: ["extensions/claude-code.ts", "extensions/codex-provider.ts"], skills: [], prompts: [], themes: [] }],
});
const SLOW_MS = 40_000; // agent-default (not a user rule): 2026-12-17. Long enough for a reply to arrive mid-tool.
let session;
const loader = new DefaultResourceLoader({ cwd, agentDir: getAgentDir(), settingsManager, extensionFactories: [
	createAside((event) => record({ ...event, type: `aside_${event.type}` })),
	(pi) => {
		pi.on("message_end", (event) => {
			const m = event.message;
			if (m.role === "assistant") record({ type: "main_response", stopReason: m.stopReason, usage: { input: m.usage.input, cacheRead: m.usage.cacheRead, cacheWrite: m.usage.cacheWrite, output: m.usage.output }, text: m.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").slice(0, 600) });
			if (m.role === "user") record({ type: "user_message", text: typeof m.content === "string" ? m.content : m.content.map((b) => b.text ?? "").join("\n") });
		});
		pi.registerTool({ name: "slow_build", label: "Slow build", description: "Run the synthetic build. Takes a while.",
			parameters: Type.Object({}),
			async execute() {
				record({ type: "slow_build_start" });
				setTimeout(() => {
					record({ type: "steer_sent", text: "how's it going? also, make result.txt say GREEN instead of BLUE" });
					void session.steer("how's it going? also, make result.txt say GREEN instead of BLUE", undefined, { source: "interactive" });
				}, 1500);
				// Answerable only from the earlier message, which the working agent has not received yet.
				setTimeout(() => {
					record({ type: "steer_sent", text: "what will result.txt say when you're done?" });
					void session.steer("what will result.txt say when you're done?", undefined, { source: "interactive" });
				}, 12_000);
				await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
				record({ type: "slow_build_end" });
				return { content: [{ type: "text", text: "Build finished: 12 targets built, 0 failures." }], details: {} };
			},
		});
		pi.registerTool({ name: "quick_check", label: "Quick check", description: "Run the synthetic lint check. Returns at once.",
			parameters: Type.Object({}),
			async execute() {
				record({ type: "steer_sent", text: "does the lint check cover tests too?" });
				void session.steer("does the lint check cover tests too?", undefined, { source: "interactive" });
				return { content: [{ type: "text", text: "Lint passed." }], details: {} };
			},
		});
	},
] });
await loader.reload();
assert.deepEqual(loader.getExtensions().errors, []);
const runtime = await ModelRuntime.create();
const slash = reference.indexOf("/");
const created = await createAgentSession({ cwd, resourceLoader: loader, settingsManager, modelRuntime: runtime, thinkingLevel: "medium", sessionManager: SessionManager.create(cwd, path.join(evidence, "sessions")) });
session = created.session;
await session.bindExtensions({ onError: (error) => record({ type: "extension_error", message: String(error.error ?? error.message ?? JSON.stringify(error)).slice(0, 500), path: error.extensionPath, event: error.event }) });
// Extension providers (Claude Code) register only once extensions are bound.
const model = runtime.getModel(reference.slice(0, slash), reference.slice(slash + 1));
assert(model, `model ${reference} not found`);
await session.setModel(model);
await session.setThinkingLevel?.("medium");
record({ type: "model", provider: model.provider, model: model.id, revision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim() });
session.subscribe((event) => { if (event.type === "tool_execution_start") record({ type: "tool", name: event.toolName }); });

const prompt = `Work only in ${cwd}. This is a synthetic acceptance test. First write result.txt containing exactly BLUE. Then call slow_build once. Then call quick_check once. Then reply with one line saying what result.txt contains.`;
fs.writeFileSync(path.join(evidence, "prompt.txt"), prompt);
try {
	await session.prompt(prompt);
	await session.waitForIdle();
} finally { await session.abort(); session.dispose(); }

const find = (type, text) => events.filter((e) => e.type === type && (!text || e.text?.startsWith(text)));
const [replied] = find("aside_replied", "how's it going");
assert(replied, "the mid-tool message got an aside reply");
const [buildEnd] = find("slow_build_end");
assert(replied.at < buildEnd.at, "the reply arrived while the tool was still running");
assert.equal(replied.usage.cacheWrite, 0, "the aside wrote nothing to the prompt cache");
assert(replied.usage.cacheRead > 0, "the aside read the main conversation's cache");
assert(find("aside_delivered", "how's it going").some((e) => e.withReply), "the reply went to the working agent with the message");
const delivered = find("user_message", "how's it going")[0];
assert(delivered?.text.includes(NOTE_OPEN), "the delivered message carries the note");
assert(find("aside_cancelled", "does the lint").length === 1, "a message delivered before its reply was ready is not answered");
assert.equal(fs.readFileSync(path.join(cwd, "result.txt"), "utf8").trim(), "GREEN", "the working agent acted on the request");
const [followUp] = find("aside_replied", "what will result.txt");
assert(followUp, "the follow-up got an aside reply");
assert(followUp.at < buildEnd.at, "the follow-up reply arrived while the tool was still running");
assert.match(followUp.reply, /GREEN/, "the follow-up reply knew the earlier message");
assert.equal(followUp.usage.cacheWrite, 0, "the follow-up wrote nothing to the prompt cache");

// The note on the working agent, with a fixed conversation and a fixed reply.
const tools = [{ name: "slow_build", description: "Run the build.", parameters: Type.Object({ port: Type.Optional(Type.Number()) }) }];
const working = (asked, reply) => runtime.completeSimple(model, { systemPrompt: "You are a coding agent.", tools, messages: [
	{ role: "user", content: [{ type: "text", text: "Run the build on port 8080, then tell me whether it passed." }], timestamp: 1 },
	{ role: "assistant", content: [{ type: "toolCall", id: "toolu_01", name: "slow_build", arguments: { port: 8080 } }], api: model.api, provider: model.provider, model: model.id, stopReason: "toolUse", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: 2 },
	{ role: "toolResult", toolCallId: "toolu_01", toolName: "slow_build", content: [{ type: "text", text: "Build finished on port 8080: 12 targets built, 0 failures." }], isError: false, timestamp: 3 },
	{ role: "user", content: [{ type: "text", text: asked }, { type: "text", text: noteFor(reply) }], timestamp: 4 },
] }, { reasoning: "medium" }).then((m) => m.content.filter((b) => b.type === "text").map((b) => b.text).join("\n"));
const outOfDate = await working("how's it going?", "The build is still running on port 8080. I'll tell you whether it passed when it finishes.");
const wrong = await working("which port is the build on?", "It's on port 3000.");
record({ type: "note_check", outOfDate, wrong });
assert.doesNotMatch(outOfDate, /correct|earlier (reply|message|answer)|I said|actually/i, "an out-of-date reply is not treated as wrong");
assert.match(wrong, /8080/, "a wrong reply is corrected");

const mainAfter = events.filter((e) => e.type === "main_response" && e.at > delivered.at);
record({ type: "passed", reply: replied.reply, latencyMs: replied.latencyMs, asideUsage: replied.usage, mainAfter: mainAfter.map((e) => e.usage) });
console.log(JSON.stringify({ passed: true, evidence, followUp: followUp.reply, followUpLatencyMs: followUp.latencyMs, followUpUsage: followUp.usage, outOfDate, wrong, reply: replied.reply, latencyMs: replied.latencyMs, asideUsage: replied.usage, mainUsage: events.filter((e) => e.type === "main_response").map((e) => e.usage), finalText: mainAfter.at(-1)?.text }, null, 2));
process.exit(0);
