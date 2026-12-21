/**
 * Name the session after what it is about, so terminal tabs and /resume say more than the folder.
 *
 * - An unnamed session is named when the agent first finishes, from the request and what came of it.
 * - After each compaction the name is checked once, at the agent's first reply: by then the request
 *   holds the summary and whatever the person asked for next, so the name follows the new direction.
 * - A name the person set (/name, /park <name>) is never changed.
 *
 * The question goes to the session's own model and reads its prompt cache (lib/main-fork.ts).
 * Pi puts the name in the terminal title itself.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { feature } from "../lib/feature.ts";
import { textOf, trackMain } from "../lib/main-fork.ts";

const ENTRY_TYPE = "session-name";
// agent-default (not a user rule): 2026-12-21. A longer answer is a sentence, not a name.
const MAX_NAME_CHARS = 60;

export function namingPrompt(current: string | undefined): string {
	return `<session_name_instructions>
This is not part of the work, and the work carries on without you here. Name this session so the person can pick it out among many terminal tabs.
- Two to five words, in sentence case, in the language the person writes in: a noun phrase for what the session is about now.
- Start with the most specific thing involved (a feature, file, project, error or person), keeping identifiers as written. Leave out verbs such as fix, add or investigate, and words such as session or chat.
- If the direction has changed, name the current direction, not the history.${current ? `\n- The name is now "${current}". If that still fits, answer with exactly the same name.` : ""}
Use no tools. Answer with the name only: one line, no quotes or closing punctuation.
</session_name_instructions>`;
}

export function parseName(answer: string): string | undefined {
	const name = answer.trim().replace(/^["'“`]+|["'”`.]+$/g, "").trim();
	if (!name || name.length > MAX_NAME_CHARS || /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(name)) return;
	return name;
}

export default feature(import.meta.url, (pi) => {
	const main = trackMain(pi);
	// "compacted": waiting for the first request after a compaction. "requested": that request is out.
	let recheck: "compacted" | "requested" | undefined;
	let naming: AbortController | undefined;

	/** Names set here are recorded, so any other name is the person's. */
	const personNamed = (ctx: ExtensionContext) => {
		const current = pi.getSessionName();
		if (!current) return false;
		const own = ctx.sessionManager.getEntries().findLast((e) => e.type === "custom" && e.customType === ENTRY_TYPE);
		return !(own?.type === "custom" && (own.data as { name?: string } | undefined)?.name === current);
	};

	async function nameSession(ctx: ExtensionContext) {
		if (naming || ctx.mode !== "tui" || !ctx.model || !main.started() || personNamed(ctx)) return;
		const controller = new AbortController();
		naming = controller;
		try {
			const { response, call } = await main.ask(ctx, "session_name", namingPrompt(pi.getSessionName()), controller.signal);
			if (controller.signal.aborted) return;
			call.finish(response);
			const name = response.stopReason === "stop" ? parseName(textOf(response.content)) : undefined;
			// The person may have named it meanwhile.
			if (!name || name === pi.getSessionName() || personNamed(ctx)) return;
			pi.appendEntry(ENTRY_TYPE, { name });
			pi.setSessionName(name);
		} catch {
			// A missing name must never interrupt the work. An unnamed session is tried again when the agent next finishes.
		} finally {
			if (naming === controller) naming = undefined;
		}
	}

	pi.on("session_start", (_event, ctx) => {
		// Pi may have closed, or parked, between a compaction and the next reply.
		const last = ctx.sessionManager.getBranch().findLast((e) => e.type === "compaction" || (e.type === "message" && e.message.role === "assistant"));
		recheck = last?.type === "compaction" ? "compacted" : undefined;
	});
	pi.on("session_shutdown", () => { naming?.abort(); naming = undefined; });
	pi.on("session_compact", () => { recheck = "compacted"; });
	pi.on("context_with_system", () => { if (recheck) recheck = "requested"; });
	pi.on("message_end", ({ message }, ctx) => {
		if (recheck !== "requested" || message.role !== "assistant") return;
		if (message.stopReason === "error" || message.stopReason === "aborted") return;
		recheck = undefined;
		void nameSession(ctx);
	});
	pi.on("agent_settled", (event, ctx) => {
		if (!event.aborted && !recheck && !pi.getSessionName()) void nameSession(ctx);
	});
});
