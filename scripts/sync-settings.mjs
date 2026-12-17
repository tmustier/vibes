#!/usr/bin/env node
// Keep the shared model, thinking level, cache warming, display, compaction, subagent and web-tool settings current on each `vibes update`.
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
import { featureDefaults, readFeatureConfig, readKeepModels } from "../lib/features.ts";
import { modelId, syncModelList, upgradeLiveVoice, upgradeSettings } from "../lib/model-sync.mjs";
import { migrateVoiceSettings } from "./migrate-voice-settings.mjs";

// A group of keys syncs as one: a model the user chose stays with the provider it came from.
const SETTINGS_KEYS = [
	"enabledModels",
	["defaultProvider", "defaultModel"],
	"defaultThinkingLevel",
	"cacheWarming",
	"tuiMode",
];

const [previousDir, vibesDir, agentDir] = process.argv.slice(2);
const keep = new Set(readKeepModels(join(agentDir, "vibes.json")));

const read = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {});

// Claude models go through the user's Claude subscription (`claude-code`) while that Vibes feature
// loads, and through Pi's own Anthropic sign-in otherwise. A native exclusion of the wrapper also
// turns it off.
function claudeProvider(settings) {
	const enabled = readFeatureConfig(join(agentDir, "vibes.json"))["claude-code"] ?? featureDefaults["claude-code"];
	const excluded = (settings.packages ?? []).some((pkg) => /github\.com\/tmustier\/vibes/.test(pkg?.source ?? "")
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

// A settings template on the user's OpenAI and Claude routes, and on the other Claude route.
function onUserRoutes(templateRoot, targetRoot) {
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
	return [onClaudeRoute(adapt(templateRoot), claude), onClaudeRoute(adapt(templateRoot), claude === "claude-code" ? "anthropic" : "claude-code")];
}

// A model in keepModels is the user's choice even where the setting still matches the old
// template. Otherwise whole-setting sync would drop it before the per-model pass sees it.
function dropsKeptModel(key, current, next) {
	if (key === "enabledModels" && Array.isArray(current)) {
		const ids = new Set((next ?? []).map(modelId));
		return current.some((ref) => keep.has(modelId(ref)) && !ids.has(modelId(ref)));
	}
	if (["defaultModel", "taskDelegationModel", "model"].includes(key) && typeof current === "string") {
		return keep.has(modelId(current)) && (typeof next !== "string" || modelId(current) !== modelId(next));
	}
	if (current && typeof current === "object") {
		return Object.entries(current).some(([child, value]) => dropsKeptModel(child, value, next?.[child]));
	}
	return false;
}

// `before` stands in for the previous template on the update that first ships one.
function sync(template, targetPath, keys = null, section = null, before = {}) {
	const previousPath = join(previousDir, template);
	let previousRoot = existsSync(previousPath) ? read(previousPath) : before;
	let nextRoot = read(join(vibesDir, template));
	const targetRoot = read(targetPath);
	// Also counts as the previous template: its other Claude route, so switching follows the feature.
	let previousOtherRoot = previousRoot;
	if (template === "settings.template.json") {
		[previousRoot, previousOtherRoot] = onUserRoutes(previousRoot, targetRoot);
		[nextRoot] = onUserRoutes(nextRoot, targetRoot);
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
		const pinned = keep.size > 0 && group.some((key) => path.at(-1) === "modelOverrides"
			? !(key in next) && keep.has(modelId(key))
			: dropsKeptModel(key, target[key], next[key]));
		const customized = group.some((key) => key in target) && !isDeepStrictEqual(pick(target), pick(previous)) && !isDeepStrictEqual(pick(target), pick(previousOther));
		if (pinned || customized) {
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
// Subagents sync per agent and per setting, so a user's own override (another agent, another model)
// does not hold back the rest: `tools: "inherit"` reached nobody who had changed anything in the block.
{
	const settings = read(join(agentDir, "settings.json"));
	const roots = [
		...onUserRoutes(read(join(previousDir, "settings.template.json")), settings),
		onUserRoutes(read(join(vibesDir, "settings.template.json")), settings)[0],
	].map((root) => root.subagents ?? {});
	const keys = (path) => [...new Set(roots.flatMap((root) => Object.keys(path.reduce((value, key) => value?.[key], root) ?? {})))];
	const syncSection = (path, only = keys(path)) => sync("settings.template.json", join(agentDir, "settings.json"), only, ["subagents", ...path]);
	syncSection([], keys([]).filter((key) => !["agentOverrides", "agentOverridesByProvider"].includes(key)));
	for (const agent of keys(["agentOverrides"])) syncSection(["agentOverrides", agent]);
	for (const provider of keys(["agentOverridesByProvider"])) {
		for (const agent of keys(["agentOverridesByProvider", provider])) syncSection(["agentOverridesByProvider", provider, agent]);
	}
}
// Compaction syncs per setting and per model override, so a user's own extra override does not
// hold back a model the template adds (the claude-code keys reached nobody who had one).
const compactionKeys = (root) => Object.keys(root.compaction ?? {}).filter((key) => key !== "modelOverrides");
const settingsTemplates = [read(join(previousDir, "settings.template.json")), read(join(vibesDir, "settings.template.json"))];
sync("settings.template.json", join(agentDir, "settings.json"), [...new Set(settingsTemplates.flatMap(compactionKeys))], "compaction");
sync("settings.template.json", join(agentDir, "settings.json"), null, ["compaction", "modelOverrides"]);
// Thinking levels per model, so choosing Fable with /model starts at high, not the default level.
sync("settings.template.json", join(agentDir, "settings.json"), null, "modelThinkingLevels");
// Then model by model, for settings the user has made their own: newer versions replace old models
// unless kept in vibes.json, and the template's new models join an edited list once (lib/model-sync.mjs).
{
	const settingsPath = join(agentDir, "settings.json");
	const settings = read(settingsPath);
	const upgraded = upgradeSettings(settings, keep);
	const [template] = onUserRoutes(read(join(vibesDir, "settings.template.json")), settings);
	const previousTemplate = existsSync(join(previousDir, "settings.template.json")) ? read(join(previousDir, "settings.template.json")).enabledModels : undefined;
	const { added, removed } = syncModelList(settings, template.enabledModels ?? [], previousTemplate, keep, join(agentDir, "vibes-models.json"));
	if (upgraded.length || added.length || removed.length) writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
	if (upgraded.length) console.log(`${settingsPath}: moved to newer models in ${upgraded.join(", ")}`);
	if (added.length) console.log(`${settingsPath}: added ${added.join(", ")} to enabledModels`);
	if (removed.length) console.log(`${settingsPath}: removed ${removed.join(", ")} from enabledModels`);
	if (keep.size) console.log(`  kept by keepModels in vibes.json: ${[...keep].join(", ")}`);
}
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
// said, so Vibes uses a stronger model than Live Voice's default (docs/realtime-voice.md).
// The user's GipPity Control (or Codex Conversion) settings are saved to Live Voice's file first, or
// writing the template's keys there would stop Live Voice seeding from them. Here rather than in
// scripts/vibes, because a hotfix runs the previous night's script, which calls this file but not the copy.
const copied = await migrateVoiceSettings(agentDir);
if (copied) console.log(`Copied realtime voice settings to ${copied}`);
// Before Live Voice's template shipped, a user who had not chosen a model had Live Voice's default
// ("default" at "low"), or GipPity's team model, which the seeding carried over and matches the template.
// API Live picks its own rewrite model, as GipPity always did there; leave it alone.
const liveVoice = join(agentDir, "pi-live-voice.json");
if (read(liveVoice).openai?.model !== "api-live-1.1") {
	sync("pi-live-voice.template.json", liveVoice, ["taskDelegationModel", "taskDelegationReasoning"], "openai", {
		openai: { taskDelegationModel: "default", taskDelegationReasoning: "low" },
	});
	if (upgradeLiveVoice(agentDir, keep)) console.log(`${liveVoice}: moved to a newer task delegation model`);
}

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
