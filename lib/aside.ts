/**
 * Aside: answer a message the person types while the agent works, straight away and without
 * interrupting the run, the way Claude Code's desktop app does (2.1.352, `quick_reply`).
 *
 * 1. A message typed mid-run (steering or follow-up) starts a side request on the main model. It
 *    carries the conversation so far plus instructions to reply in a sentence or two, as the agent
 *    doing the work, and to say that anything asked for happens at the next step. It also carries the
 *    earlier messages of the run that the agent has not received yet, with their replies, so a
 *    follow-up is answered knowing them.
 * 2. The reply appears at once with the queued message. pi-queue-steer shows it under the message's row
 *    and folds it after a while (`pi-queue-steer:note`); a message in Pi's own queue has no row, so its
 *    reply shows in a widget (extension widgets are not folded by traceline). When the message is
 *    delivered, the reply moves into the transcript, outside the model's context, with `summary` set so
 *    traceline's folded line shows the reply itself.
 * 3. When Pi hands the message to the working agent, the reply goes with it in a note, so the agent
 *    neither repeats it nor misses what it asked for. A reply still being written then is dropped.
 * 4. Editing a queued message, or moving it between steering and follow-up, drops its reply and asks
 *    again, since the reply answered the old text and said when it would be picked up. Removing the
 *    message drops the reply.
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

import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { type Alignment, textOf, trackMain } from "./main-fork.ts";

export { alignWithMain, type Alignment, progressSince } from "./main-fork.ts";

export const ENTRY_TYPE = "quick-reply";
const WIDGET_KEY = "aside";
export const NOTE_OPEN = "<aside-reply-note>";
export const NOTE_CLOSE = "</aside-reply-note>";
const NOTE_PATTERN = /\s*<aside-reply-note>[\s\S]*?<\/aside-reply-note>\s*/g;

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

type Pending = {
	text: string;
	lane: Lane;
	controller: AbortController;
	reply?: string;
	/** Its row in pi-queue-steer's queue, until that row is delivered. */
	row?: string;
	/** pi-queue-steer has handed it to Pi, which has not added it to the conversation yet. */
	handedOver?: boolean;
	/** A run ended with the message still waiting (Escape pauses queue-steer's queue). */
	outlivedRun?: boolean;
};

/** pi-queue-steer's `queued` and `edited` events. */
type RowEvent = { id: string; source: "interactive" | "extension"; lane: Lane; text: string; removed?: boolean };

/** Commands and shell lines are not messages to answer. */
const answerable = (text: string) => !!text.trim() && !/^\s*[/!]/.test(text);

export type AsideEvent =
	| { type: "started"; text: string; lane: Lane }
	| { type: "replied"; text: string; reply: string; usage: AssistantMessage["usage"]; alignment?: Alignment; latencyMs: number }
	| { type: "failed"; text: string; error: string }
	| { type: "delivered"; text: string; withReply: boolean }
	| { type: "cancelled"; text: string; why: string };

export function createAside(observe?: (event: AsideEvent) => void) {
	return (pi: ExtensionAPI) => {
		const pending: Pending[] = [];
		const main = trackMain(pi);
		let epoch = 0;

		let ui: ExtensionContext["ui"] | undefined;
		let latestCtx: ExtensionContext | undefined;
		// Replies whose messages were delivered, kept for the transcript once Pi has shown the message.
		let toRecord: Pending[] = [];
		// Delivered messages the working agent has not yet seen in a request.
		let deliveredUnseen: Pending[] = [];

		/** Show the replies to messages without a queue row until the agent receives them. */
		const showWaiting = () => {
			const ready = pending.filter((p) => p.reply && !p.row && !p.handedOver);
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
		const show = (entry: Pending) => {
			if (entry.row) pi.events.emit("pi-queue-steer:note", { id: entry.row, text: entry.reply });
			showWaiting();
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
			epoch++; cancelAll("session changed"); toRecord = []; deliveredUnseen = [];
			ui = ctx.hasUI ? ctx.ui : undefined;
			latestCtx = ctx;
			showWaiting();
		});
		pi.on("session_shutdown", () => { epoch++; cancelAll("session ended"); toRecord = []; showWaiting(); });
		// A reply already shown waits through one stopped run, so the note still goes with the message
		// if the person resumes the queue. A request still running, or a reply that outlived a second
		// run, is dropped; a dropped reply the person saw is kept in the transcript. A reply under a queue
		// row stays as long as the row does.
		pi.on("agent_settled", () => {
			for (const entry of [...pending]) {
				if (entry.reply && entry.row) continue;
				if (entry.reply && !entry.outlivedRun) entry.outlivedRun = true;
				else cancel(entry, "run ended before the message was delivered");
			}
			record();
			showWaiting();
		});
		// Record a delivered message's reply after Pi has added the message, so it reads as the answer to it.
		pi.on("message_start", (event) => { if (event.message.role !== "user") record(); });

		pi.on("context_with_system", () => { deliveredUnseen = []; });

		pi.on("message_end", (event) => {
			const message = event.message;
			if (message.role !== "user") return;
			const text = textOf(message.content).trim();
			// A message still in a queue row is not this one, even with the same text.
			const entry = pending.find((p) => !p.row && p.text.trim() === text);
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
			if (!answerable(event.text) || !ctx.model) return { action: "continue" };
			if (ctx.hasUI) ui = ctx.ui;
			latestCtx = ctx;
			void answer(ctx, event.text, lane);
			return { action: "continue" };
		});

		// pi-queue-steer handles the same input event just after this extension, so the message it
		// queues is the one last added here.
		pi.events.on("pi-queue-steer:queued", (data) => {
			const { id, source, lane, text } = data as RowEvent;
			if (source !== "interactive") return;
			const entry = pending.findLast((p) => !p.row && !p.handedOver && p.lane === lane && p.text === text);
			if (!entry) return;
			entry.row = id;
			if (entry.reply) show(entry);
		});
		pi.events.on("pi-queue-steer:edited", (data) => {
			const { id, source, lane, text, removed } = data as RowEvent;
			const index = pending.findIndex((p) => p.row === id);
			if (index >= 0) {
				const [old] = pending.splice(index, 1);
				old.controller.abort();
				observe?.({ type: "cancelled", text: old.text, why: removed ? "message removed" : "message edited" });
			}
			// When idle, the message is about to start its own run, which answers it.
			if (removed || source !== "interactive" || !answerable(text) || !latestCtx?.model || latestCtx.isIdle()) return;
			void answer(latestCtx, text, lane, { id, index: index >= 0 ? index : pending.length });
		});
		pi.events.on("pi-queue-steer:delivery", (data) => {
			const entry = pending.find((p) => p.row === (data as { id: string }).id);
			if (!entry) return;
			entry.row = undefined;
			entry.handedOver = true;
		});

		async function answer(ctx: ExtensionContext, text: string, lane: Lane, row?: { id: string; index: number }) {
			const entry: Pending = { text, lane, row: row?.id, controller: new AbortController() };
			// In the order sent: delivered ones first, then those still waiting. An edited message keeps its place.
			const index = row?.index ?? pending.length;
			const earlier = [...deliveredUnseen, ...pending.slice(0, index)].map((p) => ({ text: p.text, reply: p.reply }));
			pending.splice(index, 0, entry);
			const started = epoch;
			observe?.({ type: "started", text, lane });
			const t0 = performance.now();
			try {
				const { response, alignment, call } = await main.ask(ctx, "aside_reply", earlierExchanges(earlier) + asidePrompt(text, lane), entry.controller.signal);
				if (started !== epoch) return;
				call.finish(response);
				if (response.stopReason === "aborted" || entry.controller.signal.aborted) return;
				const reply = textOf(response.content).trim();
				if (response.stopReason === "error" || !reply) throw new Error(response.errorMessage || "no reply");
				if (!pending.includes(entry)) return;
				entry.reply = reply;
				show(entry);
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
