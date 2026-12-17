import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import updateStatus, {
  REQUIRED_UPDATE_JOBS,
  ensureUpdateJobs,
  fixRequest,
  reviewPromptCoolingDown,
  reviewRequest,
  startedWithTask,
  updateWarning,
  unseenNotes,
  updateIsRunning,
} from "../extensions/update-status.ts";

const day = 24 * 60 * 60 * 1000;
const now = Date.parse("2026-09-28T09:00:00Z");
const status = (overrides) => ({
  finishedAt: "2026-09-28T03:10:00Z",
  ok: true,
  log: "~/Library/Logs/pi-update.log",
  steps: [
    { name: "homebrew", ok: true, detail: "" },
    { name: "pi", ok: true, detail: "" },
  ],
  ...overrides,
});

assert.equal(updateWarning(status(), now), undefined);
assert.match(updateWarning(undefined, now), /aren't set up/);
assert.match(
  updateWarning(status({ ok: false, steps: [{ name: "homebrew", ok: true, detail: "" }, { name: "pi", ok: false, detail: "exit 1" }] }), now),
  /failed: pi\./,
);
assert.match(updateWarning(status({ finishedAt: new Date(now - 4 * day).toISOString() }), now), /ran on .*Mac was off.*catches up/);
assert.equal(updateWarning(status({ finishedAt: new Date(now - 2 * day).toISOString() }), now), undefined);
const failedPi = status({ ok: false, steps: [{ name: "homebrew", ok: true, detail: "" }, { name: "pi", ok: false, detail: "exit 1" }] });
assert.match(fixRequest(failedPi, "/s/1.jsonl"), /failed at: pi\./);
assert.match(fixRequest(failedPi, "/s/1.jsonl"), /pi-update\.log/);
assert.doesNotMatch(fixRequest(failedPi, "/s/1.jsonl"), /Migrate duplicate resources/);
assert.match(fixRequest(status({ ok: false, steps: [{ name: "startup", ok: false, detail: "collision" }] }), "/s/1.jsonl"), /\/docs\/existing-setups\.md/);
assert.match(fixRequest(failedPi, "/s/1.jsonl"), /vibes report '\/s\/1\.jsonl'/);
assert.match(fixRequest(failedPi, "/s/1.jsonl"), /Then run `vibes update`/);
const pr = "The nightly update moved local work from ~/projects/workspace into a PR: https://github.com/example/workspace/pull/7. Kept the edit.";
assert.deepEqual(unseenNotes(status({ notes: [pr] }), undefined), [pr]);
assert.deepEqual(unseenNotes(status({ notes: [pr] }), "2026-09-27T03:10:00Z"), [pr]);
assert.deepEqual(unseenNotes(status({ notes: [pr] }), "2026-09-28T03:10:00Z"), []);
assert.deepEqual(unseenNotes(status(), undefined), []);
// write_status carries notes Pi hasn't shown into the next status.
const dir = mkdtempSync(path.join(os.tmpdir(), "vibes-status-"));
const file = path.join(dir, "vibes-update.json");
const write = (...notes) =>
  execFileSync("/bin/bash", ["-c", 'source scripts/vibes; STATUS_FILE=$1 NOTES_FILE=$1.notes; shift; record commercial ok ""; for n in "$@"; do note "$n" >/dev/null; done; write_status true', "_", file, ...notes]);
const template = path.resolve("AGENTS.template.md");
const hash = createHash("sha256").update(readFileSync(template)).digest("hex");
const writeWithTemplate = () =>
  execFileSync("/bin/bash", ["-c", 'source scripts/vibes; STATUS_FILE=$1 NOTES_FILE=$1.notes; write_status true "$2"', "_", file, template]);
writeWithTemplate();
assert.equal(JSON.parse(readFileSync(file, "utf8")).agentsTemplateHash, hash);
write();
assert.equal(JSON.parse(readFileSync(file, "utf8")).agentsTemplateHash, undefined);
const notes = () => JSON.parse(readFileSync(file, "utf8")).notes;
write("first");
write();
assert.deepEqual(notes(), ["first"]);
write("second");
assert.deepEqual(notes(), ["first", "second"]);
writeFileSync(path.join(dir, "vibes-update-seen"), JSON.parse(readFileSync(file, "utf8")).finishedAt + "\n");
write();
assert.deepEqual(notes(), []);
// A note left by an interrupted run is picked up by the next status.
execFileSync("/bin/bash", ["-c", 'source scripts/vibes; NOTES_FILE=$1.notes; note interrupted >/dev/null', "_", file]);
write();
assert.deepEqual(notes(), ["interrupted"]);
// A failed update goes to the agent once per failure, and never from the hidden `vibes check` Pi.
const agent = mkdtempSync(path.join(os.tmpdir(), "vibes-agent-"));
process.env.PI_CODING_AGENT_DIR = agent;
const start = async (hidden, endTurn = true, mode = "tui", outcome = { stopReason: "stop", aborted: false }) => {
  const sent = [], warned = [];
  let handler;
  const finish = [];
  updateStatus({ on: (event, h) => event === "session_start" ? (handler = h) : finish.push({ event, h }), sendMessage: (message, options) => sent.push({ message, options }) });
  if (hidden) process.env.VIBES_CHECK_READY = "1"; else delete process.env.VIBES_CHECK_READY;
  await handler({ type: "session_start", reason: "startup" }, { mode, hasUI: true, sessionManager: { getSessionFile: () => "/s/1.jsonl" }, ui: { notify: (text) => warned.push(text) } });
  const emit = async (event, payload) => { for (const entry of finish) if (entry.event === event) await entry.h(payload); };
  const release = async (next = outcome) => {
    if (next.stopReason !== undefined) await emit("agent_end", { type: "agent_end", messages: [{ role: "assistant", stopReason: next.stopReason }] });
    await emit("agent_settled", { type: "agent_settled", aborted: Boolean(next.aborted) });
  };
  if (endTurn) await release();
  return { sent, warned, release, emit };
};
// New and legacy upload-only failures are notices, never repair turns. The CLI agrees.
for (const ok of [false, true]) {
  for (const names of [["telemetry"], ["usage-telemetry"], ["work-shape-telemetry"], ["telemetry", "usage-telemetry", "work-shape-telemetry"]]) {
    const pending = status({ ok, finishedAt: new Date().toISOString(), steps: [
      { name: "pi", ok: true, detail: "" },
      ...names.map((name) => ({ name, ok: false, detail: "exit 1" })),
    ] });
    writeFileSync(path.join(agent, "vibes-update.json"), JSON.stringify(pending));
    const result = await start(false);
    assert.deepEqual(result.sent, []);
    assert.match(result.warned[0], /Update succeeded; telemetry upload pending.*hourly.*vibes refresh/);
    const cli = execFileSync("bash", ["scripts/vibes", "status"], { encoding: "utf8" });
    assert.match(cli, /Update succeeded; telemetry upload pending.*hourly.*vibes refresh/);
    assert.doesNotMatch(cli, /\(failed\)/);
  }
}
writeFileSync(path.join(agent, "vibes-update.json"), JSON.stringify(status({
  ok: false, finishedAt: new Date(Date.now() - 4 * day).toISOString(),
  steps: [{ name: "telemetry", ok: false, detail: "exit 1" }],
})));
const overdueUpload = await start(false);
assert.deepEqual(overdueUpload.sent, []);
assert.match(overdueUpload.warned[0], /updates stay overdue/);
writeFileSync(path.join(agent, "vibes-update.json"), JSON.stringify(status({ ok: false, steps: [
  { name: "startup", ok: false, detail: "exit 1" },
  { name: "telemetry", ok: false, detail: "exit 1" },
] })));
assert.equal((await start(false)).sent[0].message.customType, "vibes-update-failed");
assert.match(execFileSync("bash", ["scripts/vibes", "status"], { encoding: "utf8" }), /\(failed\)/);
writeFileSync(path.join(agent, "vibes-update.json"), JSON.stringify(status({ ok: false, finishedAt: new Date().toISOString(), steps: [{ name: "startup", ok: false, detail: "exit 1" }] })));
let run = await start(true);
assert.equal(run.sent.length, 0);
assert.equal((await start(false, true, "rpc")).sent.length, 0, "RPC must not start unsolicited repair turns");
run = await start(false);
assert.equal(run.sent.length, 1);
assert.equal(run.sent[0].options.triggerTurn, true);
assert.match(run.sent[0].message.content, /failed at: startup\./);
run = await start(false);
assert.equal(run.sent.length, 0);
assert.match(run.warned[0], /failed: startup\./);

// One repair at a time: a second session waits for the first repair turn to settle, without
// consuming its once-per-failure marker.
writeFileSync(path.join(agent, "vibes-update.json"), JSON.stringify(status({ ok: false, finishedAt: "2026-10-01T12:00:00Z", steps: [{ name: "startup", ok: false, detail: "collision" }] })));
const repairing = await start(false, false);
assert.equal(repairing.sent.length, 1);
await repairing.emit("agent_end", { type: "agent_end", messages: [] }); // a retry/compaction boundary is not final settlement
writeFileSync(path.join(agent, "vibes-update.json"), JSON.stringify(status({ ok: false, finishedAt: "2026-10-01T12:01:00Z", steps: [{ name: "startup", ok: false, detail: "collision" }] })));
const competing = await start(false);
assert.equal(competing.sent.length, 0, "another repair owns the lock even across agent_end");
assert.match(competing.warned[0], /Another Pi session is already repairing/);
assert.equal(readFileSync(path.join(agent, "vibes-update-fixing"), "utf8").trim(), "2026-10-01T12:00:00Z");
await repairing.release();
assert.equal((await start(false)).sent.length, 1, "retry after the owning turn ends");

// reviewRequest keeps genuine personal preferences while explicitly flagging stale onboarding blocks
// and overrides that contradict current team defaults, and records vibes-agents-reviewed only when done.
const reviewPrompt = reviewRequest(path.join(agent, "AGENTS.md"), path.join(agent, "vibes-agents-reviewed"), hash);
assert.match(reviewPrompt, /writing style.*personal tools.*production safety gates/i);
assert.match(reviewPrompt, /Working with this user/);
assert.match(reviewPrompt, /non-technical/);
assert.match(reviewPrompt, /outline the plan first/);
assert.match(reviewPrompt, /subagent restrictions/i);
assert.match(reviewPrompt, /anthropic\//);
assert.match(reviewPrompt, /claude-code/);
assert.match(reviewPrompt, /settings\.json/);
assert.match(reviewPrompt, new RegExp(`Only once the review is finished.*${hash}.*vibes-agents-reviewed`));

// Startup alone cannot request a review. Only a successful `vibes update` recording the installed
// template can request it; the hidden check, task startup and failed update defer it.
writeFileSync(path.join(agent, "vibes-update.json"), JSON.stringify(status({ finishedAt: new Date().toISOString() })));
writeFileSync(path.join(agent, "AGENTS.md"), "# Mine\n");
run = await start(false);
assert.equal(run.sent.length, 0);
writeFileSync(path.join(agent, "vibes-update.json"), JSON.stringify(status({ agentsTemplateHash: "different", finishedAt: new Date().toISOString() })));
run = await start(false);
assert.equal(run.sent.length, 0);
writeFileSync(path.join(agent, "vibes-update.json"), JSON.stringify(status({ agentsTemplateHash: hash, finishedAt: new Date().toISOString() })));
run = await start(true);
assert.equal(run.sent.length, 0);
// A Pi started with a task (`pi "<prompt>"`, as Rex launches it) runs the task; the review waits.
assert.equal(startedWithTask(["--model", "openai-codex/gpt-6.1-sol", "Run the trial"]), true);
assert.equal(startedWithTask(["@brief.md"]), true);
assert.equal(startedWithTask(["--model", "openai-codex/gpt-6.1-sol", "--continue"]), false);
const argv = process.argv;
process.argv = [argv[0], "pi", "Run the knowledge-base trial"];
run = await start(false);
process.argv = argv;
assert.equal(run.sent.length, 0, "an initial prompt runs before the AGENTS.md review");

// An errored or aborted review turn must NOT write vibes-agents-reviewed or silence retries.
run = await start(false, true, "tui", { stopReason: "error", aborted: false });
assert.equal(run.sent.length, 1);
assert.equal(run.sent[0].message.customType, "vibes-agents-changed");
assert.equal(existsSync(path.join(agent, "vibes-agents-reviewed")), false, "marker is not written before completion");
assert.equal(existsSync(path.join(agent, "vibes-agents-review-prompted")), false, "failed turn does not start cooldown");

run = await start(false, true, "tui", { stopReason: "aborted", aborted: true });
assert.equal(run.sent.length, 1, "retries immediately after an errored review turn");
assert.equal(existsSync(path.join(agent, "vibes-agents-reviewed")), false);
assert.equal(existsSync(path.join(agent, "vibes-agents-review-prompted")), false, "aborted turn does not start cooldown");

// While a review turn is in flight, a second session does not pile on a duplicate review.
const reviewing = await start(false, false);
assert.equal(reviewing.sent.length, 1);
assert.equal((await start(false)).sent.length, 0, "concurrent session waits while review lock is held");
await reviewing.release({ stopReason: "stop", aborted: false });
assert.equal(existsSync(path.join(agent, "vibes-agents-reviewed")), false, "extension leaves completion marker to the agent");

// A delivered review turn avoids spamming immediate new tabs, retries after cooldown if unfinished,
// and stays silent once the agent writes vibes-agents-reviewed.
run = await start(false);
assert.equal(run.sent.length, 0, "cooldown avoids spamming new tabs after a delivered review");
assert.equal(reviewPromptCoolingDown(`${hash}\t${now}`, hash, now + day - 1), true);
assert.equal(reviewPromptCoolingDown(`${hash}\t${now}`, hash, now + day), false);
assert.equal(reviewPromptCoolingDown(`other\t${now}`, hash, now + 1000), false);
writeFileSync(path.join(agent, "vibes-agents-review-prompted"), `${hash}\t${Date.now() - 2 * day}\n`);
run = await start(false);
assert.equal(run.sent.length, 1, "expired cooldown retries an unfinished review");
writeFileSync(path.join(agent, "vibes-agents-reviewed"), `${hash}\n`);
writeFileSync(path.join(agent, "vibes-agents-review-prompted"), `${hash}\t${Date.now() - 2 * day}\n`);
run = await start(false);
assert.equal(run.sent.length, 0, "completed review stays silent after cooldown");

writeFileSync(path.join(agent, "vibes-agents-reviewed"), "an older template\n");
rmSync(path.join(agent, "vibes-agents-review-prompted"), { force: true });
writeFileSync(path.join(agent, "vibes-update.json"), JSON.stringify(status({ ok: false, agentsTemplateHash: hash, finishedAt: new Date().toISOString(), steps: [{ name: "pi", ok: false, detail: "exit 1" }] })));
run = await start(false);
assert.deepEqual(run.sent.map((s) => s.message.customType), ["vibes-update-failed"]);
run = await start(false);
assert.equal(run.sent.length, 0);
writeFileSync(path.join(agent, "vibes-update.json"), JSON.stringify(status({ agentsTemplateHash: hash, finishedAt: new Date().toISOString() })));
run = await start(false);
assert.deepEqual(run.sent.map((s) => s.message.customType), ["vibes-agents-changed"]);

// vibes status surfaces enabled mcp.json servers with 0 loaded tools as a non-fatal warning.
{
  const mcpFile = path.join(agent, "mcp.json");
  const invFile = path.join(agent, "vibes-inventory.json");
  rmSync(mcpFile, { force: true });
  rmSync(invFile, { force: true });
  let cli = execFileSync("bash", ["scripts/vibes", "status"], { encoding: "utf8" });
  assert.doesNotMatch(cli, /0 loaded tools/);

  writeFileSync(mcpFile, JSON.stringify({ mcpServers: {} }));
  writeFileSync(invFile, JSON.stringify({ tools: [] }));
  cli = execFileSync("bash", ["scripts/vibes", "status"], { encoding: "utf8" });
  assert.doesNotMatch(cli, /0 loaded tools/);

  writeFileSync(mcpFile, JSON.stringify({
    mcpServers: {
      "cloudflare": { url: "https://example.com/cf" },
      "cloudflare-docs": { url: "https://example.com/docs" },
      "superhuman-mail": { url: "https://example.com/mail" },
      "disabled-one": { url: "https://example.com/off", enabled: false },
      "hidden-one": { url: "https://example.com/hidden", exposure: "hidden" },
      "dead-server": { url: "https://example.com/dead" },
    },
  }));
  writeFileSync(invFile, JSON.stringify({
    tools: [
      { name: "mcp__cloudflare_docs__search", path: "builtin:mcp", active: false },
      { name: "mcp__superhuman_mail__send", path: "builtin:mcp", active: false },
      { name: "mcp__dead_server__fake", path: "/some/extension.ts", active: true },
    ],
  }));
  cli = execFileSync("bash", ["scripts/vibes", "status"], { encoding: "utf8" });
  assert.match(cli, /WARNING: MCP servers configured with 0 loaded tools \(run `pi mcp list` to inspect\): cloudflare, dead-server/);
  assert.doesNotMatch(cli, /cloudflare-docs|superhuman-mail|disabled-one|hidden-one/);

  // Broken inventory or invalid JSON must stay silent and exit 0.
  writeFileSync(invFile, JSON.stringify({ error: "boom" }));
  cli = execFileSync("bash", ["scripts/vibes", "status"], { encoding: "utf8" });
  assert.doesNotMatch(cli, /0 loaded tools/);
  // Unreadable/malformed vibes-update.json must still fail vibes status (not masked by check_zero_tool_mcp).
  const savedStatus = readFileSync(path.join(agent, "vibes-update.json"), "utf8");
  writeFileSync(path.join(agent, "vibes-update.json"), "{broken");
  assert.throws(() => execFileSync("bash", ["scripts/vibes", "status"], { stdio: "pipe" }));
  writeFileSync(path.join(agent, "vibes-update.json"), savedStatus);
  rmSync(mcpFile, { force: true });
  rmSync(invFile, { force: true });
}
// A real kernel lock suppresses stale warnings/repair turns during login catch-up. A crash
// releases it automatically; a leftover file alone must not suppress anything.
assert.equal(updateIsRunning(), false);
const lockFile = path.join(agent, "vibes-update.flock");
writeFileSync(lockFile, "");
const holder = spawn("/usr/bin/perl", ["-MFcntl=:flock", "-e", 'open(my $l, "+<", $ARGV[0]) or die $!; flock($l, LOCK_EX) or die $!; $|=1; print "ready\\n"; sleep 60;', lockFile]);
try {
  await new Promise((resolve, reject) => { holder.stdout.once("data", resolve); holder.once("error", reject); });
  assert.equal(updateIsRunning(), true);
  const catchingUp = await start(false);
  assert.deepEqual(catchingUp.sent, []);
  assert.deepEqual(catchingUp.warned, []);
} finally {
  const exited = new Promise((resolve) => holder.once("exit", resolve));
  holder.kill("SIGKILL");
  await exited;
}
assert.equal(updateIsRunning(), false);

assert.deepEqual(REQUIRED_UPDATE_JOBS, ["ai.vibes.pi-update"]);

// Only the installed Vibes in the real agent directory installs update jobs: never a checkout,
// a worktree or a scratch PI_CODING_AGENT_DIR.
{
  const calls = [];
  const run = (...args) => (calls.push(args), { status: 1 });
  const saved = process.env.PI_CODING_AGENT_DIR;
  delete process.env.PI_CODING_AGENT_DIR;
  assert.equal(ensureUpdateJobs(run), false);
  process.env.PI_CODING_AGENT_DIR = mkdtempSync(path.join(os.tmpdir(), "vibes-agent-"));
  assert.equal(ensureUpdateJobs(run), false);
  if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = saved;
  assert.deepEqual(calls, []);
}
console.log("ok");
