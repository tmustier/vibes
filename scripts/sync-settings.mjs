#!/usr/bin/env node
// Keep the team's model, cache warming, display, compaction, subagent and web-tool settings current on each `vibes update`.
//
//   sync-settings.mjs <previous-templates-dir> <vibes-dir> <agent-dir>
//
// A setting follows the Vibes template unless the user changed it from what the previous
// template set; then it stays theirs. <previous-templates-dir> holds the template files as they
// were before this update installed the new Vibes.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { patchRadiusWork } from "../lib/cache-safe-radius-work.mjs";
import { featureDefaults, readFeatureConfig } from "../lib/features.ts";
import { migrateVoiceSettings } from "./migrate-voice-settings.mjs";

// A group of keys syncs as one: a model the user chose stays with the provider it came from.
const SETTINGS_KEYS = [
	"enabledModels",
	["defaultProvider", "defaultModel"],
	"defaultThinkingLevel",
	"cacheWarming",
	"tuiMode",
	"compaction",
	"subagents",
];

const [previousDir, vibesDir, agentDir] = process.argv.slice(2);

const read = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {});

// Claude models go through the user's Claude subscription (`claude-code`) while that Vibes feature
// loads, and through Pi's own Anthropic sign-in otherwise. A native exclusion of the wrapper also
// turns it off, on the Git source or a local clone.
function claudeProvider(settings) {
	const enabled = readFeatureConfig(join(agentDir, "vibes.json"))["claude-code"] ?? featureDefaults["claude-code"];
	const excluded = (settings.packages ?? []).some((pkg) => /\/vibes(?:@[^/]*)?$/.test(pkg?.source ?? "")
		&& pkg.extensions?.some((filter) => /^[!-](?:\.\/)?extensions\/claude-code\.ts$/.test(filter)));
	return enabled && !excluded ? "claude-code" : "anthropic";
}

// Model references and the default provider only: provider-keyed settings and compaction keys carry both routes.
const onClaudeRoute = (value, provider) => {
	if (typeof value === "string") return value.replace(/^(?:anthropic|claude-code)(?=\/claude-|$)/, provider);
	if (Array.isArray(value)) return value.map((item) => onClaudeRoute(item, provider));
	if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, onClaudeRoute(item, provider)]));
	return value;
};

// `before` stands in for the previous template on the update that first ships one.
function sync(template, targetPath, keys = null, section = null, before = {}) {
	const previousPath = join(previousDir, template);
	let previousRoot = existsSync(previousPath) ? read(previousPath) : before;
	let nextRoot = read(join(vibesDir, template));
	const targetRoot = read(targetPath);
	// Also counts as the previous template: its other Claude route, so switching follows the feature.
	let previousOtherRoot = previousRoot;
	if (template === "settings.template.json") {
		// Provider choice is not a template migration: these OAuth grants are not interchangeable.
		const provider = ["openai", "openai-codex"].includes(targetRoot.defaultProvider)
			? targetRoot.defaultProvider
			: targetRoot.enabledModels?.some((model) => model.startsWith("openai/")) ? "openai" : "openai-codex";
		const adapt = (value) => {
			if (typeof value === "string") return value.replace(/^openai(?:-codex)?(?=\/|$)/, provider);
			if (Array.isArray(value)) return value.map(adapt);
			// Sol's 500K metadata override is Codex-only; keep its paired compaction key on that route.
			if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key === "openai-codex/gpt-6.1-sol" ? key : adapt(key), adapt(item)]));
			return value;
		};
		const claude = claudeProvider(targetRoot);
		previousOtherRoot = onClaudeRoute(adapt(previousRoot), claude === "claude-code" ? "anthropic" : "claude-code");
		previousRoot = onClaudeRoute(adapt(previousRoot), claude);
		nextRoot = onClaudeRoute(adapt(nextRoot), claude);
	}
	const path = section ? (Array.isArray(section) ? section : [section]) : [];
	const lookup = (root) => path.reduce((value, key) => value?.[key], root) ?? {};
	const previous = lookup(previousRoot);
	const previousOther = lookup(previousOtherRoot);
	const next = lookup(nextRoot);
	const target = lookup(targetRoot);
	const updated = [];
	const kept = [];
	for (const entry of keys ?? Object.keys({ ...previous, ...next })) {
		const group = [entry].flat();
		const pick = (root) => group.map((key) => root[key]);
		if (isDeepStrictEqual(pick(target), pick(next))) continue;
		if (group.some((key) => key in target) && !isDeepStrictEqual(pick(target), pick(previous)) && !isDeepStrictEqual(pick(target), pick(previousOther))) {
			kept.push(...group);
			continue;
		}
		for (const key of group) {
			if (key in next) target[key] = next[key];
			else delete target[key];
		}
		updated.push(...group);
	}
	if (updated.length > 0) {
		mkdirSync(dirname(targetPath), { recursive: true });
		if (path.length) {
			const parent = path.slice(0, -1).reduce((value, key) => value[key] ??= {}, targetRoot);
			parent[path.at(-1)] = target;
		}
		writeFileSync(targetPath, `${JSON.stringify(targetRoot, null, 2)}\n`);
	}
	console.log(`${targetPath}: ${updated.length ? `updated ${updated.join(", ")}` : "up to date"}`);
	if (kept.length) console.log(`  kept the user's own ${kept.join(", ")}`);
}

sync("settings.template.json", join(agentDir, "settings.json"), SETTINGS_KEYS);
// Sync individual metadata fields, never replace a user's provider or model configuration.
const modelTemplate = "models.template.json";
const previousModels = read(join(previousDir, modelTemplate)).providers ?? {};
const nextModels = read(join(vibesDir, modelTemplate)).providers ?? {};
for (const provider of Object.keys({ ...previousModels, ...nextModels })) {
	const previous = previousModels[provider]?.modelOverrides ?? {};
	const next = nextModels[provider]?.modelOverrides ?? {};
	for (const model of Object.keys({ ...previous, ...next })) {
		sync(modelTemplate, join(agentDir, "models.json"), null, ["providers", provider, "modelOverrides", model]);
	}
}
sync("subagent-config.template.json", join(agentDir, "extensions", "subagent", "config.json"));
// Realtime voice: on Codex Live, Pi receives only the task delegation model's rewrite of what was
// said, so Vibes uses a stronger model than GipPity's default (docs/realtime-voice.md). Until this
// template shipped, everyone had GipPity's default, and /gippity writes it out in full.
// Codex Conversion's voice settings come first. Here rather than in scripts/vibes, because a hotfix
// runs the previous night's script, which calls this file but not the copy.
const copied = migrateVoiceSettings(agentDir);
if (copied) console.log(`Copied realtime voice settings from pi-codex-conversion.json to ${copied}`);
sync("pi-gippity-control.template.json", join(agentDir, "pi-gippity-control.json"), ["taskDelegationModel", "taskDelegationReasoning"], "voice", {
	voice: { taskDelegationModel: "openai-codex/gpt-6-luna", taskDelegationReasoning: "low" },
});

// Match pi-web-access's config lookup without shadowing an existing legacy config (and its providers).
function webSearchConfigPath() {
	const agentPath = join(agentDir, "web-search.json");
	if (process.env.PI_CODING_AGENT_DIR) return agentPath;
	const legacyPath = join(dirname(agentDir), "web-search.json");
	if (process.env.XDG_CONFIG_HOME) {
		const xdgPath = join(process.env.XDG_CONFIG_HOME, "pi", "web-search.json");
		return existsSync(xdgPath) ? xdgPath : existsSync(legacyPath) ? legacyPath : xdgPath;
	}
	return existsSync(agentPath) ? agentPath : existsSync(legacyPath) ? legacyPath : agentPath;
}
// Fix the optional known forcing hook before web loading changes; leave unrelated settings independent.
console.log(patchRadiusWork(agentDir));
const webSearchPath = webSearchConfigPath();
sync("web-search.template.json", webSearchPath, ["toolActivation"]);
sync("web-search.template.json", webSearchPath, ["sourceCheck"], "tools");

// Temporary bridge, remove after 2026-10-13 (agent default, not requested): an update run by a
// script from before 2026-09-30 neither hands over to the script it downloads nor installs the
// hourly hotfix job, but it does run this file. So on that night, install the job from here.
if (process.env.VIBES_UPDATE_LOCKED && !process.env.VIBES_UPDATE_CONTINUED) {
	spawnSync("bash", ["-c", 'source "$1" && install_hotfix_job', "_", join(vibesDir, "scripts", "vibes")], { stdio: "inherit" });
}
