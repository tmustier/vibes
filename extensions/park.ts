import { feature } from "../lib/feature.ts";
/**
 * Park idle Pi sessions: the process exits (freeing its memory), the launcher shows a card
 * about the session (scripts/lib/pi-park-card.zsh), and a keypress brings it back, keeping
 * the key and anything typed while Pi loads in the editor. Opt-in: parking requires
 * launching Pi through scripts/pi-park (see the README), which keeps the terminal and
 * relaunches `pi --session <file>` on demand.
 *
 *   /park           park now (waits for a running turn to finish)
 *   /park <name>    name the session, then park
 *   /park off       no auto-park for this session
 *   /park on        auto-park again
 *   --park-after N  idle minutes before auto-park (default 60, 0 disables)
 *
 * Auto-park waits until the user, the agent, and any dialog are all idle. Sessions that
 * slack-bridge has connected to Slack or the Pinet mesh never auto-park and get a
 * confirmation on /park: parked, they look disconnected to the broker.
 */

import { getAgentDir, parseArgs, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// slack-bridge activates these only while connected (slack-bridge/tool-registration-runtime.ts).
const CONNECTED_TOOL_NAMES = new Set(["slack", "slack_inbox", "slack_send", "pinet", "imessage_send"]);

const AUTO_PARK_TICK_MS = 30_000;
const DEFAULT_PARK_AFTER_MINUTES = "60";

export interface ParkRecord {
	cwd: string;
	title: string;
	sessionFile: string;
	argv: string[];
}

/**
 * Rebuild the command line for `pi --session <file>` from the original invocation.
 * Keeps resource, tool, prompt, and display flags plus extension flags; drops session
 * selection, initial prompts, and one-shot modes. Model and thinking level are pinned to
 * the parked state so a session without messages does not fall back to defaults.
 */
export function relaunchArgs(
	rawArgs: string[],
	sessionFile: string,
	model: { provider: string; id: string } | undefined,
	thinkingLevel: string | undefined,
): string[] {
	const parsed = parseArgs(rawArgs);
	const argv: string[] = [];
	const flag = (name: string, value: string | undefined): void => {
		if (value !== undefined) argv.push(name, value);
	};
	const flags = (name: string, values: string[] | undefined): void => {
		for (const value of values ?? []) argv.push(name, value);
	};
	const list = (name: string, values: string[] | undefined): void => {
		if (values && values.length > 0) argv.push(name, values.join(","));
	};
	const bool = (name: string, value: boolean | undefined): void => {
		if (value) argv.push(name);
	};

	if (model) flag("--model", `${model.provider}/${model.id}`);
	flag("--thinking", thinkingLevel);
	flag("--api-key", parsed.apiKey);
	flag("--system-prompt", parsed.systemPrompt);
	flags("--append-system-prompt", parsed.appendSystemPrompt);
	flag("--session-dir", parsed.sessionDir);
	list("--models", parsed.models);
	list("--tools", parsed.tools);
	list("--exclude-tools", parsed.excludeTools);
	bool("--no-tools", parsed.noTools);
	bool("--no-builtin-tools", parsed.noBuiltinTools);
	flags("--extension", parsed.extensions);
	bool("--no-extensions", parsed.noExtensions);
	flags("--skill", parsed.skills);
	bool("--no-skills", parsed.noSkills);
	flags("--prompt-template", parsed.promptTemplates);
	bool("--no-prompt-templates", parsed.noPromptTemplates);
	flags("--theme", parsed.themes);
	flag("--use-theme", parsed.useTheme);
	bool("--no-themes", parsed.noThemes);
	bool("--no-context-files", parsed.noContextFiles);
	bool("--offline", parsed.offline);
	flag("--tui-mode", parsed.tuiMode);
	bool("--verbose", parsed.verbose);
	if (parsed.projectTrustOverride === true) argv.push("--approve");
	if (parsed.projectTrustOverride === false) argv.push("--no-approve");
	for (const [name, value] of parsed.unknownFlags) {
		if (value === true) argv.push(`--${name}`);
		else if (typeof value === "string") argv.push(`--${name}`, value);
	}
	// Last on purpose: the wrapper reads the record with `$(<file)`, which strips trailing
	// newlines, so the final field must be one that never ends with a newline.
	argv.push("--session", sessionFile);
	return argv;
}

export interface ResumeSession {
	cwd: string;
	sessionFile: string;
	sessionId: string;
	sessionDir: string;
	agentDir: string;
}

/**
 * The command a terminal runs to reopen the parked session after it restarts (OSC 7577), as
 * Pi reports it while running (interactive-mode's getProgramResumeCommand): Pi's own
 * `pi --session <id>`, which terminals such as Rex trust, plus the restriction and resource
 * flags Pi was started with. Undefined when Pi would report none: with such flags typed in
 * another directory, a relative path in them would point elsewhere.
 */
export function resumeCommand(rawArgs: string[], session: ResumeSession, processCwd: string): string[] | undefined {
	const parsed = parseArgs(rawArgs);
	if (parsed.resumeFlags.length > 0 && resolve(session.cwd) !== resolve(processCwd)) return undefined;
	const argv = ["pi"];
	if (resolve(session.agentDir) !== join(homedir(), ".pi", "agent")) argv.push("--agent-dir", resolve(session.agentDir));
	if (parsed.sessionDir) argv.push("--session-dir", resolve(processCwd, parsed.sessionDir));
	// An ID only finds files in the session directory; a file opened from elsewhere goes by its path.
	const inSessionDir = resolve(dirname(session.sessionFile)) === resolve(session.sessionDir);
	argv.push("--session", inSessionDir ? session.sessionId : session.sessionFile, ...parsed.resumeFlags);
	return argv;
}

export interface ParkCard {
	mode: "fullscreen" | "regular";
	title: string;
	cwd: string;
	model: string;
	prompt: string;
	reply: string;
}

// agent-default (not a user rule): 2026-12-21. The card shows a few lines of each; the rest
// would only be read and dropped by the waiter.
const CARD_TEXT_LIMIT = 1_000;

/**
 * One line of plain text for the parked card: no terminal control characters, which the waiter
 * prints as they are, no Markdown markers, and whitespace collapsed.
 */
export function cardText(text: string, limit = CARD_TEXT_LIMIT): string {
	const plain = text
		.replace(/```[^\n]*/g, " ")
		.replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
		.replace(/\*\*|__|`/g, "")
		.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	return plain.length > limit ? `${plain.slice(0, limit - 1)}…` : plain;
}

type CardEntry = { type: string; message?: { role?: string; content?: unknown } };

function messageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((block): block is { type: "text"; text: string } => block?.type === "text" && typeof block.text === "string")
		.map((block) => block.text)
		.join("\n");
}

/** The last prompt on the branch and the last reply with text after it. */
export function lastExchange(entries: readonly CardEntry[]): { prompt: string; reply: string } {
	let prompt = "";
	let reply = "";
	for (const entry of entries) {
		if (entry.type !== "message" || entry.message === undefined) continue;
		const text = messageText(entry.message.content);
		if (!text.trim()) continue;
		if (entry.message.role === "user") {
			prompt = text;
			reply = "";
		} else if (entry.message.role === "assistant") {
			reply = text;
		}
	}
	return { prompt: cardText(prompt), reply: cardText(reply) };
}

/** NUL-separated: mode, title, cwd, model, prompt, reply (see scripts/lib/pi-park-card.zsh). */
export function encodeParkCard(card: ParkCard): string {
	return [card.mode, cardText(card.title), card.cwd, cardText(card.model), card.prompt, card.reply].join("\0");
}

/** NUL-separated, no trailing NUL: cwd, title, sessionFile, argv... (see bin/pi-wrapper). */
export function encodeParkRecord(record: ParkRecord): string {
	return [record.cwd, record.title, record.sessionFile, ...record.argv].join("\0");
}

export function decodeParkRecord(text: string): ParkRecord {
	const [cwd, title, sessionFile, ...argv] = text.split("\0");
	return { cwd, title, sessionFile, argv };
}

const ENTER_ALT_SCREEN = "\x1b[?1049h";
const BEGIN_SYNC = "\x1b[?2026h";
const END_SYNC = "\x1b[?2026l";
// agent-default (not a user rule): 2026-12-15. Shows Pi's screen anyway if session_start is
// slow; Ghostty also ends synchronized output on its own after about a second.
const HOLD_LIMIT_MS = 1_000;

export interface FrameHold {
	/** Let the next frame Pi finishes through, then stop holding. */
	releaseAfterNextFrame(): void;
	/** Stop holding now. */
	release(): void;
}

/**
 * Keeps the launcher's placeholder on screen until Pi's screen is finished. Pi clears the
 * alternate screen when its TUI starts, outside synchronized output, then draws its bare editor
 * before extensions such as session-hud replace it in session_start. Both showed as a flash
 * between the placeholder and the real editor. This starts synchronized output (DEC mode 2026)
 * just before Pi's alternate-screen entry and drops the mode's end from Pi's own frames until
 * released, so the terminal shows the placeholder until the released frame. Terminals without
 * the mode ignore it. Only the bytes Pi writes are changed, and only until release.
 */
export function holdFirstFrames(
	stream: { write: (...args: any[]) => boolean },
	limitMs = HOLD_LIMIT_MS,
): FrameHold {
	const write = stream.write;
	let state: "waiting" | "holding" | "releasing" | "done" = "waiting";
	let limit: ReturnType<typeof setTimeout> | undefined;
	const finish = (): void => {
		if (limit !== undefined) clearTimeout(limit);
		if (stream.write === filtered) stream.write = write;
		state = "done";
	};
	const release = (): void => {
		const holding = state === "holding" || state === "releasing";
		finish();
		if (holding) write.call(stream, END_SYNC);
	};
	const filtered = function (this: unknown, chunk: unknown, ...rest: unknown[]): boolean {
		if (typeof chunk === "string") {
			if (state === "waiting" && chunk.includes(ENTER_ALT_SCREEN)) {
				state = "holding";
				chunk = BEGIN_SYNC + chunk;
				limit = setTimeout(release, limitMs);
				limit.unref?.();
			} else if (state === "releasing" && chunk.includes(END_SYNC)) {
				finish();
			} else if (state === "holding" || state === "releasing") {
				chunk = chunk.replaceAll(END_SYNC, "");
			}
		}
		return write.call(stream, chunk, ...rest);
	};
	stream.write = filtered;
	return {
		releaseAfterNextFrame: () => {
			if (state === "holding") state = "releasing";
			else if (state === "waiting") finish();
		},
		release,
	};
}

export default feature(import.meta.url, (pi: ExtensionAPI) => {
	const parkFile = process.env.PI_PARK_FILE;
	// Set by the launcher only for the first Pi after it painted its placeholder. Removed so
	// processes Pi starts do not see it.
	const holdRequested = process.env.PI_PARK_HOLD === "1";
	delete process.env.PI_PARK_HOLD;
	// Only the pi the wrapper launched may write the wrapper's record: nested pi processes
	// inherit the environment but have a different parent.
	if (parkFile === undefined || process.env.PI_PARK_WRAPPER_PID !== String(process.ppid)) {
		pi.registerCommand("park", {
			description: "Explain how to enable idle parking",
			handler: async (_args, ctx) => {
				const launcher = fileURLToPath(new URL("../scripts/pi-park", import.meta.url));
				ctx.ui.notify(`Idle parking is off because Pi was started without its launcher. Restart with ${launcher}. Use the shell alias in the Vibes README to keep it enabled.`, "warning");
			},
		});
		return;
	}
	const hold = holdRequested && process.stdout.isTTY ? holdFirstFrames(process.stdout) : undefined;
	const draftFile = `${parkFile}.draft`;
	// Tells the launcher Pi got as far as its first session, so an exit with an error after
	// this point does not need the launcher's "Press any key" pause to stay readable.
	const startedFile = `${parkFile}.started`;
	// The command the launcher reports while parked, so a terminal restart reopens the session
	// (scripts/lib/pi-park-wait.zsh): cwd, then argv, NUL-separated.
	const resumeFile = `${parkFile}.resume`;
	// What the launcher's waiter shows while parked (scripts/lib/pi-park-card.zsh).
	const cardFile = `${parkFile}.card`;

	pi.registerFlag("park-after", {
		description: `Park automatically after this many idle minutes (default ${DEFAULT_PARK_AFTER_MINUTES}, 0 disables)`,
		type: "string",
		default: DEFAULT_PARK_AFTER_MINUTES,
	});

	let lastActivity = Date.now();
	let agentRunning = false;
	let promptOpen = false;
	let parking = false;
	let autoPark = true;
	let timer: ReturnType<typeof setInterval> | undefined;
	let unsubscribeInput: (() => void) | undefined;

	const touch = (): void => {
		lastActivity = Date.now();
	};

	const connected = (): boolean => pi.getActiveTools().some((name) => CONNECTED_TOOL_NAMES.has(name));

	const park = (ctx: ExtensionContext): void => {
		const sessionFile = ctx.sessionManager.getSessionFile();
		if (sessionFile === undefined) return;
		parking = true;
		const record: ParkRecord = {
			cwd: ctx.cwd,
			title: pi.getSessionName() ?? basename(ctx.cwd),
			sessionFile,
			argv: relaunchArgs(process.argv.slice(2), sessionFile, ctx.model, pi.getThinkingLevel()),
		};
		const draft = ctx.ui.getEditorText();
		if (draft) writeFileSync(draftFile, draft);
		const resume = resumeCommand(process.argv.slice(2), {
			cwd: ctx.cwd,
			sessionFile,
			sessionId: ctx.sessionManager.getSessionId(),
			sessionDir: ctx.sessionManager.getSessionDir(),
			agentDir: getAgentDir(),
		}, process.cwd());
		if (resume) writeFileSync(resumeFile, [ctx.cwd, ...resume].join("\0"));
		else rmSync(resumeFile, { force: true });
		const cliMode = parseArgs(process.argv.slice(2)).tuiMode;
		const mode = (cliMode ?? pi.getSettings().tuiMode) === "regular" ? "regular" : "fullscreen";
		const thinking = pi.getThinkingLevel();
		const model = ctx.model ? `${ctx.model.id}${thinking && thinking !== "off" ? ` • ${thinking}` : ""}` : "";
		writeFileSync(cardFile, encodeParkCard({
			mode,
			title: record.title,
			cwd: ctx.cwd,
			model,
			...lastExchange(ctx.sessionManager.getBranch()),
		}));
		writeFileSync(parkFile, encodeParkRecord(record));
		ctx.shutdown();
	};

	const stopWatching = (): void => {
		if (timer !== undefined) clearInterval(timer);
		timer = undefined;
		unsubscribeInput?.();
		unsubscribeInput = undefined;
	};

	const tick = (ctx: ExtensionContext, thresholdMs: number): void => {
		if (!autoPark || parking || agentRunning || promptOpen || !ctx.isIdle() || ctx.hasPendingMessages()) return;
		if (Date.now() - lastActivity < thresholdMs) return;
		if (ctx.sessionManager.getSessionFile() === undefined || connected()) return;
		park(ctx);
	};

	pi.registerCommand("park", {
		description: "Park now (frees memory; type to wake it). /park off|on toggles auto-park",
		handler: async (args, ctx) => {
			if (ctx.mode !== "tui") return;
			const name = args.trim();
			if (name === "off" || name === "on") {
				autoPark = name === "on";
				ctx.ui.notify(autoPark ? "Auto-park on" : "Auto-park off for this session", "info");
				return;
			}
			if (ctx.sessionManager.getSessionFile() === undefined) {
				ctx.ui.notify("This session is not persisted (--no-session), so it cannot be parked", "error");
				return;
			}
			if (connected()) {
				const proceed = await ctx.ui.confirm(
					"Park a connected session?",
					"This session is connected to Slack or the Pinet mesh. While parked it looks disconnected: scheduled wake-ups will not reach it and the broker may reassign its threads.",
				);
				if (!proceed) return;
			}
			if (name) pi.setSessionName(name);
			if (!ctx.isIdle()) {
				ctx.ui.notify("Parking once the agent finishes", "info");
				await ctx.waitForIdle();
			}
			if (ctx.hasPendingMessages()) {
				ctx.ui.notify("Queued messages are waiting, so Pi was not parked", "warning");
				return;
			}
			park(ctx);
		},
	});

	pi.on("session_start", (_event, ctx) => {
		stopWatching();
		parking = false;
		touch();
		if (ctx.mode !== "tui") {
			hold?.release();
			return;
		}
		// Other extensions replace the editor and footer in their own session_start handlers;
		// the first frame drawn after those have run is the finished screen.
		if (hold) setTimeout(() => hold.releaseAfterNextFrame(), 0);
		writeFileSync(startedFile, "");
		if (existsSync(draftFile)) {
			// Pi reads typing while it loads, so the editor may already hold what the user typed
			// after waking it. The draft, which ends with the key that woke Pi, goes before that.
			ctx.ui.setEditorText(readFileSync(draftFile, "utf8") + ctx.ui.getEditorText());
			unlinkSync(draftFile);
		}
		unsubscribeInput = ctx.ui.onTerminalInput(() => {
			touch();
			return undefined;
		});
		const minutes = Number(pi.getFlag("park-after") ?? DEFAULT_PARK_AFTER_MINUTES);
		if (Number.isFinite(minutes) && minutes > 0) {
			timer = setInterval(() => tick(ctx, minutes * 60_000), AUTO_PARK_TICK_MS);
		}
	});
	pi.on("session_shutdown", () => {
		hold?.release();
		stopWatching();
	});
	pi.on("input", () => touch());
	pi.on("agent_start", () => {
		agentRunning = true;
	});
	pi.on("agent_settled", () => {
		agentRunning = false;
		touch();
	});
	pi.on("ui_prompt_start", () => {
		promptOpen = true;
	});
	pi.on("ui_prompt_end", () => {
		promptOpen = false;
		touch();
	});
});
