/**
 * Ask the main model one extra question about the conversation without touching the run. The request
 * copies the main request's latest payload (tools, system prompt, thinking settings, cache markers)
 * and adds the question after it unmarked, so it reads the main conversation's prompt cache and
 * writes nothing of its own. Used by aside and session-name.
 */
import type { Context, Message } from "@earendil-works/pi-ai";
import { convertToLlm, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { beginSideCall } from "./side-call.ts";

const CLAUDE_CODE_API = "claude-code-stream-json";

export const textOf = (content: string | readonly { type: string; text?: string }[]) =>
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

/** Follow the working agent's requests, so a question can be asked from where it is now. */
export function trackMain(pi: ExtensionAPI) {
	// The working agent's latest request, and what it has produced since.
	let requestMessages: Message[] = [];
	let since: Message[] = [];
	let mainPayload: Payload | undefined;
	// The provider and API that request went to. Two providers can serve one model id in
	// different request formats (claude-code and anthropic), so the id alone does not show
	// that the request can be copied into a side request.
	let mainRoute: string | undefined;
	const routeOf = (model: { provider: string; api: string } | undefined) => model && `${model.provider}\n${model.api}`;
	const ownPayloads = new WeakSet<object>();

	pi.on("session_start", () => { requestMessages = []; since = []; mainPayload = undefined; mainRoute = undefined; });
	pi.on("context_with_system", (event) => { requestMessages = convertToLlm(event.messages); since = []; });
	pi.on("before_provider_request", (event, ctx) => {
		if (isObject(event.payload) && ownPayloads.has(event.payload)) return;
		mainPayload = asPayload(event.payload);
		mainRoute = routeOf(ctx.model);
	});
	pi.on("message_end", ({ message }) => {
		if (message.role === "assistant" || message.role === "toolResult") since.push(message as Message);
	});

	return {
		/** Whether the agent has sent a request in this session since Pi started. */
		started: () => requestMessages.length > 0,
		/** The caller records usage with `call.finish(response)` once it knows the session is still the same. */
		async ask(ctx: ExtensionContext, kind: string, question: string, signal: AbortSignal) {
			const model = ctx.model!;
			let alignment: Alignment | undefined;
			const context: Context = {
				messages: [
					...requestMessages,
					{ role: "user", content: [{ type: "text", text: progressSince(since) + question }], timestamp: Date.now() },
				],
			};
			const thinking = pi.getThinkingLevel();
			const call = beginSideCall(pi, ctx, kind);
			const common = { signal, sessionId: ctx.sessionManager.getSessionId() };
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
						const aligned = alignWithMain(mainRoute === routeOf(model) ? mainPayload : undefined, fork);
						alignment = aligned.alignment;
						ownPayloads.add(aligned.payload);
						return aligned.payload;
					},
				});
			return { response, alignment, call };
		},
	};
}
