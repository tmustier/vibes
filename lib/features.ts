import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

export const featureDefaults = {
	// agent-default (not a user rule): 2026-10-16. Compress eligible Anthropic uploads.
	"anthropic-gzip": true,
	// agent-default (not a user rule): 2026-12-17. Answers messages typed mid-run at once, as Claude Code does.
	aside: true,
	// Not a Pi extension: scripts/agent-skills.mjs shares Vibes skills with other agents.
	"agent-skills": true,
	// Not a Pi extension: vibes update builds ~/Applications/Vibes.app when it is missing and keeps
	// a local build current. Off leaves an existing app alone and stops building a new one.
	"mac-app": true,
	// agent-default (not a user rule): 2026-12-18. Passed live on Claude Code, Codex and Codex V2 with the outcome
	// recorded; costs about one extra summary in ten windows (docs/background-compaction.md).
	"background-compaction": true,
	"claude-code": true,
	"code-actions": true,
	"codex-provider": true,
	"composer-predictions": true,
	contextimate: true,
	"extending-pi": true,
	"fast-mode": true,
	goal: false,
	imagegen: true,
	inventory: true,
	"non-interactive-bash": true,
	notify: true,
	open: true,
	papercut: true,
	park: true,
	"queue-steer": true,
	"radius-api": true,
	"raw-paste": true,
	"read-agent-instructions": true,
	"realtime-voice": true,
	"send-approval": true,
	"session-hud": true,
	// Names sessions for terminal tabs and /resume: one cached request when first unnamed and one per compaction.
	"session-name": true,
	// Loads Vibes' AGENTS.shared.md before ~/.pi/agent/AGENTS.md so shared guidance updates automatically.
	"shared-guidance": true,
	subagents: true,
	tips: true,
	tmux: true,
	traceline: true,
	"update-status": true,
	// agent-default (not a user rule): 2026-12-04. Lets agents schedule wake-ups instead of sleeping.
	wake: true,
	usage: true,
	"vibes-check": true,
	voice: true,
	"web-access": true,
	"you-should-know": true,
	whimsical: true,
	wut: true,
	"amp-orbs": true,
	"claude-artifacts": true,
	cachemire: false,
	// agent-default (not a user rule): 2026-12-14. Runs local MCP servers once, on first use, for every Pi process.
	// Off for existing setups; /onboard turns it on for new ones (`vibes mcp-broker on`). See docs/mcp-broker.md.
	"mcp-broker": false,
	meantime: false,
	// The browser (logged-in Chrome over CDP) and desktop MCP: Vibes' only browser and desktop control.
	"ui-harness": true,
} as const;

export type FeatureName = keyof typeof featureDefaults;

/**
 * Wrappers that only draw Pi's terminal or answer the person at it: no tools, providers or model
 * requests that a child needs, and nothing to do in a session without a UI. The process hosting
 * background subagent children skips them (lib/feature.ts). Wrappers that act for the agent stay, even
 * when they also draw something: session-hud's subscription-limit retry, wut's watchdog, send-approval,
 * voice's transcription tool.
 */
export const INTERACTIVE_ONLY_FEATURES = [
	"aside",
	"cachemire",
	"code-actions",
	"composer-predictions",
	"contextimate",
	"meantime",
	"open",
	"park",
	"queue-steer",
	"raw-paste",
	"session-name",
	"traceline",
	"update-status",
	"usage",
	"whimsical",
	"you-should-know",
] as const satisfies readonly FeatureName[];

const INTERACTIVE_ONLY_SET: ReadonlySet<string> = new Set(INTERACTIVE_ONLY_FEATURES);

/**
 * Whether this process hosts background subagent sessions and so skips the wrapper. pi-subagents' runner
 * sets PI_SUBAGENT_RUNNER_PID to its own pid; a Pi the child starts (`vibes check`, tests) inherits the
 * variable with a different pid and loads everything.
 */
export function skippedInSubagentChild(name: FeatureName, env: NodeJS.ProcessEnv = process.env, pid = process.pid): boolean {
	return env.PI_SUBAGENT_RUNNER_PID === String(pid) && INTERACTIVE_ONLY_SET.has(name);
}

/**
 * Retired wrappers: still accepted in vibes.json, even with an old opt-in, but inert and not offered.
 * browser, surf, computer-use, pi-computer-use and pi-computer-use-mcp were removed for ui-harness.
 */
const RETIRED_FEATURES: ReadonlySet<string> = new Set([
	"continue-shortcut",
	"files-widget",
	"browser",
	"surf",
	"computer-use",
	"pi-computer-use",
	"pi-computer-use-mcp",
]);

export function isFeature(name: string): name is FeatureName {
	return Object.hasOwn(featureDefaults, name);
}

/** Whether a feature is on, taking personal choices into account. */
export function isFeatureEnabled(name: FeatureName, choices: Partial<Record<FeatureName, boolean>>): boolean {
	if (Object.hasOwn(choices, name) && choices[name] !== undefined) return choices[name];
	return featureDefaults[name];
}

export function readFeatureConfig(path: string): Partial<Record<FeatureName, boolean>> {
	if (!existsSync(path)) return {};
	try {
		const value: unknown = JSON.parse(readFileSync(path, "utf8"));
		assert(value && typeof value === "object" && !Array.isArray(value), "Expected a features object");
		assert(Object.keys(value).every((key) => key === "features" || key === "keepModels"), "Only the features and keepModels keys are supported");
		const features = "features" in value ? value.features : {};
		assert(features && typeof features === "object" && !Array.isArray(features), "features must be a boolean map");
		const choices: Partial<Record<FeatureName, boolean>> = {};
		for (const [name, enabled] of Object.entries(features)) {
			assert(isFeature(name) || RETIRED_FEATURES.has(name), `Unknown Vibes feature '${name}'; run vibes features to list names`);
			assert(typeof enabled === "boolean", `Vibes feature '${name}' must be true or false`);
			if (isFeature(name)) choices[name] = enabled;
		}
		return choices;
	} catch (error) {
		throw new Error(`${path}: ${error}`);
	}
}

/** Models the user keeps on purpose: `vibes update` does not move them to newer versions or drop them. */
export function readKeepModels(path: string): string[] {
	readFeatureConfig(path);
	if (!existsSync(path)) return [];
	const keep: unknown = JSON.parse(readFileSync(path, "utf8")).keepModels ?? [];
	assert(Array.isArray(keep) && keep.every((id) => typeof id === "string" && !id.includes("/") && !id.includes(":")),
		`${path}: keepModels must list model IDs such as "claude-opus-5-5", without provider or thinking level`);
	return keep;
}
