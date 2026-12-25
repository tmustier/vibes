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

// The part of a branch Pi still uses: the last compaction, the messages it kept and everything since. A long session's
// full history can be hundreds of megabytes of images, too much for one string and slow to send to another process.
export function liveEntries(branch: SessionEntry[]): SessionEntry[] {
	const last = branch.findLastIndex(entry => entry.type === "compaction");
	const compaction = branch[last];
	if (compaction?.type !== "compaction") return branch;
	const kept = branch.findIndex(entry => entry.id === compaction.firstKeptEntryId);
	return branch.slice(kept < 0 ? last : Math.min(kept, last));
}

function digest(entries: SessionEntry[]) {
	const hash = createHash("sha256");
	for (const entry of entries) hash.update(JSON.stringify(entry)).update("\n");
	return hash.digest("hex");
}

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
		const child = fork(new URL("../lib/compact-copy.mjs", import.meta.url), [getPackageDir(), ctx.thinkingLevel ?? "off"], {
			cwd: ctx.cwd, execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"], signal,
		});
		let reply: { result?: CompactionResult; error?: string } = {};
		child.once("message", message => { reply = message as typeof reply; });
		child.once("error", reject);
		child.once("exit", (code, exitSignal) => reply.result?.summary?.trim() ? resolve(reply.result)
			: reject(new Error(reply.error ?? (reply.result ? "The summary was empty" : `The summary process stopped (${exitSignal ?? `exit ${code}`})`))));
		try { child.send({ entries: [header, ...entries], model }); }
		catch (error) { child.kill(); reject(error); }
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

// Pi removes a failed reply (a dropped connection, say) from the conversation before it retries. When that reply came
// after the copy, the prepared summary never saw it and still holds. Any other edit may change what was summarised.
function withoutRemoved(tail: SessionEntry[]): SessionEntry[] | undefined {
	const later = new Set(tail.map(entry => entry.id));
	const removed = new Set<string>();
	for (const entry of tail) {
		if (entry.type !== "context_edit") continue;
		if (entry.replacement !== null || !later.has(entry.targetId)) return;
		removed.add(entry.targetId);
	}
	return tail.filter(entry => !removed.has(entry.id));
}

export function registerBackground(pi: ExtensionAPI, prepare = prepareCopy) {
	type Job = {
		key: string; count: number; hash: string; controller: AbortController; startedAt: number; provider: string; model: string;
		done: Promise<void>; readyAt?: number; error?: string; result?: CompactionResult;
	};
	// What happened at the last automatic or plain manual compaction, recorded once Pi has written it (session_compact).
	type Decision = { outcome: "used" | "unused" | "not-ready" | "failed" | "no-copy"; reason?: string; job?: Job; offered?: boolean; trigger: string };
	let job: Job | undefined;
	let decision: Decision | undefined;
	// Another extension that writes its own summary at compaction time replaces a prepared one (Pi keeps the last
	// summary returned). Once that happens, preparing more would only spend quota, so stop for this process.
	let overridden = false;
	const clear = () => { job?.controller.abort(); job = undefined; };
	// A prepared summary Pi did not use was still paid for; record it so /session and usage telemetry count it.
	const recordUnused = (current: Job | undefined, reason?: string) => {
		const usage = current?.result?.usage;
		if (usage) pi.appendUsage({ kind: "background_compaction_unused", provider: current.provider, model: current.model, usage, ...(reason ? { note: reason } : {}) });
	};
	const discard = (reason: string) => { const current = job; clear(); recordUnused(current, reason); };
	const supported = (ctx: ExtensionContext) => !!ctx.model && ["openai-codex", "claude-code", "anthropic"].includes(ctx.model.provider);
	pi.on("turn_end", (event, ctx) => {
		if (job || overridden || event.outcome !== "completed" || !ctx.model || !supported(ctx)) return;
		const tokens = ctx.getContextUsage()?.tokens;
		if (!tokens) return;
		const settings = SettingsManager.inMemory(pi.getSettings()).getCompactionSettings(ctx.model);
		const threshold = ctx.model.contextWindow - settings.reserveTokens;
		if (!settings.enabled || tokens < threshold * START || tokens >= threshold || tokens <= settings.keepRecentTokens) return;
		const branch = ctx.sessionManager.getBranch();
		const entries = liveEntries(branch);
		const controller = new AbortController();
		const current: Job = {
			key: identity(ctx, settings), count: branch.length, hash: "", controller, startedAt: Date.now(),
			provider: ctx.model.provider, model: ctx.model.id, done: Promise.resolve(),
		};
		job = current;
		// One attempt per window. A failed copy must not block or repeatedly bill the session.
		current.done = (async () => {
			current.hash = digest(entries);
			current.result = await prepare(ctx, entries, controller.signal);
			current.readyAt = Date.now();
		})().catch(error => { current.error = error instanceof Error ? error.message : String(error); });
	});
	const hook = registerCompactionPreparation(pi, async (event, ctx) => {
		const pending = job;
		decision = undefined;
		// Automatic compaction, and /compact without instructions (as Claude Code reuses its prepared summary there).
		// Instructions ask for a different summary; overflow recovery keeps Pi's own path.
		const eligible = ["threshold", "manual"].includes(event.reason) && supported(ctx) && !!ctx.model;
		if (!eligible || event.customInstructions) {
			if (eligible && pending) decision = { outcome: "unused", reason: "the compaction had its own instructions", job: pending, trigger: event.reason };
			else discard(event.reason === "overflow" ? "overflow recovery" : "not eligible");
			if (decision) clear();
			return;
		}
		if (!pending) {
			if (event.reason === "threshold") decision = { outcome: "no-copy", trigger: event.reason };
			return;
		}
		// The copy started earlier than a fresh compaction would, so waiting for it is never slower.
		if (!pending.result && pending.error === undefined && !event.signal.aborted) {
			await Promise.race([pending.done, new Promise(resolve => event.signal.addEventListener("abort", resolve, { once: true }))]);
		}
		decision = pending.error !== undefined ? { outcome: "failed", reason: pending.error, job: pending, trigger: event.reason }
			: !pending.result ? { outcome: "not-ready", job: pending, trigger: event.reason }
			: { outcome: "unused", job: pending, trigger: event.reason };
		if (!pending.result || event.signal.aborted || pending !== job) { if (job === pending) clear(); return; }
		const model = ctx.model!;
		const unused = (reason: string) => { if (decision) decision.reason = reason; };
		const settings = SettingsManager.inMemory(pi.getSettings()).getCompactionSettings(model);
		const threshold = model.contextWindow - settings.reserveTokens;
		const { branchEntries: branch, preparation } = event;
		const prefix = branch.slice(0, pending.count);
		const tail = branch.slice(pending.count);
		const result = pending.result;
		try {
			if (identity(ctx, settings) !== pending.key) return unused("settings or model changed");
			if (digest(liveEntries(prefix)) !== pending.hash || !prefix.some(e => e.id === result.firstKeptEntryId)) return unused("history changed");
			const kept = withoutRemoved(tail);
			if (!kept || tail.some(e => ["compaction", "branch_summary", "model_change", "thinking_level_change"].includes(e.type))) return unused("history changed");
			const extra = kept.flatMap(entry => sessionEntryToContextMessages(entry)).reduce((sum, m) => sum + estimateTokens(m), 0);
			if (result.estimatedTokensAfter === undefined || result.estimatedTokensAfter + extra >= threshold) return unused("later turns do not fit");
			const ready = await withTail(result, kept, model);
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
	pi.on("model_select", () => discard("model changed"));
	pi.on("session_tree", () => discard("branch changed"));
	pi.on("session_compact", (event) => {
		const made = decision;
		decision = undefined;
		clear();
		if (!made) return;
		const details = event.compactionEntry.details as Record<string, unknown> | undefined;
		const used = !!details?.[MARKER];
		const outcome = used ? "used" : made.outcome === "unused" || made.outcome === "used" ? "unused" : made.outcome;
		const reason = used ? undefined : made.offered ? "another extension wrote the summary" : made.reason;
		if (made.offered && !used) overridden = true;
		const current = made.job;
		if (!used) recordUnused(current, reason);
		pi.appendEntry(OUTCOME_ENTRY, {
			outcome, ...(reason ? { reason } : {}), ...(made.trigger === "manual" ? { trigger: "manual" } : {}),
			...(current ? { startedBeforeMs: Date.now() - current.startedAt } : {}),
			...(current?.readyAt ? { preparedMs: current.readyAt - current.startedAt } : {}),
		});
	});
	pi.on("session_compact_failed", () => {
		const made = decision;
		decision = undefined;
		clear();
		recordUnused(made?.job, "compaction failed");
	});
	pi.on("session_shutdown", () => { clear(); hook.dispose(); });
}

export default feature(import.meta.url, pi => registerBackground(pi));
