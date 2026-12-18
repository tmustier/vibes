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

export const OUTCOME_ENTRY = "background-compaction";
export const MARKER = "backgroundCompaction";
// Fraction of Pi's threshold, not the context window. Claude Code 2.1.352 starts its own background summary at 85% of
// its compaction point (measured 18 December 2026, docs/background-compaction.md).
const START = 0.85;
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
	type Job = { key: string; count: number; hash: string; controller: AbortController; startedAt: number; readyAt?: number; failed?: boolean; result?: CompactionResult };
	// What happened at the last automatic compaction, recorded once Pi has written it (session_compact).
	type Decision = { outcome: "used" | "unused" | "not-ready" | "failed" | "no-copy"; reason?: string; job?: Job; offered?: boolean };
	let job: Job | undefined;
	let decision: Decision | undefined;
	// Another extension that writes its own summary at compaction time replaces a prepared one (Pi keeps the last
	// summary returned). Once that happens, preparing more would only spend quota, so stop for this process.
	let overridden = false;
	const clear = () => { job?.controller.abort(); job = undefined; };
	const supported = (ctx: ExtensionContext) => !!ctx.model && ["openai-codex", "claude-code", "anthropic"].includes(ctx.model.provider);
	pi.on("turn_end", (event, ctx) => {
		if (job || overridden || event.outcome !== "completed" || !ctx.model || !supported(ctx)) return;
		const tokens = ctx.getContextUsage()?.tokens;
		if (!tokens) return;
		const settings = SettingsManager.inMemory(pi.getSettings()).getCompactionSettings(ctx.model);
		const threshold = ctx.model.contextWindow - settings.reserveTokens;
		if (!settings.enabled || tokens < threshold * START || tokens >= threshold || tokens <= settings.keepRecentTokens) return;
		const entries = ctx.sessionManager.getBranch();
		const current: Job = { key: identity(ctx, settings), count: entries.length, hash: digest(entries), controller: new AbortController(), startedAt: Date.now() };
		job = current;
		// One attempt per window. A failed or late copy must not block or repeatedly bill the session.
		void prepare(ctx, entries, current.controller.signal)
			.then(result => { current.result = result; current.readyAt = Date.now(); })
			.catch(() => { current.failed = true; });
	});
	const hook = registerCompactionPreparation(pi, async (event, ctx) => {
		const pending = job;
		decision = undefined;
		if (event.reason === "threshold" && !event.customInstructions && supported(ctx)) {
			decision = !pending ? { outcome: "no-copy" }
				: pending.failed ? { outcome: "failed", job: pending }
				: !pending.result ? { outcome: "not-ready", job: pending }
				: { outcome: "unused", job: pending };
		}
		if (!pending?.result || event.reason !== "threshold" || event.customInstructions || !ctx.model || event.signal.aborted) { clear(); return; }
		const unused = (reason: string) => { if (decision) decision.reason = reason; };
		const settings = SettingsManager.inMemory(pi.getSettings()).getCompactionSettings(ctx.model);
		const threshold = ctx.model.contextWindow - settings.reserveTokens;
		const { branchEntries: branch, preparation } = event;
		const prefix = branch.slice(0, pending.count);
		const tail = branch.slice(pending.count);
		const result = pending.result;
		try {
			if (identity(ctx, settings) !== pending.key) return unused("settings or model changed");
			if (digest(prefix) !== pending.hash || !prefix.some(e => e.id === result.firstKeptEntryId)) return unused("history changed");
			if (tail.some(e => ["context_edit", "compaction", "branch_summary", "model_change", "thinking_level_change"].includes(e.type))) return unused("history changed");
			const extra = tail.flatMap(entry => sessionEntryToContextMessages(entry)).reduce((sum, m) => sum + estimateTokens(m), 0);
			if (result.estimatedTokensAfter === undefined || result.estimatedTokensAfter + extra >= threshold) return unused("later turns do not fit");
			const ready = await withTail(result, tail, ctx.model);
			if (!ready) return unused("Codex V2 input could not be extended");
			if (pending !== job || event.signal.aborted) return unused("cancelled");
			if (decision) decision.offered = true;
			const details = { ...(ready.details as object | undefined), [MARKER]: { preparedMs: (pending.readyAt ?? Date.now()) - pending.startedAt, laterEntries: tail.length } };
			return { compaction: { ...ready, details, tokensBefore: preparation.tokensBefore, estimatedTokensAfter: result.estimatedTokensAfter + extra } };
		} catch {
			return unused("error while applying");
		} finally { if (job === pending) clear(); }
	}, { afterPolicies: true });
	pi.on("session_before_compact", hook.prepare);
	pi.on("model_select", clear);
	pi.on("session_tree", clear);
	pi.on("session_compact", (event, ctx) => {
		const made = decision;
		decision = undefined;
		clear();
		if (!made || event.reason !== "threshold") return;
		const details = event.compactionEntry.details as Record<string, unknown> | undefined;
		const used = !!details?.[MARKER];
		const outcome = used ? "used" : made.outcome === "unused" || made.outcome === "used" ? "unused" : made.outcome;
		const reason = used ? undefined : made.offered ? "another extension wrote the summary" : made.reason;
		if (made.offered && !used) overridden = true;
		const job = made.job;
		// A prepared summary Pi did not use was still paid for; record it so /session and usage telemetry count it.
		const usage = job?.result?.usage;
		if (!used && usage && ctx.model) pi.appendUsage({ kind: "background_compaction_unused", provider: ctx.model.provider, model: ctx.model.id, usage, ...(reason ? { note: reason } : {}) });
		pi.appendEntry(OUTCOME_ENTRY, {
			outcome, ...(reason ? { reason } : {}),
			...(job ? { startedBeforeMs: Date.now() - job.startedAt } : {}),
			...(job?.readyAt ? { preparedMs: job.readyAt - job.startedAt } : {}),
		});
	});
	pi.on("session_compact_failed", clear);
	pi.on("session_shutdown", () => { clear(); hook.dispose(); });
}

export default feature(import.meta.url, pi => registerBackground(pi));
