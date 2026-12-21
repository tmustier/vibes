import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import park, { cardText, decodeParkRecord, encodeParkRecord, holdFirstFrames, lastExchange, relaunchArgs, resumeCommand } from "../extensions/park.ts";
import { homedir } from "node:os";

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
	};
}

function fakeCtx(overrides = {}) {
	const notices = [];
	return {
		notices,
		mode: "tui",
		cwd: "/work",
		model: { provider: "p", id: "m" },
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
		ui: {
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
		assert.deepEqual(readFileSync(`${parkFile}.card`, "utf8").split("\0"), [
			"fullscreen",
			"deal follow-up",
			"/work",
			"m • medium",
			"Draft the follow-up email",
			"Here is the draft [31m",
		]);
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
				assert.equal(readFileSync(`${parkFile}.card`, "utf8").split("\0")[0], mode);
			} finally {
				process.argv = savedArgv;
			}
		});
	}
});

test("card text is one plain line without control characters", () => {
	assert.equal(cardText("# Title\n\n> quote\n1. **one**\n```ts\ncode()\n```\n\x1b]0;evil\x07\u009b2J"), "Title quote one code() ]0;evil 2J");
	assert.equal(cardText("abcdef", 4), "abc…");
	assert.deepEqual(lastExchange([]), { prompt: "", reply: "" });
	assert.deepEqual(
		lastExchange([
			{ type: "message", message: { role: "user", content: "old" } },
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "old reply" }] } },
			{ type: "compaction", summary: "x" },
			{ type: "message", message: { role: "user", content: "new, unanswered" } },
		]),
		{ prompt: "new, unanswered", reply: "" },
	);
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
