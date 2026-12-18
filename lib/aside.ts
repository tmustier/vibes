/**
 * Aside: answer a message the person types while the agent works, straight away and without
 * interrupting the run, the way Claude Code's desktop app does (2.1.352, `quick_reply`).
 *
 * 1. A message typed mid-run (steering or follow-up) starts a side request on the main model. It
 *    carries the conversation so far plus instructions to reply in a sentence or two, as the agent
 *    doing the work, and to say that anything asked for happens at the next step. It also carries the
 *    earlier messages of the run that the agent has not received yet, with their replies, so a
 *    follow-up is answered knowing them.
 * 2. The reply appears at once in a widget under the queued message (extension widgets are not folded by
 *    traceline). When the message is delivered, the reply moves into the transcript, outside the model's
 *    context, with `summary` set so traceline's folded line shows the reply itself.
 * 3. When Pi hands the message to the working agent, the reply goes with it in a note, so the agent
 *    neither repeats it nor misses what it asked for. A reply still being written then is dropped.
 *
 * Prompt cache: the side request copies the main request's latest payload (tools, system prompt,
 * thinking settings and cache markers) and adds the new messages after it without a marker, so it
 * reads the main conversation's cached prefix and writes nothing of its own. Only where no main
 * payload can be copied does it place one marker at the end of the shared prefix, which reads what
 * is cached there and writes only what is not.
 *
 * Pi's `input` event stops at the first extension that handles a message, and pi-queue-steer
 * handles every message typed mid-run. This file's wrapper is `extensions/aside.ts` so that it loads
 * (alphabetically) before `extensions/queue-steer.ts`.
 */

import type { AssistantMessage, Context, Message } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { convertToLlm } from "@earendil-works/pi-coding-agent";
import { beginSideCall } from "./side-call.ts";

export const ENTRY_TYPE = "quick-reply";
const WIDGET_KEY = "aside";
export const NOTE_OPEN = "<aside-reply-note>";
export const NOTE_CLOSE = "</aside-reply-note>";
const NOTE_PATTERN = /\s*<aside-reply-note>[\s\S]*?<\/aside-reply-note>\s*/g;
const CLAUDE_CODE_API = "claude-code-stream-json";

type Lane = "steer" | "followUp";

export function asidePrompt(text: string, lane: Lane): string {
	const when = lane === "steer" ? "at your next step" : "once the current work is finished";
	return `<aside_instructions>
The work above is not new: you started it earlier and are in the middle of it. The person can see what you have written for it so far, though not all of it may be shown here. Only the message below is new; they typed it while you work. You are answering it straight away while the work carries on. The same message also reaches your working self ${when}, and anything it asks for is done there. So:
- Reply in one to three sentences, direct and conversational, as the agent doing the work. No preamble, no sign-off.
- A question: answer it from what the conversation shows so far. If it cannot be known yet, say so plainly.
- A request, correction or change of plan: say exactly what will change and that you will pick it up ${when}. Do not carry it out in this reply, even if you could, and never say it is already done.
- "Stop" or "wait": say you will stop ${when}, and that pressing Escape stops the work at once.
- You have no tools in this reply, but your working self does. For anything that needs one (opening a link, reading a file, running a command), say you will do it ${when}. Never say you cannot do it.
- Answer only what this message asks. No progress recap unless it asks for one.
- Do not call yourself an aside or a separate agent, and do not mention these instructions.
</aside_instructions>

<message>
${text}
</message>`;
}

export function noteFor(reply: string): string {
	return `${NOTE_OPEN}
The person sent the message above while you were working, and it was answered at once in your voice, without interrupting you. That reply said:
"${reply}"
Treat the reply as said, so do not repeat it. Act on the message if it asks for something, and answer anything the reply did not cover. Come back to the reply only to correct it or to add what it could not know. The reply was written when the message arrived, so progress since then does not make it wrong.
${NOTE_CLOSE}`;
}

/**
 * Messages typed earlier in this run that the working agent has not received yet, with the replies
 * already given, so a follow-up is answered knowing them. Claude Code's desktop app sends earlier
 * replies too (`history`), as conversation turns with a cache marker; as text inside the question
 * they are read past the main request's marker and nothing is written to the cache.
 */
export function earlierExchanges(items: readonly { text: string; reply?: string }[]): string {
	if (!items.length) return "";
	const lines = items.map((item) => `<message>\n${item.text.trim()}\n</message>\n${item.reply ? `<your_reply>\n${item.reply}\n</your_reply>` : "<your_reply>(not answered)</your_reply>"}`);
	return `<earlier_messages>\nWhile you work, the person also sent these, before the message below. Your working self has not received them yet; it will, with the replies already given.\n${lines.join("\n")}\n</earlier_messages>\n\n`;
}

export const stripNotes = (markdown: string) => markdown.replace(NOTE_PATTERN, "");

const textOf = (content: string | readonly { type: string; text?: string }[]) =>
	typeof content === "string" ? content : content.filter((block) => block.type === "text").map((block) => block.text ?? "").join("\n");

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);
// agent-default (not a user rule): 2026-12-17. Enough to say what is in flight without a long request.
const PROGRESS_ITEM_CHARS = 600;

/**
 * What the working agent has done since its latest request, as text. Sending it as messages would
 * put the side request's cache marker after the main request's, so the side request would write
 * those messages to the cache; as text inside the question it is read past the main request's marker.
 */
export function progressSince(messages: readonly Message[]): string {
	const lines: string[] = [];
	const answered = new Set(messages.flatMap((m) => (m.role === "toolResult" ? [m.toolCallId] : [])));
	for (const message of messages) {
		if (message.role === "assistant") {
			for (const block of message.content) {
				if (block.type === "text" && block.text.trim()) lines.push(`- You wrote: ${clip(block.text.trim(), PROGRESS_ITEM_CHARS)}`);
				if (block.type === "toolCall") lines.push(`- You called ${block.name}(${clip(JSON.stringify(block.arguments ?? {}), PROGRESS_ITEM_CHARS)})${answered.has(block.id) ? "" : ". It is still running, with no result yet."}`);
			}
		} else if (message.role === "toolResult") {
			lines.push(`- ${message.toolName} ${message.isError ? "failed" : "returned"}: ${clip(textOf(message.content).trim() || "(no text)", PROGRESS_ITEM_CHARS)}`);
		}
	}
	return lines.length ? `<work_since_the_conversation_above>\n${lines.join("\n")}\n</work_since_the_conversation_above>\n\n` : "";
}

// Provider payloads keep their other fields when spread; only these fields are inspected.
type WireBlock = { type: string; cache_control?: object };
type WireMessage = { role?: string; content?: string | WireBlock[] | null };
type Payload = { model: string; messages?: WireMessage[]; input?: unknown[] };
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object";
function asPayload(value: unknown): Payload | undefined {
	if (!isObject(value) || typeof value.model !== "string") return;
	if (Array.isArray(value.input)) return value as Payload;
	if (Array.isArray(value.messages) && value.messages.every((m: unknown) => isObject(m) &&
		(m.content == null || typeof m.content === "string" || Array.isArray(m.content) &&
			m.content.every((b: unknown) => isObject(b) && typeof b.type === "string")))) return value as Payload;
}
const unmark = (m: WireMessage): WireMessage =>
	Array.isArray(m.content) ? { ...m, content: m.content.map(({ cache_control: _drop, ...b }) => b) } : m;
const hasMarker = (m: WireMessage) => Array.isArray(m.content) && m.content.some((b) => b.cache_control);
const UNMARKABLE = new Set(["thinking", "redacted_thinking"]);

/** Put one marker on the last markable block of messages[index], or the nearest earlier message. */
function markPrefixEnd(messages: WireMessage[], index: number, marker: object): void {
	for (let i = index; i >= 0; i--) {
		const content = messages[i].content;
		if (!Array.isArray(content)) continue;
		const at = content.findLastIndex((b) => !UNMARKABLE.has(b.type));
		if (at < 0) continue;
		const blocks = content.slice();
		blocks[at] = { ...blocks[at], cache_control: marker };
		messages[i] = { ...messages[i], content: blocks };
		return;
	}
}

export type Alignment = { copiedMain: boolean; lead: number; common: number; mainLength: number; forkLength: number };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Where the side request's items line up with the main request's: main may carry leading items the
 * side request's own conversion does not make (the Codex provider declares tools as an input item;
 * Anthropic OAuth moves the system prompt into a message). The question, last, never matches.
 */
function lineUp<T>(main: readonly T[], fork: readonly T[], key: (item: T) => unknown) {
	let lead = 0, common = 0;
	for (let start = 0; start < main.length && common < main.length - start; start++) {
		let matched = 0;
		while (start + matched < main.length && matched < fork.length - 1 && same(key(main[start + matched]), key(fork[matched]))) matched++;
		if (matched > common) { lead = start; common = matched; }
	}
	return { lead, common };
}

/**
 * Build the side request from the main request's payload, so everything that keys the prompt
 * cache (tools, system prompt, reasoning settings, earlier items and their markers) is identical,
 * and add the side request's own items after it without markers.
 */
export function alignWithMain(main: Payload | undefined, fork: Payload): { payload: Payload; alignment: Alignment } {
	const copied = !!main && main.model === fork.model && (fork.input ? !!main.input : !!main.messages);
	if (fork.input) {
		// Responses-style APIs cache by prefix with no markers.
		if (!copied) return { payload: fork, alignment: { copiedMain: false, lead: 0, common: 0, mainLength: 0, forkLength: fork.input.length } };
		const { lead, common } = lineUp(main!.input!, fork.input, (item) => item);
		const input = common ? [...main!.input!.slice(0, lead + common), ...fork.input.slice(common)] : fork.input;
		return { payload: { ...main!, input }, alignment: { copiedMain: true, lead, common, mainLength: main!.input!.length, forkLength: fork.input.length } };
	}
	const forkMessages = (fork.messages ?? []).map(unmark);
	if (!copied) {
		// Nothing to copy: one marker at the end of the shared prefix reads whatever is cached there.
		const messages = forkMessages.slice();
		const marker = (fork.messages ?? []).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.cache_control)?.cache_control;
		if (marker) markPrefixEnd(messages, messages.length - 2, marker);
		return { payload: { ...fork, messages }, alignment: { copiedMain: false, lead: 0, common: 0, mainLength: 0, forkLength: messages.length } };
	}
	const mainMessages = main!.messages!;
	const { lead, common: matched } = lineUp(mainMessages, forkMessages, unmark);
	let common = matched;
	const head = mainMessages.slice(0, lead + common);
	let rest = forkMessages.slice(common);
	// A provider may merge the question into main's last message (consecutive user turns): keep
	// main's blocks as sent, markers included, and add the new blocks after them.
	const last = mainMessages[lead + common], next = forkMessages[common];
	if (last && next && lead + common === mainMessages.length - 1 && last.role === next.role &&
		Array.isArray(last.content) && Array.isArray(next.content) && next.content.length > last.content.length &&
		last.content.every((block, i) => same(unmark({ content: [block] }).content, [(next.content as WireBlock[])[i]]))) {
		head.push({ ...next, content: [...last.content, ...next.content.slice(last.content.length)] });
		rest = forkMessages.slice(common + 1);
		common++;
	}
	if (head.length < mainMessages.length && head.length > 0 && !head.some(hasMarker)) {
		// Main's marker fell outside the match: put the same marker on the last matching message,
		// so Anthropic can still look back to main's cache.
		const marker = mainMessages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).findLast((b) => b.cache_control)?.cache_control;
		markPrefixEnd(head, head.length - 1, marker ?? { type: "ephemeral" });
	}
	return {
		payload: { ...main!, messages: common ? [...head, ...rest] : forkMessages },
		alignment: { copiedMain: true, lead, common, mainLength: mainMessages.length, forkLength: forkMessages.length },
	};
}

type Pending = {
	text: string;
	lane: Lane;
	controller: AbortController;
	reply?: string;
	/** A run ended with the message still waiting (Escape pauses queue-steer's queue). */
	outlivedRun?: boolean;
};

export type AsideEvent =
	| { type: "started"; text: string; lane: Lane }
	| { type: "replied"; text: string; reply: string; usage: AssistantMessage["usage"]; alignment?: Alignment; latencyMs: number }
	| { type: "failed"; text: string; error: string }
	| { type: "delivered"; text: string; withReply: boolean }
	| { type: "cancelled"; text: string; why: string };

export function createAside(observe?: (event: AsideEvent) => void) {
	return (pi: ExtensionAPI) => {
		const pending: Pending[] = [];
		// The working agent's latest request, and what it has produced since.
		let requestMessages: Message[] = [];
		let since: Message[] = [];
		let mainPayload: Payload | undefined;
		const ownPayloads = new WeakSet<object>();
		let epoch = 0;

		let ui: ExtensionContext["ui"] | undefined;
		// Replies whose messages were delivered, kept for the transcript once Pi has shown the message.
		let toRecord: Pending[] = [];
		// Delivered messages the working agent has not yet seen in a request.
		let deliveredUnseen: Pending[] = [];

		/** Show each reply under its waiting message until the agent receives it. */
		const showWaiting = () => {
			const ready = pending.filter((p) => p.reply);
			if (!ui) return;
			if (!ready.length) { ui.setWidget(WIDGET_KEY, undefined); return; }
			ui.setWidget(WIDGET_KEY, (_tui, theme) => {
				const box = new Box(1, 0);
				// With more than one waiting, say which message each reply answers.
				const quote = (text: string) => { const t = text.replace(/\s+/g, " ").trim(); return `“${t.length > 40 ? `${t.slice(0, 39)}…` : t}” `; };
				for (const p of ready) box.addChild(new Text(`${theme.fg("dim", `↳ ${ready.length > 1 ? quote(p.text) : ""}`)}${p.reply}`, 0, 0));
				return box;
			});
		};
		const record = () => {
			for (const p of toRecord) pi.appendEntry(ENTRY_TYPE, { text: p.text, reply: p.reply, lane: p.lane, summary: p.reply });
			toRecord = [];
		};
		const cancel = (entry: Pending, why: string) => {
			entry.controller.abort();
			pending.splice(pending.indexOf(entry), 1);
			// A reply the person has already seen stays in the transcript.
			if (entry.reply) toRecord.push(entry);
			observe?.({ type: "cancelled", text: entry.text, why });
		};
		const cancelAll = (why: string) => { for (const entry of [...pending]) cancel(entry, why); };

		pi.on("session_start", (_event, ctx) => {
			epoch++; cancelAll("session changed"); toRecord = []; deliveredUnseen = []; requestMessages = []; since = []; mainPayload = undefined;
			ui = ctx.hasUI ? ctx.ui : undefined;
			showWaiting();
		});
		pi.on("session_shutdown", () => { epoch++; cancelAll("session ended"); toRecord = []; showWaiting(); });
		// A reply already shown waits through one stopped run, so the note still goes with the message
		// if the person resumes the queue. A request still running, or a reply that outlived a second
		// run, is dropped; a dropped reply the person saw is kept in the transcript.
		pi.on("agent_settled", () => {
			for (const entry of [...pending]) {
				if (entry.reply && !entry.outlivedRun) entry.outlivedRun = true;
				else cancel(entry, "run ended before the message was delivered");
			}
			record();
			showWaiting();
		});
		// Record a delivered message's reply after Pi has added the message, so it reads as the answer to it.
		pi.on("message_start", (event) => { if (event.message.role !== "user") record(); });

		// What the working agent last saw, kept current as its replies and tool results arrive.
		pi.on("context_with_system", (event) => { requestMessages = convertToLlm(event.messages); since = []; deliveredUnseen = []; });
		pi.on("before_provider_request", (event) => {
			if (isObject(event.payload) && ownPayloads.has(event.payload)) return;
			mainPayload = asPayload(event.payload);
		});

		pi.on("message_end", (event) => {
			const message = event.message;
			if (message.role === "assistant" || message.role === "toolResult") {
				since.push(message as Message);
				return;
			}
			if (message.role !== "user") return;
			const text = textOf(message.content).trim();
			const entry = pending.find((p) => p.text.trim() === text);
			if (!entry) return;
			if (!entry.reply) { cancel(entry, "delivered before the reply was ready"); deliveredUnseen.push(entry); showWaiting(); return; }
			pending.splice(pending.indexOf(entry), 1);
			entry.controller.abort();
			toRecord.push(entry);
			deliveredUnseen.push(entry);
			showWaiting();
			observe?.({ type: "delivered", text: entry.text, withReply: true });
			const note = { type: "text" as const, text: noteFor(entry.reply) };
			const content = typeof message.content === "string" ? [{ type: "text" as const, text: message.content }, note] : [...message.content, note];
			return { message: { ...message, content } };
		});

		pi.on("input", (event, ctx) => {
			if (event.source !== "interactive" && event.source !== "rpc") return { action: "continue" };
			const lane = event.streamingBehavior;
			if (lane !== "steer" && lane !== "followUp") return { action: "continue" };
			const text = event.text.trim();
			if (!text || text.startsWith("/") || text.startsWith("!") || !ctx.model) return { action: "continue" };
			if (ctx.hasUI) ui = ctx.ui;
			void answer(ctx, event.text, lane);
			return { action: "continue" };
		});

		async function answer(ctx: ExtensionContext, text: string, lane: Lane) {
			const model = ctx.model!;
			const entry: Pending = { text, lane, controller: new AbortController() };
			// In the order sent: delivered ones first, then those still waiting.
			const earlier = [...deliveredUnseen, ...pending].map((p) => ({ text: p.text, reply: p.reply }));
			pending.push(entry);
			const started = epoch;
			observe?.({ type: "started", text, lane });
			const t0 = performance.now();
			let alignment: Alignment | undefined;
			try {
				const context: Context = {
					messages: [
						...requestMessages,
						{ role: "user", content: [{ type: "text", text: progressSince(since) + earlierExchanges(earlier) + asidePrompt(text, lane) }], timestamp: Date.now() },
					],
				};
				const thinking = pi.getThinkingLevel();
				const call = beginSideCall(pi, ctx, "aside_reply");
				const common = { signal: entry.controller.signal, sessionId: ctx.sessionManager.getSessionId() };
				const response = model.api === CLAUDE_CODE_API
					// Claude Code builds its own request: it reads the parent's cached prefix and marks nothing after it.
					? await ctx.modelRegistry.streamSimple(model, context, {
						...common, reasoning: thinking === "off" ? undefined : thinking, cacheReadPrefix: true,
					} as Parameters<typeof ctx.modelRegistry.streamSimple>[2]).result()
					: await ctx.modelRegistry.complete(model, context, {
						...common,
						// Anthropic keeps per-session thread state; a side request must not replace the main one's.
						...(model.api === "anthropic-messages" ? { disableContinuation: true } : {}),
						onPayload: (payload: unknown) => {
							const fork = asPayload(payload);
							if (!fork) return;
							const aligned = alignWithMain(mainPayload, fork);
							alignment = aligned.alignment;
							ownPayloads.add(aligned.payload);
							return aligned.payload;
						},
					});
				if (started !== epoch) return;
				call.finish(response);
				if (response.stopReason === "aborted" || entry.controller.signal.aborted) return;
				const reply = textOf(response.content).trim();
				if (response.stopReason === "error" || !reply) throw new Error(response.errorMessage || "no reply");
				if (!pending.includes(entry)) return;
				entry.reply = reply;
				showWaiting();
				observe?.({ type: "replied", text, reply, usage: response.usage, alignment, latencyMs: Math.round(performance.now() - t0) });
			} catch (error) {
				if (entry.controller.signal.aborted || started !== epoch) return;
				const index = pending.indexOf(entry);
				if (index >= 0) pending.splice(index, 1);
				observe?.({ type: "failed", text, error: error instanceof Error ? error.message : String(error) });
			}
		}

		pi.registerMarkdownTransformer((markdown) => stripNotes(markdown), { messageTypes: ["user"] });

		// Recorded right after the message it answers, so it shows only the reply.
		pi.registerEntryRenderer(ENTRY_TYPE, (entry, _options, theme) => {
			const data = entry.data as { reply?: string } | undefined;
			const box = new Box(1, 0);
			box.addChild(new Text(`${theme.fg("dim", "↳ ")}${data?.reply ?? ""}`, 0, 0));
			return box;
		});
	};
}
