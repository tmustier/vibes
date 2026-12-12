import { feature } from "../lib/feature.ts";
/**
 * Let the agent schedule its own wake-ups instead of sleeping in bash. The `wake` tool
 * registers a condition (a time, a process exiting, a file appearing), the turn ends, and
 * when the condition holds Pi delivers a wake message that starts a new turn.
 *
 * Wake-ups live in the session (custom entries), so they survive /reload, a restart and
 * `pi --session`: one that came due meanwhile fires as soon as the session starts again.
 *
 * Under the park launcher (scripts/pi-park) a parked Pi has exited, so it writes the pending
 * conditions to "$PI_PARK_FILE.wakeon" ("at <epoch seconds>", "pid <n>", "path <absolute path>"
 * per line). The launcher checks them while parked and relaunches the session when one holds.
 */

import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { Type, type Static } from "typebox";

export const ENTRY = "wake";
export const MESSAGE = "wake";
// agent-default (not a user rule): 2026-12-04. How often in-process pid and file watches are checked.
const WATCH_INTERVAL_MS = 2_000;
// setTimeout's longest delay; a later deadline re-arms when this one fires.
const LONGEST_MS = 2 ** 31 - 1;

export interface Wake {
	id: string;
	note: string;
	createdAt: number;
	/** Epoch ms. With pid or path, a deadline: whichever comes first. */
	at?: number;
	pid?: number;
	path?: string;
}

type WakeEntry = { op: "add"; wake: Wake } | { op: "done"; id: string; reason: string };

const UNITS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** "90s", "10m", "1h30m", "2d" or a bare number of seconds, in ms. */
export function parseDelay(text: string): number {
	const trimmed = text.trim().toLowerCase();
	if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed) * 1_000;
	const parts = [...trimmed.matchAll(/(\d+(?:\.\d+)?)\s*([smhd])/g)];
	if (parts.length === 0 || parts.map((p) => p[0]).join("").replace(/\s/g, "") !== trimmed.replace(/\s/g, "")) {
		throw new Error(`Cannot read delay '${text}'; use forms like 30s, 10m, 1h30m or 2d`);
	}
	return parts.reduce((total, [, value, unit]) => total + Number(value) * UNITS[unit], 0);
}

/** Pending wake-ups on this branch, in creation order. */
export function pendingWakes(entries: Array<{ type: string; customType?: string; data?: unknown }>): Wake[] {
	const pending = new Map<string, Wake>();
	for (const entry of entries) {
		if (entry.type !== "custom" || entry.customType !== ENTRY) continue;
		const data = entry.data as WakeEntry;
		if (data.op === "add") pending.set(data.wake.id, data.wake);
		else pending.delete(data.id);
	}
	return [...pending.values()];
}

export function processAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		// EPERM: it exists but belongs to someone else.
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** Why the wake-up is due now, or undefined. */
export function dueReason(wake: Wake, now: number): string | undefined {
	if (wake.pid !== undefined && !processAlive(wake.pid)) return `process ${wake.pid} exited`;
	if (wake.path !== undefined && existsSync(wake.path)) return `${wake.path} exists`;
	if (wake.at !== undefined && now >= wake.at) {
		return wake.pid === undefined && wake.path === undefined ? "time reached" : "deadline reached before the condition held";
	}
	return undefined;
}

/** Lines the park launcher reads; empty when nothing is pending. */
export function launcherConditions(wakes: Wake[]): string {
	const lines: string[] = [];
	const times = wakes.flatMap((w) => (w.at === undefined ? [] : [w.at]));
	if (times.length > 0) lines.push(`at ${Math.ceil(Math.min(...times) / 1_000)}`);
	for (const w of wakes) {
		if (w.pid !== undefined) lines.push(`pid ${w.pid}`);
		if (w.path !== undefined) lines.push(`path ${w.path}`);
	}
	return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

export function describe(wake: Wake): string {
	const parts: string[] = [];
	if (wake.pid !== undefined) parts.push(`when process ${wake.pid} exits`);
	if (wake.path !== undefined) parts.push(`when ${wake.path} exists`);
	if (wake.at !== undefined) parts.push(`${parts.length > 0 ? "or at" : "at"} ${new Date(wake.at).toISOString()}`);
	return `${wake.id}: ${parts.join(" ")} - ${wake.note}`;
}

const PARAMETERS = Type.Object({
	action: StringEnum(["schedule", "list", "cancel"] as const),
	note: Type.Optional(Type.String({ description: "schedule: what to do when woken; delivered back to you" })),
	delay: Type.Optional(Type.String({ description: "schedule: relative time such as 90s, 10m, 1h30m, 2d" })),
	at: Type.Optional(Type.String({ description: "schedule: absolute ISO-8601 time with an offset or Z" })),
	pid: Type.Optional(Type.Integer({ description: "schedule: wake when this process exits" })),
	path: Type.Optional(Type.String({ description: "schedule: wake when this file or directory exists" })),
	id: Type.Optional(Type.String({ description: "cancel: the wake-up's id" })),
});

export default feature(import.meta.url, (pi: ExtensionAPI) => {
	const parkFile = process.env.PI_PARK_FILE;
	// Like park.ts: only the Pi the launcher started may write next to its record.
	const conditionsFile = parkFile !== undefined && process.env.PI_PARK_WRAPPER_PID === String(process.ppid)
		? `${parkFile}.wakeon`
		: undefined;

	let wakes: Wake[] = [];
	let timer: ReturnType<typeof setTimeout> | undefined;
	let watcher: ReturnType<typeof setInterval> | undefined;
	let counter = 0;

	const publish = (): void => {
		if (conditionsFile === undefined) return;
		const text = launcherConditions(wakes);
		if (text) writeFileSync(conditionsFile, text);
		else if (existsSync(conditionsFile)) unlinkSync(conditionsFile);
	};

	const stop = (): void => {
		clearTimeout(timer);
		clearInterval(watcher);
		timer = undefined;
		watcher = undefined;
	};

	const fire = (wake: Wake, reason: string): void => {
		wakes = wakes.filter((w) => w.id !== wake.id);
		pi.appendEntry(ENTRY, { op: "done", id: wake.id, reason } satisfies WakeEntry);
		pi.sendMessage(
			{
				customType: MESSAGE,
				content: `Wake-up ${wake.id} (${reason}), scheduled ${new Date(wake.createdAt).toISOString()}: ${wake.note}`,
				display: true,
				details: { wake, reason },
			},
			{ triggerTurn: true, deliverAs: "followUp" },
		);
	};

	const check = (): void => {
		const now = Date.now();
		for (const wake of [...wakes]) {
			const reason = dueReason(wake, now);
			if (reason !== undefined) fire(wake, reason);
		}
		arm();
	};

	function arm(): void {
		stop();
		publish();
		const times = wakes.flatMap((w) => (w.at === undefined ? [] : [w.at]));
		if (times.length > 0) {
			timer = setTimeout(check, Math.min(Math.max(Math.min(...times) - Date.now(), 0), LONGEST_MS));
		}
		if (wakes.some((w) => w.pid !== undefined || w.path !== undefined)) {
			watcher = setInterval(check, WATCH_INTERVAL_MS);
		}
	}

	pi.registerTool({
		name: "wake",
		label: "Wake",
		description:
			"Schedule a wake-up for yourself instead of sleeping or polling: at a time (delay or at), when a process exits (pid), or when a file appears (path). " +
			"With pid or path, delay/at is a deadline: whichever comes first. When it is due, a message with your note starts a new turn. " +
			"Wake-ups survive restarts and wake parked sessions. Also list and cancel pending wake-ups.",
		promptSnippet: "Schedule your own wake-up at a time, on process exit or when a file appears",
		promptGuidelines: [
			"To wait for a time, a background process or a file, call wake (action schedule) and end your turn, instead of sleep or polling loops in bash.",
		],
		parameters: PARAMETERS,
		async execute(_id, params: Static<typeof PARAMETERS>, _signal, _onUpdate, ctx: ExtensionContext) {
			const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], details: undefined });
			if (params.action === "list") {
				return text(wakes.length === 0 ? "No pending wake-ups" : wakes.map(describe).join("\n"));
			}
			if (params.action === "cancel") {
				const wake = wakes.find((w) => w.id === params.id);
				if (wake === undefined) throw new Error(`No pending wake-up '${params.id}'`);
				wakes = wakes.filter((w) => w.id !== wake.id);
				pi.appendEntry(ENTRY, { op: "done", id: wake.id, reason: "cancelled" } satisfies WakeEntry);
				arm();
				return text(`Cancelled ${describe(wake)}`);
			}

			if (!params.note?.trim()) throw new Error("schedule needs a note saying what to do when woken");
			if (params.delay !== undefined && params.at !== undefined) throw new Error("Give delay or at, not both");
			let at: number | undefined;
			if (params.delay !== undefined) at = Date.now() + parseDelay(params.delay);
			if (params.at !== undefined) {
				at = Date.parse(params.at);
				if (Number.isNaN(at)) throw new Error(`Cannot read time '${params.at}'`);
			}
			if (params.pid !== undefined && !processAlive(params.pid)) throw new Error(`Process ${params.pid} is not running`);
			let path: string | undefined;
			if (params.path !== undefined) {
				if (/[\n\r]/.test(params.path)) throw new Error("path cannot contain line breaks");
				path = isAbsolute(params.path) ? params.path : resolve(ctx.cwd, params.path);
			}
			if (at === undefined && params.pid === undefined && path === undefined) {
				throw new Error("schedule needs delay, at, pid or path");
			}
			if (ctx.sessionManager.getSessionFile() === undefined) {
				throw new Error("This session is not persisted (--no-session), so wake-ups cannot outlive it; use a background process instead");
			}
			counter += 1;
			const wake: Wake = {
				id: `w${Date.now().toString(36)}${counter}`,
				note: params.note.trim(),
				createdAt: Date.now(),
				...(at === undefined ? {} : { at }),
				...(params.pid === undefined ? {} : { pid: params.pid }),
				...(path === undefined ? {} : { path }),
			};
			const reason = dueReason(wake, Date.now());
			pi.appendEntry(ENTRY, { op: "add", wake } satisfies WakeEntry);
			wakes.push(wake);
			if (reason !== undefined) {
				fire(wake, reason);
				arm();
				return text(`Already due (${reason}); the wake-up message follows this turn`);
			}
			arm();
			return text(`Scheduled ${describe(wake)}. End your turn now; the wake-up will start a new one.`);
		},
	});

	pi.registerCommand("wakes", {
		description: "List pending wake-ups; /wakes cancel <id> cancels one",
		handler: async (args, ctx) => {
			const [verb, id] = args.trim().split(/\s+/);
			if (verb === "cancel" && id) {
				const wake = wakes.find((w) => w.id === id);
				if (wake === undefined) return ctx.ui.notify(`No pending wake-up '${id}'`, "error");
				wakes = wakes.filter((w) => w.id !== id);
				pi.appendEntry(ENTRY, { op: "done", id, reason: "cancelled" } satisfies WakeEntry);
				arm();
				return ctx.ui.notify(`Cancelled ${id}`, "info");
			}
			ctx.ui.notify(wakes.length === 0 ? "No pending wake-ups" : wakes.map(describe).join("\n"), "info");
		},
	});

	pi.on("session_start", (_event, ctx) => {
		wakes = pendingWakes(ctx.sessionManager.getBranch());
		// Anything that came due while Pi was closed or parked fires now.
		check();
	});
	pi.on("session_shutdown", () => stop());
});
