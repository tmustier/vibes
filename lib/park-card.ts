/**
 * The card a parked session shows (scripts/lib/pi-park-card.zsh draws it): the session's arc,
 * abridged so the user can tell what it was about and where it got to. The extension picks what
 * goes on the card when it parks; the waiter fits it to the pane, which can change size while
 * parked.
 */
import {
	getMarkdownTheme,
	type Theme,
	type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import { Markdown, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { homedir } from "node:os";
import { resolve } from "node:path";

/** One part of the session's arc, in the order the card shows them. */
export type ArcItem =
	/** The session's first prompt, which usually says what it is about. */
	| { kind: "first"; text: string }
	/** Exchanges left out between the first prompt and the latest one. */
	| { kind: "gap"; count: number }
	/** The end of the reply before a short latest prompt such as "yes", which only it explains. */
	| { kind: "context"; text: string }
	/** A prompt in the latest exchange: the one that started it, and any sent while it ran. */
	| { kind: "user"; text: string }
	/** Something Pi showed in the transcript that the user did not type, such as a wake-up. */
	| { kind: "notice"; text: string }
	/** Steps of the latest exchange left out before the ones on the card. */
	| { kind: "more"; count: number }
	/** A tool call, with its result when it has one, for traceline to draw. */
	| { kind: "tool"; id: string; name: string; args: unknown; result?: ToolResult }
	/** Text Pi wrote between tool calls. */
	| { kind: "text"; text: string }
	/** The latest reply: the text after the last tool call. */
	| { kind: "reply"; text: string };

/** A tool result as the session saved it. */
export type ToolResult = { content?: unknown; details?: unknown; isError?: boolean };

/**
 * Pi's colours for the card, as the escape sequences that start them, greyed so the parked
 * session looks asleep. Empty when unknown; the waiter has plain defaults.
 */
export interface CardStyle {
	border: string;
	userBg: string;
	userText: string;
	muted: string;
}

export interface ParkCard {
	mode: "fullscreen" | "regular";
	/** The session's name; empty when it has none. */
	name: string;
	cwd: string;
	model: string;
	arc: ArcItem[];
	style: CardStyle;
}

// agent-default (not a user rule): 2026-12-21. More than a pane shows; the waiter keeps the
// start of a prompt and the end of a reply.
const TEXT_LIMIT = 4_000;
// agent-default (not a user rule): 2026-12-21. Text between tool calls is usually a sentence
// or two ("Checking the tests:"); the card shows its first two lines.
const STEP_TEXT_LIMIT = 400;
// agent-default (not a user rule): 2026-12-21. The card shows at most six lines of a prompt.
const PROMPT_LIMIT = 1_200;
// agent-default (not a user rule): 2026-12-21. As many steps as a tall pane shows; the rest are counted.
const STEP_LIMIT = 16;
// agent-default (not a user rule): 2026-12-21. A prompt this short ("yes", "do it", "continue")
// means little without the reply it answers.
const SHORT_PROMPT = 80;

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * One line of plain text: no terminal control characters, which the waiter prints as they are,
 * no Markdown markers, and whitespace collapsed.
 */
export function cardText(text: string, limit = TEXT_LIMIT): string {
	const plain = text
		.replace(/```[^\n]*/g, " ")
		.replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
		.replace(/\*\*|__|`/g, "")
		.replace(CONTROL_CHARACTERS, " ")
		.replace(/\s+/g, " ")
		.trim();
	return plain.length > limit ? `${plain.slice(0, limit - 1)}…` : plain;
}

export type CardEntry = {
	type: string;
	display?: boolean;
	content?: unknown;
	message?: { role?: string; content?: unknown; stopReason?: string; toolCallId?: string; details?: unknown; isError?: boolean };
};

function messageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((block): block is { type: "text"; text: string } => block?.type === "text" && typeof block.text === "string")
		.map((block) => block.text)
		.join("\n");
}

/**
 * A prompt as the card shows it. Some prompts are not typed by the user: other agents and
 * extensions send them, and the card shows them as notices. Each pattern below is a prompt
 * format seen in Vibes sessions; anything else is the user's.
 */
export function promptOf(raw: string): { text: string; automated: boolean } {
	// Slack-bridge puts its guardrails before the messages it delivers.
	const text = raw.replace(/^\s*⚠️ SECURITY GUARDRAILS[\s\S]*?\n\n(?=New (?:Slack|Pinet) messages:)/, "").trim();
	const skill = /^<skill name="([^"]+)"[^>]*>[\s\S]*?<\/skill>\s*/.exec(text);
	if (skill) return { text: `/skill:${skill[1]} ${text.slice(skill[0].length)}`.trim(), automated: false };
	// The user, through Slack: the message itself is only a pointer the agent reads.
	const slack = /^New Slack messages:\n((?:\[thread [^\n]*\n?)+)/.exec(text);
	if (slack) {
		const count = slack[1].trim().split("\n").length;
		return { text: count === 1 ? "Slack message" : `${count} Slack messages`, automated: false };
	}
	const pinet = /^New Pinet messages:\n\[thread [^\]]*\] \[[^\]]*\] [^\s(]+ \(([^)]+)\)/.exec(text);
	if (pinet) return { text: `Pinet message from ${pinet[1]}`, automated: true };
	if (text.startsWith("New Pinet messages:")) return { text: "Pinet message", automated: true };
	const ralph = /^RALPH LOOP(?: CYCLE| — WORKER STATUS)?:/.exec(text);
	if (ralph) return { text: ralph[0].startsWith("RALPH LOOP CYCLE") ? "Ralph loop cycle" : "Ralph loop worker status", automated: true };
	const note = /^Here is a note offered by a side agent:\s*\n>\s*([^\n]*)/.exec(text);
	if (note) return { text: `Note from a side agent: ${note[1]}`, automated: true };
	if (text.startsWith("<wut_watchdog>")) return { text: "wut watchdog", automated: true };
	return { text, automated: false };
}

/**
 * Text without the directives some models write on a line of their own, such as
 * `::browser-complete{title="Sent the file"}`: Pi shows them as written, but their title is
 * what they say. A directive without a title goes.
 */
export function withoutDirectives(text: string): string {
	return text.replace(/^[ \t]*::+[A-Za-z][\w-]*(?:\{([^}\n]*)\})?[ \t]*$/gm, (_line, attributes: string | undefined) => {
		const title = attributes === undefined ? undefined : /\btitle="([^"]*)"/.exec(attributes)?.[1];
		return title ? `_${title}_` : "";
	});
}

/** The end of TEXT, from a line start, when it is longer than LIMIT. */
function tail(text: string, limit: number): string {
	if (text.length <= limit) return text;
	const cut = text.slice(-limit);
	const line = cut.indexOf("\n");
	return line >= 0 && line < cut.length - 1 ? cut.slice(line + 1) : cut;
}

type Event =
	| { kind: "user"; text: string; idle: boolean; automated: boolean }
	| { kind: "notice"; text: string; idle: boolean }
	| { kind: "tool"; id: string; name: string; args: unknown }
	| { kind: "text"; text: string };

/**
 * The session abridged for the card: the first prompt, how many exchanges came between, and the
 * latest exchange in order, ending with its reply. An exchange starts with a prompt or notice
 * that found Pi idle; prompts sent while it ran belong to the exchange they joined.
 */
export function sessionArc(entries: readonly CardEntry[], cwd: string): ArcItem[] {
	const events: Event[] = [];
	const results = new Map<string, ToolResult>();
	// Whether Pi had finished its turn, so the next prompt starts an exchange.
	let idle = true;
	for (const entry of entries) {
		if (entry.type === "message" && entry.message?.role === "toolResult" && typeof entry.message.toolCallId === "string") {
			const { content, details, isError } = entry.message;
			results.set(entry.message.toolCallId, { content, details, isError });
			continue;
		}
		if (entry.type === "custom_message") {
			if (!entry.display) continue;
			// The first line with words, without a wrapping tag such as <wut_watchdog>.
			const first = messageText(entry.content).replace(/^\s*<[\w-]+>\s*/, "").split("\n").find((line) => line.trim()) ?? "";
			const text = cardText(first, 300);
			if (text) events.push({ kind: "notice", text, idle });
			continue;
		}
		if (entry.type !== "message" || entry.message === undefined) continue;
		const { role, content, stopReason } = entry.message;
		if (role === "user") {
			const prompt = promptOf(messageText(content));
			const images = Array.isArray(content) && content.some((block) => block?.type === "image");
			if (prompt.automated) events.push({ kind: "notice", text: cardText(prompt.text, 300), idle });
			else if (prompt.text || images) events.push({ kind: "user", text: prompt.text || "[image]", idle, automated: false });
			continue;
		}
		if (role !== "assistant") continue;
		if (Array.isArray(content)) {
			for (const block of content) {
				if (block?.type === "text" && typeof block.text === "string" && block.text.trim()) events.push({ kind: "text", text: block.text });
				else if (block?.type === "toolCall" && typeof block.name === "string") events.push({ kind: "tool", id: String(block.id ?? ""), name: block.name, args: block.arguments });
			}
		} else if (typeof content === "string" && content.trim()) {
			events.push({ kind: "text", text: content });
		}
		idle = stopReason !== "toolUse";
	}

	// The latest exchange starts at the user's latest prompt that found Pi idle; wake-ups and
	// other agents' messages after it are steps of it. A session no one typed into starts at
	// whatever last found Pi idle.
	const starts = events.flatMap((event, index) => (event.kind === "user" && event.idle ? [index] : []));
	const anyStart = events.findLastIndex((event) => (event.kind === "user" || event.kind === "notice") && event.idle);
	const latest = starts.at(-1) ?? Math.max(anyStart, 0);
	const firstPrompt = events.findIndex((event) => event.kind === "user");
	const arc: ArcItem[] = [];
	if (firstPrompt >= 0 && firstPrompt < latest) {
		arc.push({ kind: "first", text: (events[firstPrompt] as { text: string }).text.slice(0, PROMPT_LIMIT) });
		// The exchanges after the first prompt's and before the latest.
		const between = starts.filter((index) => index > firstPrompt && index < latest).length;
		if (between > 0) arc.push({ kind: "gap", count: between });
	}

	const exchange = events.slice(latest);
	const opening = exchange[0];
	if (opening?.kind === "user" && cardText(opening.text).length < SHORT_PROMPT) {
		const before = events.slice(0, latest);
		const answered = before.findLastIndex((event) => event.kind === "text");
		const prompted = before.findLastIndex((event) => event.kind === "user");
		if (answered > prompted && answered >= 0) arc.push({ kind: "context", text: tail(withoutDirectives((before[answered] as { text: string }).text), 1_000) });
	}

	const lastTool = exchange.findLastIndex((event) => event.kind === "tool" || event.kind === "user" || event.kind === "notice");
	const lastText = exchange.findLastIndex((event) => event.kind === "text");
	const replyAt = lastText > lastTool ? lastText : -1;
	const steps: ArcItem[] = [];
	exchange.forEach((event, index) => {
		if (index === replyAt) return;
		switch (event.kind) {
			case "user":
				steps.push({ kind: "user", text: event.text.slice(0, PROMPT_LIMIT) });
				break;
			case "notice":
				steps.push({ kind: "notice", text: event.text });
				break;
			case "tool":
				steps.push({ kind: "tool", id: event.id, name: event.name, args: event.args, result: results.get(event.id) });
				break;
			case "text":
				steps.push({ kind: "text", text: withoutDirectives(event.text).slice(0, STEP_TEXT_LIMIT) });
				break;
		}
	});
	// Prompts always stay; the oldest tool calls and text go first, and are counted.
	let dropped = 0;
	while (steps.filter((step) => step.kind === "tool" || step.kind === "text").length > STEP_LIMIT) {
		const index = steps.findIndex((step, i) => i > 0 && (step.kind === "tool" || step.kind === "text"));
		steps.splice(index, 1);
		dropped++;
	}
	if (dropped) {
		const at = steps.findIndex((step) => step.kind === "tool" || step.kind === "text");
		steps.splice(at, 0, { kind: "more", count: dropped });
	}
	arc.push(...steps);
	if (replyAt >= 0) arc.push({ kind: "reply", text: tail(withoutDirectives((exchange[replyAt] as { text: string }).text), TEXT_LIMIT) });
	return arc;
}

const STYLE = /^(?:\x1b\[[0-9;:]*m)*$/;

/** The escape sequence that starts `paint`'s colour; empty unless it is plain SGR. */
export function styleOf(paint: (text: string) => string): string {
	try {
		const opening = paint("\u0001").split("\u0001")[0] ?? "";
		return STYLE.test(opening) ? opening : "";
	} catch {
		return "";
	}
}

/** A 24-bit colour in `style` turned grey at the same brightness; other styles as they are. */
export function grey(style: string): string {
	const level = (r: number, g: number, b: number): number => Math.round(0.299 * r + 0.587 * g + 0.114 * b);
	return style
		.replace(/\x1b\[([34]8);2;(\d+);(\d+);(\d+)m/g, (_match, layer: string, r: string, g: string, b: string) => {
			const l = level(Number(r), Number(g), Number(b));
			return `\x1b[${layer};2;${l};${l};${l}m`;
		})
		.replace(/\x1b\[([34]8);5;(\d+)m/g, (_match, layer: string, n: string) => {
			const index = Number(n);
			// The 216-colour cube and the grey ramp have fixed colours; the first 16 are the
			// terminal's own, so they become a mid grey.
			// agent-default (not a user rule): 2026-12-21. 244 is the middle of xterm's grey ramp.
			let l = 0x80;
			if (index >= 232) l = 8 + 10 * (index - 232);
			else if (index >= 16) {
				const step = (v: number): number => (v ? 55 + 40 * v : 0);
				const c = index - 16;
				l = level(step(Math.floor(c / 36)), step(Math.floor(c / 6) % 6), step(c % 6));
			}
			return `\x1b[${layer};5;${232 + Math.max(0, Math.min(23, Math.round((l - 8) / 10)))}m`;
		})
		.replace(/\x1b\[(3[0-7]|9[0-7])m/g, "\x1b[38;5;244m")
		.replace(/\x1b\[(4[0-7]|10[0-7])m/g, "\x1b[48;5;238m");
}

// agent-default (not a user rule): 2026-12-21. A grey band when the theme's user message
// background is the terminal's own (as the system theme can be), so prompts still stand out.
const FALLBACK_BAND = "\x1b[48;5;236m";

/** The user message background, greyed: the session is asleep. */
function bandStyle(theme: Theme): string {
	const style = grey(styleOf((text) => theme.bg("userMessageBg", text)));
	return /\x1b\[48;/.test(style) ? style : FALLBACK_BAND;
}

/** The user's theme as the card's colours, greyed, with the editor border for this thinking level. */
export function cardStyle(theme: Theme | undefined, thinking: string | undefined): CardStyle {
	if (theme === undefined) return { border: "", userBg: "", userText: "", muted: "" };
	return {
		border: grey(styleOf(theme.getThinkingBorderColor((thinking || "off") as Parameters<Theme["getThinkingBorderColor"]>[0]))),
		userBg: bandStyle(theme),
		userText: styleOf((text) => theme.fg("userMessageText", text)),
		muted: styleOf((text) => theme.fg("muted", text)),
	};
}

export interface RenderOptions {
	theme: Theme;
	cwd: string;
	/** The renderers Pi draws a tool's calls with, when known. */
	renderers?: (toolName: string) => ToolRenderers | undefined;
}

type TraceRenderer = typeof import("../node_modules/pine-of-glass/extensions/pi-traceline/render.ts").renderTraceRows;
let renderTraceRows: TraceRenderer | undefined;
/**
 * Traceline's renderer, loaded apart from this module: if a checkout's code is updated before its
 * dependencies, a pine-of-glass without render.ts must not stop Pi from starting. Until it loads,
 * or if it cannot, a card names each tool call instead.
 */
export const traceRendererLoaded: Promise<boolean> = import("../node_modules/pine-of-glass/extensions/pi-traceline/render.ts").then(
	(module) => {
		renderTraceRows = module.renderTraceRows;
		return true;
	},
	() => false,
);

/** Traceline's rows for a run of tool calls, one line each (folded calls share one). */
function traceRows(items: Extract<ArcItem, { kind: "tool" }>[], width: number, options: RenderOptions): string[][] {
	if (!items.length) return [];
	try {
		if (renderTraceRows === undefined) throw new Error("Traceline's renderer is not loaded");
		const calls = items.map((item) => ({ id: item.id, name: item.name, args: (item.args ?? {}) as Record<string, unknown>, result: item.result }));
		return renderTraceRows(calls, width, { theme: options.theme, cwd: options.cwd, wrap: false, renderers: options.renderers });
	} catch {
		return items.map((item) => [truncateToWidth(`  › ${item.name}`, width)]);
	}
}

// The escape sequences a card line may keep: colours (SGR) and hyperlinks (OSC 8).
const KEPT_SEQUENCE = /\x1b\[[0-9;:]*m|\x1b\]8;[^\x07\x1b]*(?:\x07|\x1b\\)/y;

/**
 * LINE with only colours and links left: the waiter prints card lines to the terminal as they
 * are, and session text (a command, a tool's arguments) can carry any other control sequence.
 */
export function terminalSafe(line: string): string {
	let out = "";
	for (let i = 0; i < line.length; ) {
		KEPT_SEQUENCE.lastIndex = i;
		const kept = KEPT_SEQUENCE.exec(line);
		if (kept) {
			out += kept[0];
			i += kept[0].length;
			continue;
		}
		const code = line.charCodeAt(i);
		if (code >= 0x20 && (code < 0x7f || code > 0x9f)) out += line[i];
		i++;
	}
	return out;
}

/** Text as Pi's Markdown draws it, without the blank lines it may start or end with. */
function markdown(text: string, width: number, style?: { color?: (text: string) => string; bgColor?: (text: string) => string }): string[] {
	// Session text never drives the terminal: its own control characters go, tabs become spaces.
	const safe = text.replace(/\t/g, "  ").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
	if (!safe.trim()) return [];
	const lines = new Markdown(safe, 1, 0, getMarkdownTheme(), style).render(width);
	const blank = (line: string): boolean => visibleWidth(line.replace(/\x1b\[[0-9;:]*m/g, "").trim()) === 0;
	let start = 0;
	let end = lines.length;
	while (start < end && blank(lines[start]!)) start++;
	while (end > start && blank(lines[end - 1]!)) end--;
	// A band keeps its padding to the edge; other text needs no trailing spaces.
	return lines.slice(start, end).map((line) => (style?.bgColor ? line : line.replace(/\s+$/, "")));
}

/**
 * The card's parts at WIDTH, in arc order: a code (as in pi-park-card.zsh), U+001F, the part's
 * lines joined by newlines. A run of tool calls becomes one part per trace row.
 */
export function renderArc(arc: readonly ArcItem[], width: number, options: RenderOptions): string[] {
	const { theme } = options;
	const userBg = bandStyle(theme);
	const band = {
		color: (text: string) => theme.fg("userMessageText", text),
		bgColor: (text: string) => `${userBg}${text}\x1b[49m`,
	};
	const muted = { color: (text: string) => theme.fg("muted", text) };
	const parts: string[] = [];
	const part = (code: string, lines: readonly string[]): void => {
		if (lines.length) parts.push(`${code}\u001f${lines.map(terminalSafe).join("\n")}`);
	};
	let run: Extract<ArcItem, { kind: "tool" }>[] = [];
	const flush = (): void => {
		for (const lines of traceRows(run, width, options)) part("T", lines);
		run = [];
	};
	for (const item of arc) {
		if (item.kind === "tool") {
			run.push(item);
			continue;
		}
		flush();
		switch (item.kind) {
			case "first":
				part("F", markdown(item.text, width, band));
				break;
			case "user":
				part("U", markdown(item.text, width, band));
				break;
			case "gap":
				parts.push(`G\u001f${item.count}`);
				break;
			case "more":
				parts.push(`M\u001f${item.count}`);
				break;
			case "context":
				part("C", markdown(item.text, width, muted));
				break;
			case "notice":
				part("N", [truncateToWidth(`  ${theme.fg("dim", "▏")} ${theme.fg("muted", "›")} ${theme.fg("dim", item.text)}`, width, theme.fg("dim", "…"))]);
				break;
			case "text":
				part("A", markdown(item.text, width, muted));
				break;
			case "reply":
				part("R", markdown(item.text, width));
				break;
		}
	}
	flush();
	return parts;
}

// agent-default (not a user rule): 2026-12-21. The card is drawn ahead for these pane widths;
// a pane between two uses the narrower, a few columns short of its edge.
export const CARD_WIDTHS: readonly number[] = [
	...Array.from({ length: 26 }, (_, i) => 20 + 4 * i), // 20-120, every 4
	...Array.from({ length: 10 }, (_, i) => 128 + 8 * i), // 128-200, every 8
	...Array.from({ length: 7 }, (_, i) => 216 + 16 * i), // 216-312, every 16
];

/**
 * The card: "3" (the format), mode, name, cwd, model, then the four style sequences in
 * CardStyle's order, NUL-separated. Its parts at each width go in their own files
 * (cardVariants), so the waiter reads only the one it draws.
 */
export function encodeParkCard(card: Omit<ParkCard, "arc">): string {
	const { style } = card;
	return ["3", card.mode, cardText(card.name), card.cwd, cardText(card.model), style.border, style.userBg, style.userText, style.muted].join("\0");
}

/** The arc drawn at each of WIDTHS: the parts, NUL-separated (see renderArc). */
export function cardVariants(arc: readonly ArcItem[], options: RenderOptions, widths: readonly number[] = CARD_WIDTHS): Map<number, string> {
	return new Map(widths.map((width) => [width, renderArc(arc, width, options).join("\0")]));
}
