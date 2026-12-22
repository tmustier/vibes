// Live, uses quota. Run with argument pi, v2 or claude; add "manual" to compact with a plain /compact instead.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
const method = process.argv[2];
assert(["pi", "v2", "claude"].includes(method));
const manual = process.argv[3] === "manual";
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "bg-live-"));
const agentDir = fs.mkdtempSync(path.join(cwd, "agent-"));
fs.symlinkSync(path.join(os.homedir(), ".pi/agent/auth.json"), path.join(agentDir, "auth.json"));
process.env.PI_CODING_AGENT_DIR = agentDir;
const settings = (reserveTokens) =>
	fs.writeFileSync(
		path.join(agentDir, "settings.json"),
		JSON.stringify({ compaction: { reserveTokens, keepRecentTokens: 0 } }),
	);
settings(16384);
const claude = method === "claude";
if (!claude)
	fs.writeFileSync(path.join(agentDir, "pi-codex-provider.json"), JSON.stringify({ compaction: { method } }));
const { createAgentSession, DefaultResourceLoader, initTheme, SessionManager } =
	await import("@earendil-works/pi-coding-agent");
initTheme("dark", false);
const { registerBackground, prepareCopy } = await import("../extensions/background-compaction.ts");
let prepared,
	applied,
	count = 0,
	started,
	swapping;
const observe = (pi) => {
	registerBackground(pi, (...args) => {
		console.log("starting", args[0].model.id, args[0].getContextUsage());
		started = performance.now();
		prepared = prepareCopy(...args).then((result) => {
			console.log("preparation ms", Math.round(performance.now() - started));
			return result;
		});
		return prepared;
	});
	pi.on("turn_end", (_, ctx) => console.log("turn", ctx.getContextUsage()));
	pi.on("session_compact", (event) => {
		console.log("swap ms", Math.round(performance.now() - swapping));
		count++;
		applied = event;
		console.log("compaction", event.reason, event.compactionEntry.details?.strategy);
	});
};
const resourceLoader = new DefaultResourceLoader({
	cwd,
	agentDir,
	noExtensions: true,
	noSkills: true,
	extensionFactories: [observe],
	additionalExtensionPaths: (claude ? ["claude-code"] : ["codex-provider", "fast-mode"]).map((name) =>
		path.resolve(`extensions/${name}.ts`),
	),
});
await resourceLoader.reload();
assert.deepEqual(resourceLoader.getExtensions().errors, []);
const { session } = await createAgentSession({
	cwd,
	resourceLoader,
	sessionManager: SessionManager.create(cwd, path.join(cwd, "sessions")),
	thinkingLevel: "medium",
});
try {
	session.subscribe((event) => {
		if (event.type === "compaction_start") swapping = performance.now();
	});
	await session.bindExtensions({
		onError: (e) => {
			throw e;
		},
	});
	const listed = session.modelRuntime.getModel(
		...(claude ? ["claude-code", "claude-opus-5-6"] : ["openai-codex", "gpt-6.3-astra"]),
	);
	assert(listed);
	// A working model that a new process does not list yet, as every new Claude release is at first.
	const model = claude ? { ...listed, id: "claude-opus-5-5", name: "Claude Opus 5.5" } : listed;
	if (claude) assert.equal(session.modelRuntime.getModel(model.provider, model.id), undefined);
	await session.setModel(model);
	await session.setThinkingLevel("medium");
	const early = randomBytes(6).toString("hex"),
		late = randomBytes(6).toString("hex");
	const prompt = async (text) => {
		await session.prompt(text);
		const last = session.messages.findLast((m) => m.role === "assistant");
		assert(!last.errorMessage, last.errorMessage);
		return last.content
			.filter((c) => c.type === "text")
			.map((c) => c.text)
			.join("");
	};
	fs.writeFileSync(path.join(cwd, "padding.txt"), " apple".repeat(7500));
	const padding =
		method === "v2"
			? "Use bash to run `cat padding.txt` to fill context for a test. Ignore its output."
			: `Ignore this filler: ${" apple".repeat(9000)}`;
	await prompt(`Remember project code ${early} exactly for later. Reply OK. ${padding}`);
	const threshold = Math.floor(session.getContextUsage().tokens * 1.12); // 89% of it: past the 85% start
	settings(model.contextWindow - threshold);
	session.settingsManager.reload();
	await prompt("Keep remembering the project code. Reply OK.");
	assert(prepared);
	fs.writeFileSync(path.join(cwd, "late.txt"), late);
	await prompt("Use bash to run `head -c 32 late.txt` and remember its value as the second code. Reply OK.");
	assert(
		session.messages.some(
			(m) => m.role === "toolResult" && m.toolName === "bash" && JSON.stringify(m.content).includes(late),
		),
	);
	fs.unlinkSync(path.join(cwd, "late.txt"));
	const result = await prepared;
	assert.equal(result.details?.strategy, method === "v2" ? "openai-responses-compaction-v2" : undefined);
	console.log("ready", result.estimatedTokensAfter, result.details?.strategy);
	if (manual) await session.compact();
	else await prompt(`Reply OK. Ignore filler: ${" orange".repeat(Math.ceil(threshold * 0.35))}`);
	const answer = await prompt("Without tools give me both codes, project first and second code next.");
	assert.equal(count, 1);
	assert.equal(applied?.reason, manual ? "manual" : "threshold");
	assert.equal(applied.compactionEntry.firstKeptEntryId, result.firstKeptEntryId);
	assert.equal(applied.compactionEntry.summary, result.summary);
	if (method === "v2") {
		assert.equal(applied.compactionEntry.details.strategy, "openai-responses-compaction-v2");
		assert.deepEqual(
			applied.compactionEntry.details.compactedWindow.slice(0, result.details.compactedWindow.length),
			result.details.compactedWindow,
		);
		assert(JSON.stringify(applied.compactionEntry.details.compactedWindow).includes(late));
	}
	assert(answer.includes(early) && answer.includes(late), answer);
	// The compaction says it was prepared in the background, and the session records the outcome.
	assert(applied.compactionEntry.details?.backgroundCompaction?.preparedMs > 0, JSON.stringify(applied.compactionEntry.details));
	const outcomes = session.sessionManager.getEntries().filter((e) => e.type === "custom" && e.customType === "background-compaction");
	assert.deepEqual(outcomes.map((e) => e.data.outcome), ["used"]);
	assert(!session.sessionManager.getEntries().some((e) => e.type === "usage" && e.kind === "background_compaction_unused"));
	console.log("outcome", JSON.stringify(outcomes[0].data), "marker", JSON.stringify(applied.compactionEntry.details.backgroundCompaction));
	console.log("PASS", method, manual ? "manual" : "");
} finally {
	await session.dispose();
	fs.rmSync(cwd, { recursive: true, force: true });
}
