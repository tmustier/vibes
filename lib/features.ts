import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

export const featureDefaults = {
	// agent-default (not a user rule): 2026-10-16. Compress eligible Anthropic uploads.
	"anthropic-gzip": true,
	// Not a Pi extension: scripts/agent-skills.mjs shares Vibes skills with other agents.
	"agent-skills": false,
	"background-compaction": false,
	browser: true,
	"claude-artifacts": true,
	"claude-code": true,
	"code-actions": true,
	"composer-predictions": true,
	"computer-use": true,
	contextimate: true,
	"continue-shortcut": true,
	"extending-pi": true,
	"fast-mode": true,
	"files-widget": true,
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
	subagents: true,
	surf: true,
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
	"amp-orbs": false,
	cachemire: false,
	// agent-default (not a user rule): 2026-12-14. Start local MCP servers on first use.
	"mcp-broker": false,
	meantime: false,
	// agent-default (not a user rule): 2026-12-02. Trial alternative to Codex Computer Use; opt in.
	"pi-computer-use": false,
	// Not a Pi extension: an experimental hack that gives Claude Code pi-computer-use's tools through
	// scripts/pi-computer-use-mcp.mjs, in place of Codex Computer Use. Needs pi-computer-use on too.
	"pi-computer-use-mcp": false,
	// agent-default (not a user rule): 2026-12-12. Pi Codex Provider replaces Pi's openai-codex transport
	// (persistent mode, Codex V2 compaction, audio input); opt in until it has run on more laptops.
	"codex-provider": false,
	// Opt-in browser + desktop MCP replacing browser, surf, computer-use, pi-computer-use, pi-computer-use-mcp.
	"ui-harness": false,
} as const;

export type FeatureName = keyof typeof featureDefaults;

/**
 * Wrappers that only draw Pi's terminal or answer the person at it: no tools, providers or model
 * requests, and nothing to do in a session without a UI. The process hosting background subagent
 * children skips them (lib/feature.ts). Wrappers that act for the agent stay, even when they also
 * draw something: session-hud's subscription-limit retry, wut's watchdog, send-approval, voice's transcription tool.
 */
export const INTERACTIVE_ONLY_FEATURES = [
	"cachemire",
	"code-actions",
	"composer-predictions",
	"contextimate",
	"continue-shortcut",
	"files-widget",
	"meantime",
	"open",
	"park",
	"queue-steer",
	"raw-paste",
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

export const UI_HARNESS_REPLACED_FEATURES = [
	"browser",
	"surf",
	"computer-use",
	"pi-computer-use",
	"pi-computer-use-mcp",
] as const satisfies readonly FeatureName[];

const UI_HARNESS_REPLACED_SET: ReadonlySet<string> = new Set(UI_HARNESS_REPLACED_FEATURES);

export function isFeature(name: string): name is FeatureName {
	return Object.hasOwn(featureDefaults, name);
}

/** Whether a feature is on, taking personal choices and ui-harness's default replacements into account. */
export function isFeatureEnabled(name: FeatureName, choices: Partial<Record<FeatureName, boolean>>): boolean {
	if (Object.hasOwn(choices, name) && choices[name] !== undefined) return choices[name];
	if (name !== "ui-harness" && (choices["ui-harness"] ?? featureDefaults["ui-harness"]) && UI_HARNESS_REPLACED_SET.has(name)) {
		return false;
	}
	return featureDefaults[name];
}

export function isReplacedByUiHarness(name: FeatureName, choices: Partial<Record<FeatureName, boolean>>): boolean {
	return !Object.hasOwn(choices, name)
		&& name !== "ui-harness"
		&& (choices["ui-harness"] ?? featureDefaults["ui-harness"])
		&& UI_HARNESS_REPLACED_SET.has(name);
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
			assert(isFeature(name), `Unknown Vibes feature '${name}'; run vibes features to list names`);
			assert(typeof enabled === "boolean", `Vibes feature '${name}' must be true or false`);
			choices[name] = enabled;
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
