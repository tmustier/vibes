import { feature } from "../lib/feature.ts";
import { migrationRequest, requestRepair } from "../lib/migration.ts";
/**
 * Warns when Pi starts if the last `vibes update` (scripts/vibes) failed or updates have
 * stopped running, so a broken update doesn't go unnoticed for weeks. A failed update goes to the
 * agent, once per failure, so it fixes the cause without the user having to ask. Also passes on,
 * once, what the update did with local work it moved out of a checkout (a PR, or dropped).
 * After an update records the shared AGENTS.md template, the agent offers to review the user's
 * AGENTS.md against it once. Changes outside `vibes update` do not trigger a review, and a Pi
 * started with a task (`pi "<prompt>"`) leaves the review for the next start, so the task runs first.
 * Updates aren't optional: when the nightly update job is missing on a Mac running the installed
 * Vibes, Pi installs it with `vibes install-jobs`; its catch-up job starts at once.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ExtensionAPI, parseArgs } from "@earendil-works/pi-coding-agent";

const STALE_AFTER_MS = 3 * 24 * 60 * 60 * 1000; // agent-default (not a user rule): 2026-09-28
const REVIEW_RETRY_COOLDOWN_MS = 24 * 60 * 60 * 1000; // agent-default (not a user rule): 2026-12-08

interface UpdateStatus {
	finishedAt: string;
	log: string;
	steps: Array<{ name: string; ok: boolean }>;
	notes?: string[];
	agentsTemplateHash?: string;
}

/** The update's notes, unless Pi has already shown them (seen is the finishedAt they were shown for). */
export function unseenNotes(status: UpdateStatus | undefined, seen: string | undefined): string[] {
	if (!status?.notes?.length || status.finishedAt === seen) return [];
	return status.notes;
}

const UPLOAD_STEPS = new Set(["telemetry", "usage-telemetry", "work-shape-telemetry"]);

function installationFailed(status: UpdateStatus): boolean {
	return status.steps.some((step) => !step.ok && !UPLOAD_STEPS.has(step.name));
}

export function updateWarning(status: UpdateStatus | undefined, now: number): string | undefined {
	if (!status) return "Vibes updates aren't set up on this Mac. Run /onboard to set them up.";
	const finished = new Date(status.finishedAt);
	const when = finished.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
	if (now - finished.getTime() > STALE_AFTER_MS) {
		return `The last Vibes update ran on ${when}. If this Mac was off, Vibes catches up after login. Run \`vibes refresh\` to check now, or /onboard if updates stay overdue.`;
	}
	if (installationFailed(status)) {
		const failed = status.steps.filter((step) => !step.ok).map((step) => step.name);
		return `The Vibes update on ${when} failed: ${failed.join(", ")}. Details in ${status.log}; ask Pi to fix it, then run \`vibes update\`.`;
	}
	if (status.steps.some((step) => !step.ok)) {
		return "Update succeeded; telemetry upload pending. Vibes retries hourly; run `vibes refresh` to retry now.";
	}
	return undefined;
}

const vibesDir = join(dirname(fileURLToPath(import.meta.url)), "..");

/** What the agent is asked to do about a failed update. */
export function fixRequest(status: UpdateStatus, sessionFile: string | undefined): string {
	const failed = status.steps.filter((step) => !step.ok).map((step) => step.name);
	return [
		`The nightly Vibes update failed at: ${failed.join(", ")}.`,
		`Read the last run in ${status.log} (from its final "=== … vibes update" line) and fix the cause.`,
		...(failed.includes("startup") ? [migrationRequest()] : []),
		"Then run `vibes update` and confirm it succeeds. Tell the user in plain English what failed and what you changed.",
		`Finally, record the fix: \`vibes report '${sessionFile ?? "none (this session is not saved)"}' '<two or three sentences: what failed, what you changed, and whether vibes update now succeeds>'\`. It goes to the Vibes maintainers when a telemetry destination is configured and otherwise stays on this Mac; tell the user which its output says.`,
	].join("\n");
}

const template = join(vibesDir, "AGENTS.template.md");
const sharedGuidance = join(vibesDir, "AGENTS.shared.md");

/** What the agent is asked to do when the shared AGENTS.md template has changed. */
export function reviewRequest(agents: string, reviewedMarker = join(dirname(agents), "vibes-agents-reviewed"), templateHash?: string): string {
	const recordCommand = templateHash
		? `printf '%s\\n' '${templateHash}' > '${reviewedMarker}'`
		: `shasum -a 256 '${template}' | cut -d' ' -f1 > '${reviewedMarker}'`;
	return [
		`The shared AGENTS.md template (${template}) has changed since this user's ${agents} was last reviewed against it.`,
		`Shared team guidance (${sharedGuidance}) now loads automatically from Vibes before ${agents}, so personal copies only need personal context, preferences and explicit overrides.`,
		`Compare ${agents} against ${template} and ${sharedGuidance} (and check ${join(dirname(agents), "settings.json")} for model locks); \`git -C ${vibesDir} log -p -- AGENTS.template.md AGENTS.shared.md\` shows what changed.`,
		"Propose removing legacy or duplicated shared guidance from their personal file so it stays lean and does not contradict the auto-loaded shared guidance.",
		"Keep genuinely personal preferences (writing style, personal tools or repositories, deliberate production safety gates) and place any intentional deviations from the team defaults under an explicit `## Overrides` section, while explicitly flagging and proposing to remove or update:",
		"- Stale onboarding or beginner blocks (such as `Working with this user`, `non-technical`, or `outline the plan first`).",
		"- Personal overrides that contradict current Vibes defaults (subagent restrictions, legacy `anthropic/` routes while the Vibes `claude-code` feature is on, or outdated model defaults or locks in `AGENTS.md` or `settings.json`).",
		"Explain the proposed changes in plain English and apply them only if the user agrees, backing up the file first. If nothing needs to change, say so in one line.",
		`Only once the review is finished (agreed edits applied, the user declines, or nothing needs to change), record the reviewed template hash: \`${recordCommand}\`. Do not write it if the review is skipped or interrupted.`,
	].join("\n");
}

/** Whether a delivered review prompt for this template hash is still within its retry cooldown. */
export function reviewPromptCoolingDown(marker: string | undefined, templateHash: string, now: number): boolean {
	if (!marker) return false;
	const [hash, timestamp] = marker.trim().split("\t");
	const promptedAt = Number(timestamp);
	return hash === templateHash && Number.isFinite(promptedAt) && now - promptedAt < REVIEW_RETRY_COOLDOWN_MS;
}

function acquireReviewLock(): (() => void) | undefined {
	const lock = join(agentDir(), "vibes-agents-review.lock");
	for (;;) {
		try {
			writeFileSync(lock, String(process.pid), { flag: "wx" });
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
		try {
			const pid = Number(readFileSync(lock, "utf8").trim());
			if (Number.isInteger(pid) && pid > 0) {
				process.kill(pid, 0);
				return undefined;
			}
		} catch {
			// Stale lock or concurrently released between EEXIST and read.
		}
		rmSync(lock, { force: true });
	}
	let held = true;
	return () => {
		if (held) rmSync(lock, { force: true });
		held = false;
	};
}

function requestAgentsReview(pi: ExtensionAPI, templateHash: string): boolean {
	const release = acquireReviewLock();
	if (!release) return false;
	let active = true;
	let lastAssistantStopReason: string | undefined;
	const stop = () => {
		active = false;
		release();
	};
	pi.on("agent_end", (event) => {
		if (!active) return;
		const assistant = [...event.messages].reverse().find((message) => message.role === "assistant");
		lastAssistantStopReason = assistant && "stopReason" in assistant ? String(assistant.stopReason) : undefined;
	});
	pi.on("agent_settled", (event) => {
		if (!active) return;
		stop();
		const succeeded =
			!event.aborted &&
			lastAssistantStopReason !== undefined &&
			lastAssistantStopReason !== "error" &&
			lastAssistantStopReason !== "aborted";
		if (succeeded && readIfExists("vibes-agents-reviewed")?.trim() !== templateHash) {
			writeFileSync(join(agentDir(), "vibes-agents-review-prompted"), `${templateHash}\t${Date.now()}\n`);
		}
	});
	pi.on("session_shutdown", stop);
	pi.sendMessage(
		{
			customType: "vibes-agents-changed",
			content: reviewRequest(join(agentDir(), "AGENTS.md"), join(agentDir(), "vibes-agents-reviewed"), templateHash),
			display: true,
		},
		{ triggerTurn: true },
	);
	return true;
}

/** Whether Pi was started with an initial prompt or @file, which is the session's task. */
export function startedWithTask(argv = process.argv.slice(2)): boolean {
	const args = parseArgs(argv);
	return args.messages.length > 0 || args.fileArgs.length > 0;
}

const agentDir = () => process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");

function readIfExists(file: string): string | undefined {
	try {
		return readFileSync(join(agentDir(), file), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

/** Read the updater's kernel lock, not a PID/age guess that can outlive a shutdown. */
export function updateIsRunning(): boolean {
	return spawnSync("/usr/bin/perl", ["-MFcntl=:flock", "-e",
		'open(my $lock, "+<", $ARGV[0]) or exit 0; flock($lock, LOCK_EX | LOCK_NB) or exit 75;',
		join(agentDir(), "vibes-update.flock"),
	], { stdio: "ignore" }).status === 75;
}

export const REQUIRED_UPDATE_JOBS = ["ai.vibes.pi-update"];

/** Install update jobs if any required one isn't loaded. Only for the installed Vibes in the real agent directory. */
export function ensureUpdateJobs(run = spawnSync): boolean {
	if (process.platform !== "darwin" || process.env.PI_CODING_AGENT_DIR !== undefined) return false;
	let installed: string;
	try {
		installed = realpathSync(join(homedir(), ".pi", "agent", "git", "github.com", "tmustier", "vibes"));
	} catch {
		return false;
	}
	if (realpathSync(vibesDir) !== installed) return false;
	const uid = process.getuid?.();
	if (REQUIRED_UPDATE_JOBS.every((label) => run("launchctl", ["print", `gui/${uid}/${label}`], { stdio: "ignore" }).status === 0)) return false;
	return run(join(vibesDir, "scripts", "vibes"), ["install-jobs"], { stdio: "ignore", timeout: 30_000 }).status === 0;
}

export default feature(import.meta.url, (pi: ExtensionAPI) => {
	pi.on("session_start", async (event, ctx) => {
		if (!ctx.hasUI) return;
		// `vibes check` starts Pi out of sight; the fix and the notes wait for a Pi the user sees.
		const hidden = Boolean(process.env.VIBES_CHECK_READY) || ctx.mode !== "tui";
		if (!hidden && ensureUpdateJobs()) {
			ctx.ui.notify("Pi set up nightly Vibes updates on this Mac and started one now. `vibes status` shows how it went.", "info");
			return;
		}
		const text = readIfExists("vibes-update.json");
		const status = text === undefined ? undefined : (JSON.parse(text) as UpdateStatus);
		// Login/wake may have started catch-up before Pi. Do not announce a stale failure or
		// launch a competing repair while the updater actually holds the shared lock.
		if (updateIsRunning()) return;
		const warning = updateWarning(status, Date.now());
		if (status && installationFailed(status) && !hidden && readIfExists("vibes-update-fixing")?.trim() !== status.finishedAt) {
			if (requestRepair(pi, "vibes-update-failed", fixRequest(status, ctx.sessionManager.getSessionFile()))) {
				writeFileSync(join(agentDir(), "vibes-update-fixing"), `${status.finishedAt}\n`);
			} else if (warning) {
				ctx.ui.notify(`${warning} Another Pi session is already repairing this setup.`, "warning");
			}
		} else {
			if (warning) ctx.ui.notify(warning, "warning");
			// One agent turn per start: the review waits while a failed update is being fixed.
			const templateHash = createHash("sha256").update(readFileSync(template)).digest("hex");
			const startedForTask = event.reason === "startup" && startedWithTask();
			if (
				!hidden &&
				!startedForTask &&
				status &&
				!installationFailed(status) &&
				status.agentsTemplateHash === templateHash &&
				readIfExists("AGENTS.md") !== undefined &&
				readIfExists("vibes-agents-reviewed")?.trim() !== templateHash &&
				!reviewPromptCoolingDown(readIfExists("vibes-agents-review-prompted"), templateHash, Date.now())
			) {
				requestAgentsReview(pi, templateHash);
			}
		}
		if (hidden) return;
		const notes = unseenNotes(status, readIfExists("vibes-update-seen")?.trim());
		if (status && notes.length) {
			ctx.ui.notify(notes.join("\n"), "info");
			writeFileSync(join(agentDir(), "vibes-update-seen"), `${status.finishedAt}\n`);
		}
	});
});
