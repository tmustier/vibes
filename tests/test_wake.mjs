import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import wake, { dueReason, launcherConditions, parseDelay, pendingWakes } from "../extensions/wake.ts";

const WRAPPER = new URL("../scripts/pi-park", import.meta.url).pathname;
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "wake-agent-"));

test("parseDelay reads compound delays and rejects anything else", () => {
	assert.equal(parseDelay("90"), 90_000);
	assert.equal(parseDelay("30s"), 30_000);
	assert.equal(parseDelay("1h30m"), 5_400_000);
	assert.equal(parseDelay("2d"), 172_800_000);
	assert.throws(() => parseDelay("soon"));
	assert.throws(() => parseDelay("10m later"));
});

test("pendingWakes replays adds and completions on the branch", () => {
	const add = (id) => ({ type: "custom", customType: "wake", data: { op: "add", wake: { id, note: id, createdAt: 0 } } });
	const done = (id) => ({ type: "custom", customType: "wake", data: { op: "done", id, reason: "x" } });
	const ids = pendingWakes([add("a"), { type: "message" }, add("b"), done("a"), add("c")]).map((w) => w.id);
	assert.deepEqual(ids, ["b", "c"]);
});

test("launcherConditions gives the launcher the earliest time and every watch", () => {
	assert.equal(launcherConditions([]), "");
	const text = launcherConditions([
		{ id: "a", note: "", createdAt: 0, at: 5_000_500 },
		{ id: "b", note: "", createdAt: 0, at: 2_000_000, pid: 42 },
		{ id: "c", note: "", createdAt: 0, path: "/tmp/x y" },
	]);
	assert.equal(text, "at 2000\npid 42\npath /tmp/x y\n");
});

test("dueReason: time, process exit, file, and deadline", () => {
	const dir = mkdtempSync(join(tmpdir(), "wake-due-"));
	assert.equal(dueReason({ at: 10 }, 9), undefined);
	assert.equal(dueReason({ at: 10 }, 10), "time reached");
	assert.equal(dueReason({ pid: process.pid }, 0), undefined);
	assert.equal(dueReason({ pid: 2 ** 22 + 12345 }, 0), `process ${2 ** 22 + 12345} exited`);
	assert.equal(dueReason({ path: join(dir, "flag") }, 0), undefined);
	writeFileSync(join(dir, "flag"), "");
	assert.match(dueReason({ path: join(dir, "flag") }, 0), /exists$/);
	assert.match(dueReason({ pid: process.pid, at: 5 }, 6), /deadline/);
});

function fakePi(entries = []) {
	const pi = {
		entries,
		messages: [],
		events: new Map(),
		on(name, handler) {
			this.events.set(name, handler);
		},
		registerTool(tool) {
			this.tool = tool;
		},
		registerCommand(_name, options) {
			this.command = options.handler;
		},
		appendEntry(customType, data) {
			this.entries.push({ type: "custom", customType, data });
		},
		sendMessage(message, options) {
			this.messages.push({ message, options });
		},
	};
	return pi;
}

const ctx = (pi, { persisted = true } = {}) => ({
	cwd: "/work",
	sessionManager: { getSessionFile: () => (persisted ? "/s.jsonl" : undefined), getBranch: () => pi.entries },
	ui: { notify: (message) => pi.notices?.push(message) },
});

const run = (pi, params, c = ctx(pi)) => pi.tool.execute("id", params, undefined, undefined, c);

test("a scheduled wake-up fires once with triggerTurn and is recorded done", async () => {
	const pi = fakePi();
	wake(pi);
	pi.events.get("session_start")({ reason: "startup" }, ctx(pi));
	const result = await run(pi, { action: "schedule", note: "check the build", delay: "0.05" });
	assert.match(result.content[0].text, /Scheduled w/);
	assert.equal(pi.messages.length, 0);
	await new Promise((r) => setTimeout(r, 150));
	assert.equal(pi.messages.length, 1);
	assert.match(pi.messages[0].message.content, /time reached.*check the build/);
	assert.deepEqual(pi.messages[0].options, { triggerTurn: true, deliverAs: "followUp" });
	assert.deepEqual(pendingWakes(pi.entries), []);
	assert.match((await run(pi, { action: "list" })).content[0].text, /No pending/);
	pi.events.get("session_shutdown")({}, ctx(pi));
});

test("wake-ups survive a restart, and one that came due meanwhile fires at session start", async () => {
	const first = fakePi();
	wake(first);
	first.events.get("session_start")({ reason: "startup" }, ctx(first));
	await run(first, { action: "schedule", note: "later", delay: "1h" });
	await run(first, { action: "schedule", note: "soon", delay: "0.05" });
	first.events.get("session_shutdown")({}, ctx(first));
	await new Promise((r) => setTimeout(r, 100));
	assert.equal(first.messages.length, 0, "a closed session's timer must not fire");

	const second = fakePi(first.entries);
	wake(second);
	second.events.get("session_start")({ reason: "resume" }, ctx(second));
	assert.equal(second.messages.length, 1);
	assert.match(second.messages[0].message.content, /soon/);
	assert.match((await run(second, { action: "list" })).content[0].text, /later/);
	second.events.get("session_shutdown")({}, ctx(second));
});

test("cancel, validation, and unpersisted sessions", async () => {
	const pi = fakePi();
	pi.notices = [];
	wake(pi);
	pi.events.get("session_start")({ reason: "startup" }, ctx(pi));
	await assert.rejects(run(pi, { action: "schedule", note: "x" }), /needs delay, at, pid or path/);
	await assert.rejects(run(pi, { action: "schedule", delay: "1m" }), /needs a note/);
	await assert.rejects(run(pi, { action: "schedule", note: "x", delay: "1m", at: "2030-01-01T00:00:00Z" }), /not both/);
	await assert.rejects(run(pi, { action: "schedule", note: "x", pid: 2 ** 22 + 12345 }), /not running/);
	await assert.rejects(run(pi, { action: "schedule", note: "x", delay: "1m" }, ctx(pi, { persisted: false })), /not persisted/);
	const scheduled = await run(pi, { action: "schedule", note: "x", path: "out/done" });
	const id = scheduled.content[0].text.match(/(w\w+):/)[1];
	assert.match(scheduled.content[0].text, /\/work\/out\/done/);
	await pi.command(`cancel ${id}`, ctx(pi));
	assert.deepEqual(pendingWakes(pi.entries), []);
	await assert.rejects(run(pi, { action: "cancel", id }), /No pending/);
	pi.events.get("session_shutdown")({}, ctx(pi));
});

test("under the park launcher, pending conditions are published for it and cleared when none remain", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wake-park-"));
	const saved = { ...process.env };
	process.env.PI_PARK_FILE = join(dir, "park");
	process.env.PI_PARK_WRAPPER_PID = String(process.ppid);
	try {
		const pi = fakePi();
		wake(pi);
		pi.events.get("session_start")({ reason: "startup" }, ctx(pi));
		const file = join(dir, "park.wakeon");
		assert.equal(existsSync(file), false);
		const result = await run(pi, { action: "schedule", note: "x", pid: process.pid, delay: "1h" });
		assert.match(readFileSync(file, "utf8"), new RegExp(`^at \\d+\\npid ${process.pid}\\n$`));
		await run(pi, { action: "cancel", id: result.content[0].text.match(/(w\w+):/)[1] });
		assert.equal(existsSync(file), false);
		pi.events.get("session_shutdown")({}, ctx(pi));
	} finally {
		process.env = saved;
	}
});

async function parkedWrapper(conditions) {
	const dir = mkdtempSync(join(tmpdir(), "wake-wrapper-"));
	const fakeDir = join(dir, "fake");
	const wrapDir = join(dir, "wrap");
	for (const d of [fakeDir, wrapDir]) mkdirSync(d);
	symlinkSync(WRAPPER, join(wrapDir, "pi"));
	const log = join(dir, "log");
	writeFileSync(
		join(fakeDir, "pi"),
		`#!/bin/zsh
print -r -- run >> "${log}"
if [[ ! -e "${log}.parked" ]]; then
	touch "${log}.parked"
	printf '%s' "${dir}"$'\\0'"title"$'\\0'"/s.jsonl"$'\\0'"--session"$'\\0'"/s.jsonl" > "$PI_PARK_FILE"
	print -r -- "$PI_PARK_FILE" > "${log}.parkfile"
	exit 0
fi
[[ -e "$PI_PARK_FILE.wakeon" ]] && print -r -- stale >> "${log}"
exit 3
`,
	);
	chmodSync(join(fakeDir, "pi"), 0o755);
	const child = spawn(join(wrapDir, "pi"), [], {
		cwd: dir,
		env: { ...process.env, PATH: `${wrapDir}:${fakeDir}:${process.env.PATH}`, TERM: "xterm" },
		stdio: ["ignore", "pipe", "pipe"],
	});
	const exited = new Promise((resolve) => child.on("exit", resolve));
	const parkFile = await new Promise((resolve) => {
		const poll = setInterval(() => {
			if (!existsSync(`${log}.parkfile`)) return;
			clearInterval(poll);
			resolve(readFileSync(`${log}.parkfile`, "utf8").trim());
		}, 50);
	});
	return { dir, parkFile, exited, child, runs: () => readFileSync(log, "utf8").trim().split("\n") };
}

test("the park launcher relaunches when a parked session's wake time arrives", async () => {
	const parked = await parkedWrapper();
	writeFileSync(`${parked.parkFile}.wakeon`, `at ${Math.floor(Date.now() / 1000) + 1}\n`);
	await new Promise((r) => setTimeout(r, 300));
	assert.deepEqual(parked.runs(), ["run"], "not due yet");
	assert.equal(await parked.exited, 3);
	assert.deepEqual(parked.runs(), ["run", "run"]);
});

test("the park launcher relaunches when a watched process exits or a watched file appears", async () => {
	const sleeper = spawn("sleep", ["30"], { stdio: "ignore" });
	const parked = await parkedWrapper();
	const flag = join(parked.dir, "flag file");
	writeFileSync(`${parked.parkFile}.wakeon`, `at ${Math.floor(Date.now() / 1000) + 3600}\npid ${sleeper.pid}\npath ${flag}\n`);
	await new Promise((r) => setTimeout(r, 2500));
	assert.deepEqual(parked.runs(), ["run"], "nothing due: process alive, file absent, time far");
	sleeper.kill();
	assert.equal(await parked.exited, 3);

	const parkedOnFile = await parkedWrapper();
	const other = join(parkedOnFile.dir, "flag file");
	writeFileSync(`${parkedOnFile.parkFile}.wakeon`, `path ${other}\n`);
	await new Promise((r) => setTimeout(r, 2500));
	assert.deepEqual(parkedOnFile.runs(), ["run"]);
	writeFileSync(other, "");
	assert.equal(await parkedOnFile.exited, 3);
	assert.deepEqual(parkedOnFile.runs(), ["run", "run"]);
});
