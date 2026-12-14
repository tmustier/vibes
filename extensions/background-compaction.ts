import { fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	estimateTokens, getAgentDir, getPackageDir, SettingsManager, sessionEntryToContextMessages,
	type CompactionResult, type ExtensionAPI, type ExtensionContext, type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { registerCompactionPreparation } from "@howaboua/pi-codex-wire/compaction";
import { feature } from "../lib/feature.ts";

const START = 0.7; // agent-default (not a user rule): 2026-12-14. Fraction of Pi's threshold, not the context window.
const digest = (entries: SessionEntry[]) => createHash("sha256").update(JSON.stringify(entries)).digest("hex");

function identity(ctx: ExtensionContext, settings: object) {
	const model = ctx.model!;
	const configs = model.provider === "openai-codex" ? [join(getAgentDir(), "pi-codex-provider.json"), join(ctx.cwd, ".pi/pi-codex-provider.json"), join(getAgentDir(), "fast-mode.json")] : [];
	return JSON.stringify([ctx.sessionManager.getSessionId(), model.provider, model.id, model.api, model.baseUrl, ctx.thinkingLevel, settings,
		...configs.map(path => existsSync(path) ? readFileSync(path, "utf8") : null)]);
}

export async function prepareCopy(ctx: ExtensionContext, entries: SessionEntry[], signal: AbortSignal): Promise<CompactionResult> {
	const model = ctx.model!;
	const header = { ...ctx.sessionManager.getHeader(), id: randomUUID() };
	signal.throwIfAborted();
	return new Promise<CompactionResult>((resolve, reject) => {
		const child = fork(new URL("../lib/compact-copy.mjs", import.meta.url), [getPackageDir(), model.provider, model.id, ctx.thinkingLevel ?? "off"], {
			cwd: ctx.cwd, execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"], signal,
		});
		let result: CompactionResult | undefined;
		child.once("message", message => { result = message as CompactionResult; });
		child.once("error", reject);
		child.once("exit", code => code === 0 && result?.summary?.trim() ? resolve(result) : reject(new Error("No prepared summary")));
		child.send({ entries: [header, ...entries], api: model.api, baseUrl: model.baseUrl });
	});
}

// The Codex adapter replaces *all* pre-boundary messages with compactedWindow on replay.
// Append the new turns there as well as retaining them in Pi for portable summaries.
export async function withTail(result: CompactionResult, tail: SessionEntry[], model: NonNullable<ExtensionContext["model"]>) {
	const details = result.details as { strategy?: string; compactedWindow?: unknown[] } | undefined;
	if (!details?.strategy && !details?.compactedWindow) return result;
	if (details.strategy !== "openai-responses-compaction-v2" || !Array.isArray(details.compactedWindow) || model.provider !== "openai-codex") return;
	const messages = tail.flatMap(entry => sessionEntryToContextMessages(entry));
	if (!messages.length) return result;
	if (messages.some(m => !["user", "assistant", "toolResult"].includes(m.role))) return;
	// Pinned provider's replay serializer. If its private API moves, fall back to ordinary compaction.
	const serializer = "../node_modules/@howaboua/pi-codex-provider/dist/adapter/compaction/serializer.js";
	const { serializeMessagesToResponsesInput } = await import(serializer);
	const input = serializeMessagesToResponsesInput(model, messages);
	if (!input.length) return;
	return { ...result, details: { ...details, compactedWindow: [...details.compactedWindow, ...input] } };
}

export function registerBackground(pi: ExtensionAPI, prepare = prepareCopy) {
	type Job = { key: string; count: number; hash: string; controller: AbortController; result?: CompactionResult };
	let job: Job | undefined;
	const clear = () => { job?.controller.abort(); job = undefined; };
	pi.on("turn_end", (event, ctx) => {
		if (job || event.outcome !== "completed" || !ctx.model || !["openai-codex", "claude-code", "anthropic"].includes(ctx.model.provider)) return;
		const tokens = ctx.getContextUsage()?.tokens;
		if (!tokens) return;
		const settings = SettingsManager.inMemory(pi.getSettings()).getCompactionSettings(ctx.model);
		const threshold = ctx.model.contextWindow - settings.reserveTokens;
		if (!settings.enabled || tokens < threshold * START || tokens >= threshold || tokens <= settings.keepRecentTokens) return;
		const entries = ctx.sessionManager.getBranch();
		const current: Job = { key: identity(ctx, settings), count: entries.length, hash: digest(entries), controller: new AbortController() };
		job = current;
		// One attempt per window. A failed or late copy must not block or repeatedly bill the session.
		void prepare(ctx, entries, current.controller.signal).then(result => { current.result = result; }).catch(() => {});
	});
	const hook = registerCompactionPreparation(pi, async (event, ctx) => {
		const pending = job;
		if (!pending?.result || event.reason !== "threshold" || event.customInstructions || !ctx.model || event.signal.aborted) { clear(); return; }
		const settings = SettingsManager.inMemory(pi.getSettings()).getCompactionSettings(ctx.model);
		const threshold = ctx.model.contextWindow - settings.reserveTokens;
		const { branchEntries: branch, preparation } = event;
		const prefix = branch.slice(0, pending.count);
		const tail = branch.slice(pending.count);
		const result = pending.result;
		try {
			if (identity(ctx, settings) !== pending.key || digest(prefix) !== pending.hash || !prefix.some(e => e.id === result.firstKeptEntryId)) return;
			if (tail.some(e => ["context_edit", "compaction", "branch_summary", "model_change", "thinking_level_change"].includes(e.type))) return;
			const extra = tail.flatMap(entry => sessionEntryToContextMessages(entry)).reduce((sum, m) => sum + estimateTokens(m), 0);
			if (result.estimatedTokensAfter === undefined || result.estimatedTokensAfter + extra >= threshold) return;
			const ready = await withTail(result, tail, ctx.model);
			if (!ready || pending !== job || event.signal.aborted) return;
			return { compaction: { ...ready, tokensBefore: preparation.tokensBefore, estimatedTokensAfter: result.estimatedTokensAfter + extra } };
		} catch {
			return;
		} finally { if (job === pending) clear(); }
	}, { afterPolicies: true });
	pi.on("session_before_compact", hook.prepare);
	pi.on("model_select", clear);
	pi.on("session_tree", clear);
	pi.on("session_compact", clear);
	pi.on("session_compact_failed", clear);
	pi.on("session_shutdown", () => { clear(); hook.dispose(); });
}

export default feature(import.meta.url, pi => registerBackground(pi));
