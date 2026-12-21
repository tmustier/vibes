import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import park, { decodeParkRecord, encodeParkRecord, holdFirstFrames, relaunchArgs, resumeCommand } from "../extensions/park.ts";
import { cardText, cardVariants, encodeParkCard, grey, promptOf, renderArc, sessionArc, styleOf, terminalSafe, traceRendererLoaded, withoutDirectives } from "../lib/park-card.ts";
import { homedir } from "node:os";

// Pi's live theme, which the card draws with as it does inside Pi.
assert.equal(await traceRendererLoaded, true, "Traceline's renderer loads from pine-of-glass");
const { initTheme, theme } = await import(new URL("../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js", import.meta.url).href);
initTheme("dark", false);

const WRAPPER = new URL("../scripts/pi-park", import.meta.url).pathname;
// The park wrapper reads feature choices from the agent directory; keep the host's out of the test.
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "park-agent-"));

test("relaunchArgs keeps runtime flags and drops session selection and prompts", () => {
	const argv = relaunchArgs(
		[
			"--continue",
			"--name",
			"old-name",
			"--model",
			"anthropic/claude-x:high",
			"--extension",
			"./a.ts",
			"-e",
			"./b.ts",
			"--tools",
			"read,bash",
			"--append-system-prompt",
			"line1\nline2",
			"--recap-idle-seconds",
			"30",
			"--recap-disable",
			"--approve",
			"@notes.md",
			"initial prompt text",
		],
		"/sessions/s.jsonl",
		{ provider: "openai-codex", id: "gpt-6-sol" },
		"medium",
	);
	assert.deepEqual(argv, [
		"--model",
		"openai-codex/gpt-6-sol",
		"--thinking",
		"medium",
		"--append-system-prompt",
		"line1\nline2",
		"--tools",
		"read,bash",
		"--extension",
		"./a.ts",
		"--extension",
		"./b.ts",
		"--approve",
		"--recap-idle-seconds",
		"30",
		"--recap-disable",
		"--session",
		"/sessions/s.jsonl",
	]);
});

test("relaunchArgs pins the parked model instead of the original --model flag", () => {
	const argv = relaunchArgs(["--model", "sonnet"], "/s.jsonl", { provider: "anthropic", id: "claude-opus" }, "high");
	assert.deepEqual(argv, ["--model", "anthropic/claude-opus", "--thinking", "high", "--session", "/s.jsonl"]);
	assert.deepEqual(relaunchArgs([], "/s.jsonl", undefined, undefined), ["--session", "/s.jsonl"]);
});

function fakeStream() {
	const written = [];
	return { written, write(chunk) { written.push(chunk); return true; } };
}

test("holdFirstFrames keeps the placeholder up from Pi's clear until the frame after release", () => {
	const stream = fakeStream();
	const original = stream.write;
	const hold = holdFirstFrames(stream, 60_000);
	stream.write("\x1b[?2004h");
	stream.write("\x1b[?1049h\x1b[2J\x1b[H");
	stream.write("\x1b[?2026hbare editor\x1b[?2026l");
	hold.releaseAfterNextFrame();
	stream.write("\x1b[?2026hhud editor\x1b[?2026l");
	stream.write("\x1b[?2026hlater\x1b[?2026l");
	assert.deepEqual(stream.written, [
		"\x1b[?2004h",
		"\x1b[?2026h\x1b[?1049h\x1b[2J\x1b[H",
		"\x1b[?2026hbare editor",
		"\x1b[?2026hhud editor\x1b[?2026l",
		"\x1b[?2026hlater\x1b[?2026l",
	]);
	assert.equal(stream.write, original, "the stream is restored once released");
	hold.release();
	assert.equal(stream.written.length, 5, "a second release writes nothing");
});

test("holdFirstFrames ends synchronized output itself on release or after its limit", async () => {
	const stream = fakeStream();
	holdFirstFrames(stream, 5);
	stream.write("\x1b[?1049h");
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(stream.written.at(-1), "\x1b[?2026l");
	const early = fakeStream();
	const hold = holdFirstFrames(early, 60_000);
	early.write("\x1b[?1049h");
	early.write("frame\x1b[?2026l");
	hold.release();
	assert.deepEqual(early.written, ["\x1b[?2026h\x1b[?1049h", "frame", "\x1b[?2026l"]);
});

test("holdFirstFrames never starts holding when Pi did not enter the alternate screen first", () => {
	const stream = fakeStream();
	const original = stream.write;
	const hold = holdFirstFrames(stream, 60_000);
	stream.write("printed output\n");
	hold.releaseAfterNextFrame();
	stream.write("\x1b[?1049h");
	assert.deepEqual(stream.written, ["printed output\n", "\x1b[?1049h"]);
	assert.equal(stream.write, original);
});

test("resumeCommand matches the command Pi reports to the terminal while it runs", () => {
	const session = {
		cwd: "/work",
		sessionFile: "/home/agent/sessions/--work--/2026_01a27f32.jsonl",
		sessionId: "01a27f32-6112-7474-8223-0e9535c14a64",
		sessionDir: "/home/agent/sessions/--work--",
		agentDir: join(homedir(), ".pi", "agent"),
	};
	// Rex's built-in rule trusts exactly `pi --session <uuid>`.
	assert.deepEqual(resumeCommand(["--continue", "--model", "a/b", "--park-after", "5"], session, "/work"), [
		"pi",
		"--session",
		"01a27f32-6112-7474-8223-0e9535c14a64",
	]);
	// Restrictions come back, as typed, so a session never resumes with fewer of them.
	assert.deepEqual(resumeCommand(["--no-tools", "-e", "./ext.ts"], session, "/work"), [
		"pi",
		"--session",
		"01a27f32-6112-7474-8223-0e9535c14a64",
		"--no-tools",
		"-e",
		"./ext.ts",
	]);
	assert.equal(resumeCommand(["-e", "./ext.ts"], session, "/elsewhere"), undefined);
	// A file outside the session directory goes by its path; a custom agent dir is named.
	assert.deepEqual(resumeCommand([], { ...session, sessionFile: "/tmp/s.jsonl", agentDir: "/agent" }, "/work"), [
		"pi",
		"--agent-dir",
		"/agent",
		"--session",
		"/tmp/s.jsonl",
	]);
});

test("park record survives a NUL-separated round trip", () => {
	const record = { cwd: "/w", title: "deal x", sessionFile: "/s.jsonl", argv: ["--session", "/s.jsonl"] };
	const encoded = encodeParkRecord(record);
	assert.equal(encoded.endsWith("\0"), false);
	assert.deepEqual(decodeParkRecord(encoded), record);
});

function fakePi(env) {
	const events = new Map();
	const flags = new Map();
	return {
		events,
		flags,
		activeTools: [],
		sessionName: undefined,
		on(name, handler) {
			events.set(name, handler);
		},
		registerCommand(name, options) {
			this.command = options.handler;
		},
		registerFlag(name, options) {
			flags.set(name, options.default);
		},
		getFlag(name) {
			return flags.get(name);
		},
		getActiveTools() {
			return this.activeTools;
		},
		getSessionName() {
			return this.sessionName;
		},
		setSessionName(name) {
			this.sessionName = name;
		},
		getThinkingLevel() {
			return "medium";
		},
		getSettings() {
			return this.settings ?? {};
		},
		registerToolRenderer() {},
	};
}

function fakeCtx(overrides = {}) {
	const notices = [];
	return {
		notices,
		mode: "tui",
		cwd: "/work",
		model: { provider: "p", id: "m", reasoning: true },
		shutdowns: 0,
		editorText: "",
		confirmAnswer: true,
		sessionManager: {
			getSessionFile: () => "/sessions/s.jsonl",
			getSessionId: () => "01a27f32-6112-7474-8223-0e9535c14a64",
			getSessionDir: () => "/sessions",
			getBranch: () => overrides.branch ?? [],
		},
		isIdle: () => true,
		hasPendingMessages: () => false,
		waitForIdle: async () => {},
		shutdown() {
			this.shutdowns += 1;
		},
		hasUI: true,
		ui: {
			theme,
			notify: (message, type) => notices.push({ message, type }),
			confirm: async () => overrides.confirmAnswer ?? true,
			getEditorText() {
				return overrides.editorText ?? "";
			},
			setEditorText(text) {
				overrides.restored = text;
			},
			onTerminalInput: () => () => {},
		},
		...overrides,
	};
}

function withWrapperEnv(fn) {
	const dir = mkdtempSync(join(tmpdir(), "park-test-"));
	const parkFile = join(dir, "park");
	const saved = { ...process.env };
	process.env.PI_PARK_FILE = parkFile;
	process.env.PI_PARK_WRAPPER_PID = String(process.ppid);
	try {
		return fn(parkFile);
	} finally {
		process.env = saved;
	}
}

test("/park explains the launcher requirement when started directly or inside another Pi", async () => {
	delete process.env.PI_PARK_FILE;
	const pi = fakePi();
	park(pi);
	const ctx = fakeCtx();
	await pi.command("", ctx);
	assert.equal(ctx.shutdowns, 0);
	assert.match(ctx.notices[0].message, /started without its launcher/);
	assert.ok(ctx.notices[0].message.includes(WRAPPER));

	await withWrapperEnv(async (parkFile) => {
		process.env.PI_PARK_WRAPPER_PID = String(process.pid);
		const nested = fakePi();
		park(nested);
		const ctx = fakeCtx();
		await nested.command("", ctx);
		assert.equal(ctx.shutdowns, 0);
		assert.match(ctx.notices[0].message, /started without its launcher/);
		assert.equal(existsSync(parkFile), false, "a nested Pi must not write its parent's park record");
	});
});

test("/park refuses a session that is not persisted", async () => {
	await withWrapperEnv(async () => {
		const wrappedPi = fakePi();
		park(wrappedPi);
		const ephemeral = fakeCtx({ sessionManager: { getSessionFile: () => undefined } });
		await wrappedPi.command("", ephemeral);
		assert.equal(ephemeral.shutdowns, 0);
		assert.match(ephemeral.notices[0].message, /not persisted/);
	});
});

test("/park writes the record, names the session, and shuts down", async () => {
	await withWrapperEnv(async (parkFile) => {
		const pi = fakePi();
		park(pi);
		const message = (role, content) => ({ type: "message", message: { role, content } });
		const ctx = fakeCtx({
			editorText: "half-typed",
			branch: [
				message("user", "first question"),
				message("assistant", [{ type: "text", text: "first answer" }]),
				message("user", [{ type: "text", text: "## Draft the\n**follow-up** email" }]),
				message("assistant", [{ type: "toolCall", name: "read" }]),
				message("assistant", [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "Here is the\n\n- draft\x1b[31m" }]),
			],
		});
		await pi.command("deal follow-up", ctx);
		assert.equal(ctx.shutdowns, 1);
		assert.equal(pi.sessionName, "deal follow-up");
		const record = decodeParkRecord(readFileSync(parkFile, "utf8"));
		assert.equal(record.cwd, "/work");
		assert.equal(record.title, "deal follow-up");
		assert.equal(record.sessionFile, "/sessions/s.jsonl");
		assert.deepEqual(record.argv.slice(-2), ["--session", "/sessions/s.jsonl"]);
		assert.equal(readFileSync(`${parkFile}.draft`, "utf8"), "half-typed");
		const card = readFileSync(`${parkFile}.card`, "utf8").split("\0");
		assert.deepEqual(card.slice(0, 5), ["3", "fullscreen", "deal follow-up", "/work", "m • medium"]);
		// The theme's border, user message band, user text and muted colours, as greys.
		assert.equal(card.length, 9);
		// 24-bit or 256 colours, as the terminal supports: CI has no truecolor.
		for (const style of card.slice(5)) assert.match(style, /^(?:\x1b\[[0-9;]*m)+$/);
		assert.match(card[5], /^\x1b\[38;(?:2;(\d+);\1;\1|5;(?:23[2-9]|24\d|25[0-5]))m$/, "the border is grey");
		assert.match(card[6], /^\x1b\[48;(?:2;(\d+);\1;\1|5;(?:23[2-9]|24\d|25[0-5]))m$/, "the band is grey");
		// The arc, drawn ahead at each width: the first prompt, then the latest exchange.
		const parts = readFileSync(`${parkFile}.card.d/80`, "utf8").split("\0").map((part) => plain(part));
		// The short latest prompt brings the end of the reply it answers.
		assert.deepEqual(parts.map((part) => part[0]), ["F", "C", "U", "T", "R"]);
		assert.match(parts[0], /first question/);
		assert.match(parts[1], /first answer/);
		assert.match(parts[2], /Draft the\s+follow-up email/);
		assert.match(parts[3], /▏ › read/);
		assert.match(parts[4], /Here is the\n\n\s*- draft/);
		assert.equal(/\x1b\[31m/.test(readFileSync(`${parkFile}.card.d/80`, "utf8")), false, "the reply's own escape codes are dropped");
		assert.deepEqual(readFileSync(`${parkFile}.resume`, "utf8").split("\0"), [
			"/work",
			"pi",
			"--agent-dir",
			process.env.PI_CODING_AGENT_DIR,
			"--session",
			"01a27f32-6112-7474-8223-0e9535c14a64",
		]);

		// The launcher's waiter adds the key that woke Pi to the draft; Pi read more typing as it loaded.
		writeFileSync(`${parkFile}.draft`, "half-typed a");
		const restored = { editorText: "nd more" };
		assert.equal(existsSync(`${parkFile}.started`), false);
		pi.events.get("session_start")({ reason: "startup" }, fakeCtx(restored));
		assert.equal(existsSync(`${parkFile}.started`), true, "tells the launcher Pi has started");
		assert.equal(restored.restored, "half-typed and more");
		assert.equal(existsSync(`${parkFile}.draft`), false);
		pi.events.get("session_shutdown")({}, fakeCtx());
	});
});

test("/park records the tui mode the relaunched Pi will use", async () => {
	for (const [argv, settings, mode] of [
		[[], { tuiMode: "regular" }, "regular"],
		[["--tui-mode", "fullscreen"], { tuiMode: "regular" }, "fullscreen"],
		[["--tui-mode", "regular"], {}, "regular"],
	]) {
		await withWrapperEnv(async (parkFile) => {
			const savedArgv = process.argv;
			process.argv = [savedArgv[0], "pi", ...argv];
			try {
				const pi = fakePi();
				pi.settings = settings;
				park(pi);
				await pi.command("", fakeCtx());
				assert.equal(readFileSync(`${parkFile}.card`, "utf8").split("\0")[1], mode);
			} finally {
				process.argv = savedArgv;
			}
		});
	}
});

test("card text is one plain line without control characters", () => {
	assert.equal(cardText("# Title\n\n> quote\n1. **one**\n```ts\ncode()\n```\n\x1b]0;evil\x07\u009b2J"), "Title quote one code() ]0;evil 2J");
	assert.equal(cardText("abcdef", 4), "abc…");
});

const message = (role, content, extra = {}) => ({ type: "message", message: { role, content, ...extra } });
const call = (id, name, args) => ({ type: "toolCall", id, name, arguments: args });

test("the arc is the first prompt, a count of the exchanges between, and the latest exchange", () => {
	assert.deepEqual(sessionArc([], "/repo"), []);
	const arc = sessionArc([
		message("user", "Fix the card"),
		message("assistant", [{ type: "text", text: "Fixed." }], { stopReason: "stop" }),
		message("user", "now the tests"),
		message("assistant", [{ type: "text", text: "Done too." }], { stopReason: "stop" }),
		message("user", "and push it please, then tell me which commit it went out in, and whether CI passed on main"),
		message("assistant", [{ type: "text", text: "Pushing." }, call("c1", "bash", { command: "git push" })], { stopReason: "toolUse" }),
		message("toolResult", [{ type: "text", text: "ok" }], { toolCallId: "c1" }),
		// A prompt sent while Pi ran joins the exchange; it does not start one.
		message("user", "also tag it"),
		message("assistant", [{ type: "text", text: "Pushed 906fa59 and tagged it." }], { stopReason: "stop" }),
	], "/repo");
	assert.deepEqual(arc, [
		{ kind: "first", text: "Fix the card" },
		{ kind: "gap", count: 1 },
		{ kind: "user", text: "and push it please, then tell me which commit it went out in, and whether CI passed on main" },
		{ kind: "text", text: "Pushing." },
		{ kind: "tool", id: "c1", name: "bash", args: { command: "git push" }, result: { content: [{ type: "text", text: "ok" }], details: undefined, isError: undefined } },
		{ kind: "user", text: "also tag it" },
		{ kind: "reply", text: "Pushed 906fa59 and tagged it." },
	]);
});

test("a short latest prompt brings the end of the reply it answers", () => {
	const arc = sessionArc([
		message("user", "Send the podcast to Masha?"),
		message("assistant", [{ type: "text", text: "It is ready.\nSend it now without a caption?" }], { stopReason: "stop" }),
		message("user", "yes"),
		message("assistant", [{ type: "text", text: "Sent." }], { stopReason: "stop" }),
	], "/repo");
	assert.deepEqual(arc.map((item) => item.kind), ["first", "context", "user", "reply"]);
	assert.equal(arc[1].text, "It is ready.\nSend it now without a caption?");
});

test("prompts other agents send are notices, and the latest exchange starts at the user's own", () => {
	assert.deepEqual(promptOf("RALPH LOOP CYCLE: 3"), { text: "Ralph loop cycle", automated: true });
	assert.deepEqual(promptOf("New Slack messages:\n[thread 1] hi\n[thread 2] yo"), { text: "2 Slack messages", automated: false });
	assert.deepEqual(promptOf('<skill name="tmux" location="x">body</skill>\nopen a pane'), { text: "/skill:tmux open a pane", automated: false });
	const arc = sessionArc([
		message("user", "Watch the build"),
		message("assistant", [{ type: "text", text: "Watching." }], { stopReason: "stop" }),
		{ type: "custom_message", display: true, content: "<wut_watchdog>\nThe build finished." },
		message("assistant", [{ type: "text", text: "It passed." }], { stopReason: "stop" }),
	], "/repo");
	assert.deepEqual(arc.map((item) => item.kind), ["user", "text", "notice", "reply"]);
	assert.equal(arc[2].text, "The build finished.");
});

test("a long exchange keeps its latest steps and counts the rest", () => {
	const steps = Array.from({ length: 30 }, (_, i) => message("assistant", [call(`c${i}`, "bash", { command: `step ${i}` })], { stopReason: "toolUse" }));
	const arc = sessionArc([message("user", "Run every step"), ...steps, message("assistant", [{ type: "text", text: "done" }], { stopReason: "stop" })], "/repo");
	assert.deepEqual(arc.slice(0, 2), [{ kind: "user", text: "Run every step" }, { kind: "more", count: 14 }]);
	assert.equal(arc.filter((item) => item.kind === "tool").length, 16);
	assert.deepEqual(arc.at(-2).args, { command: "step 29" });
});

test("directives show their title", () => {
	assert.equal(withoutDirectives('Sent.\n::browser-complete{title="Sent the file"}\n::done\nBye'), "Sent.\n_Sent the file_\n\nBye");
});

const plain = (text) => text.replace(/\x1b\[[0-9;:]*m|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "");

test("the arc draws with Pi's Markdown and traceline's rows, one part per row, fitted to the width", () => {
	const arc = sessionArc([
		message("user", "Ship it"),
		message("assistant", [call("c1", "read", { path: "/repo/notes.md" }), call("c2", "bash", { command: "npm test" })], { stopReason: "toolUse" }),
		message("toolResult", [{ type: "text", text: "x\n".repeat(200) }], { toolCallId: "c1" }),
		message("toolResult", [{ type: "text", text: "fail" }], { toolCallId: "c2", isError: true }),
		message("assistant", [{ type: "text", text: "Tests **failed**:\n\n- one\n- two" }], { stopReason: "stop" }),
	], "/repo");
	const parts = renderArc(arc, 40, { theme, cwd: "/repo" });
	assert.deepEqual(parts.map((part) => part[0]), ["U", "T", "T", "R"]);
	const text = parts.map(plain);
	assert.match(text[1], /▏ › read \.\/notes\.md +0\.4k ch/);
	assert.match(text[2], /\$ npm test/);
	assert.match(text[3], /Tests failed:\n\n\s*- one\n\s*- two/);
	for (const part of parts) for (const line of part.slice(2).split("\n")) assert.ok(plain(line).length <= 40, line);
	const variants = cardVariants(arc, { theme, cwd: "/repo" }, [30, 60]);
	assert.deepEqual([...variants.keys()], [30, 60]);
	assert.equal(variants.get(60).split("\0").length, 4);
});

test("the card keeps only colours and links from session text, which can carry any control sequence", () => {
	assert.equal(terminalSafe("a\x1b[1mb\x1b[22m\x1b]8;;https://x\x07L\x1b]8;;\x07\x1b]0;title\x07\x1b[2J\x9b2J\x07\tc"), "a\x1b[1mb\x1b[22m\x1b]8;;https://x\x07L\x1b]8;;\x07]0;title[2J2Jc");
	const evil = "\x1b]0;pwned\x07\x1b[2J\x9b2J";
	const arc = sessionArc([
		message("user", `go${evil}`),
		message("assistant", [call("a", "bash", { command: `echo ${evil}` }), call("b", "mystery", { title: `t${evil}` })], { stopReason: "toolUse" }),
		message("toolResult", [{ type: "text", text: `out${evil}` }], { toolCallId: "a" }),
		message("assistant", [{ type: "text", text: `done${evil}` }], { stopReason: "stop" }),
	], "/r");
	const drawn = renderArc(arc, 60, { theme, cwd: "/r" }).join("\n");
	assert.equal(/\x1b\]0|\x1b\[2J|\x9b|pwned\x07/.test(drawn), false);
});

test("card styles are plain SGR sequences, greyed, and the card header encodes in the waiter's field order", () => {
	assert.equal(styleOf((text) => `\x1b[38;2;1;2;3m${text}\x1b[39m`), "\x1b[38;2;1;2;3m");
	assert.equal(styleOf((text) => `\x1b]0;x\x07${text}`), "");
	assert.equal(styleOf(() => { throw new Error("no theme"); }), "");
	assert.match(grey("\x1b[48;2;200;40;40m"), /^\x1b\[48;2;(\d+);\1;\1m$/);
	// The system theme's 256 and basic colours grey too: the terminal's own 16 become a mid grey.
	assert.equal(grey("\x1b[38;5;5m"), "\x1b[38;5;244m");
	assert.equal(grey("\x1b[38;5;196m\x1b[48;5;250m"), "\x1b[38;5;239m\x1b[48;5;250m");
	assert.equal(grey("\x1b[35m\x1b[2m"), "\x1b[38;5;244m\x1b[2m");
	const encoded = encodeParkCard({ mode: "fullscreen", name: "Name\x1b", cwd: "/repo", model: "m • high", style: { border: "B", userBg: "U", userText: "T", muted: "M" } });
	assert.deepEqual(encoded.split("\0"), ["3", "fullscreen", "Name", "/repo", "m • high", "B", "U", "T", "M"]);
});

test("/park asks before parking a Slack or Pinet connected session", async () => {
	await withWrapperEnv(async () => {
		const pi = fakePi();
		park(pi);
		pi.activeTools = ["read", "pinet"];
		const declined = fakeCtx({ confirmAnswer: false });
		await pi.command("", declined);
		assert.equal(declined.shutdowns, 0);
		const accepted = fakeCtx({ confirmAnswer: true });
		await pi.command("", accepted);
		assert.equal(accepted.shutdowns, 1);
	});
});

test("/park waits for the agent and gives up when messages are queued", async () => {
	await withWrapperEnv(async () => {
		const pi = fakePi();
		park(pi);
		let idle = false;
		const ctx = fakeCtx({
			isIdle: () => idle,
			waitForIdle: async () => {
				idle = true;
			},
			hasPendingMessages: () => true,
		});
		await pi.command("", ctx);
		assert.equal(ctx.shutdowns, 0);
		assert.match(ctx.notices.at(-1).message, /Queued messages/);
	});
});

test("auto-park defaults to 60 idle minutes and fires only when user, agent, and UI are all idle", async () => {
	await withWrapperEnv(async () => {
		const pi = fakePi();
		park(pi);
		assert.equal(pi.flags.get("park-after"), "60");
		const ctx = fakeCtx();
		const intervals = [];
		const realSetInterval = globalThis.setInterval;
		globalThis.setInterval = (fn, ms) => {
			intervals.push({ fn, ms });
			return 1;
		};
		const realClearInterval = globalThis.clearInterval;
		globalThis.clearInterval = () => {};
		const realNow = Date.now;
		let now = 1_000_000;
		Date.now = () => now;
		try {
			pi.events.get("session_start")({ reason: "startup" }, ctx);
			assert.equal(intervals.length, 1);
			const tick = intervals[0].fn;

			tick();
			assert.equal(ctx.shutdowns, 0, "not idle long enough");
			now += 61 * 60_000;
			pi.events.get("agent_start")({}, ctx);
			tick();
			assert.equal(ctx.shutdowns, 0, "agent running");
			pi.events.get("agent_settled")({}, ctx);
			tick();
			assert.equal(ctx.shutdowns, 0, "settlement counts as activity");
			now += 61 * 60_000;
			pi.events.get("ui_prompt_start")({}, ctx);
			tick();
			assert.equal(ctx.shutdowns, 0, "dialog open");
			pi.events.get("ui_prompt_end")({}, ctx);
			now += 61 * 60_000;
			pi.activeTools = ["slack"];
			tick();
			assert.equal(ctx.shutdowns, 0, "connected sessions never auto-park");
			pi.activeTools = [];
			await pi.command("off", ctx);
			tick();
			assert.equal(ctx.shutdowns, 0, "/park off disables auto-park");
			await pi.command("on", ctx);
			tick();
			assert.equal(ctx.shutdowns, 1);
			tick();
			assert.equal(ctx.shutdowns, 1, "parks once");
		} finally {
			globalThis.setInterval = realSetInterval;
			globalThis.clearInterval = realClearInterval;
			Date.now = realNow;
		}
	});
});

test("wrapper keeps the terminal, relaunches on the parked session, and passes exit codes through", async () => {
	const dir = mkdtempSync(join(tmpdir(), "park-wrapper-"));
	const fakeDir = join(dir, "fake");
	const wrapDir = join(dir, "wrap");
	const workDir = join(dir, "work");
	for (const d of [fakeDir, wrapDir, workDir]) mkdirSync(d);
	symlinkSync(WRAPPER, join(wrapDir, "pi"));
	const log = join(dir, "log");
	const fake = join(fakeDir, "pi");
	writeFileSync(
		fake,
		`#!/bin/zsh
print -r -- "ppid=$PPID wrapper=$PI_PARK_WRAPPER_PID cwd=$PWD args=\${(j:|:)@}" >> "${log}"
if [[ ! -e "${log}.parked" ]]; then
	touch "${log}.parked"
	printf '%s' "${workDir}"$'\\0'"title"$'\\0'"/s.jsonl"$'\\0'"--model"$'\\0'"p/m"$'\\0'"--session"$'\\0'"/s.jsonl" > "$PI_PARK_FILE"
	print -r -- "$PI_PARK_FILE" > "${log}.parkfile"
	exit 0
fi
exit 7
`,
	);
	chmodSync(fake, 0o755);

	const child = spawn(join(wrapDir, "pi"), ["--foo", "bar"], {
		cwd: dir,
		env: { ...process.env, PATH: `${wrapDir}:${fakeDir}:${process.env.PATH}`, TERM: "xterm" },
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stdout = "";
	child.stdout.on("data", (chunk) => {
		stdout += chunk;
	});
	const parkFile = await new Promise((resolve) => {
		const poll = setInterval(() => {
			if (!existsSync(`${log}.parkfile`)) return;
			clearInterval(poll);
			resolve(readFileSync(`${log}.parkfile`, "utf8").trim());
		}, 50);
	});
	await new Promise((resolve) => setTimeout(resolve, 300));
	assert.match(stdout, /⏸ parked/);
	writeFileSync(`${parkFile}.wake`, "");
	const code = await new Promise((resolve) => child.on("exit", resolve));
	assert.equal(code, 7);
	const runs = readFileSync(log, "utf8").trim().split("\n");
	assert.equal(runs.length, 2);
	assert.match(runs[0], /args=--foo\|bar$/);
	assert.match(runs[1], new RegExp(`cwd=${workDir} args=--model\\|p/m\\|--session\\|/s.jsonl$`));
	const wrapperPid = runs[0].match(/wrapper=(\d+)/)[1];
	assert.equal(runs[1].match(/ppid=(\d+)/)[1], wrapperPid);
	assert.equal(existsSync(parkFile), false);
	assert.equal(existsSync(`${parkFile}.wake`), false);
});
