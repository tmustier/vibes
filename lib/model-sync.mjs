// Model choices that follow the template per model, not per whole setting (scripts/sync-settings.mjs).
//
// - SUCCESSORS replaces a model with its newer version wherever the user's settings name it, keeping
//   their provider and thinking level, unless they list the old model in `keepModels` in vibes.json.
// - A model the shared template adds to `enabledModels` is added to each user's list once; one they
//   remove later stays removed. A model the template drops is removed again, unless kept.
//   `vibes-models.json` records which template models each user has been offered.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

// Old model ID → its replacement. Add an entry when Vibes moves to a newer version of a model.
export const SUCCESSORS = {
	"gpt-6-astra": "gpt-6.3-astra",
};

// Users who had no record yet had not been offered these (2026-12-12: lists people had edited missed
// GPT-6.3 Astra, because the whole list was treated as their own).
const NOT_YET_OFFERED = ["gpt-6.3-astra"];

/** `provider/model:thinking`, `provider/model` or `model` → `model`. */
export const modelId = (ref) => ref.replace(/^[^/]*\//, "").replace(/:[a-z]+$/, "");

/** The newest version of a model, unless the user keeps it. */
function newest(id, keep) {
	const seen = new Set();
	while (Object.hasOwn(SUCCESSORS, id) && !keep.has(id) && !seen.has(id)) {
		seen.add(id);
		id = SUCCESSORS[id];
	}
	return id;
}

/** Replace the model ID in a reference, keeping its provider and thinking level. */
function upgradeRef(ref, keep) {
	const id = modelId(ref);
	const next = newest(id, keep);
	return next === id ? ref : ref.replace(id, next);
}

/** Upgrade every model reference in Pi settings. Returns the names of the settings it changed. */
export function upgradeSettings(settings, keep) {
	const changed = new Set();
	const set = (name, before, after) => {
		if (JSON.stringify(before) !== JSON.stringify(after)) changed.add(name);
		return after;
	};
	if (Array.isArray(settings.enabledModels)) {
		// Only collapse identical references. Different providers and thinking levels are user choices.
		const upgraded = settings.enabledModels.map((ref) => upgradeRef(ref, keep));
		settings.enabledModels = set("enabledModels", settings.enabledModels, [...new Set(upgraded)]);
	}
	if (typeof settings.defaultModel === "string") {
		settings.defaultModel = set("defaultModel", settings.defaultModel, upgradeRef(settings.defaultModel, keep));
	}
	// Subagent models sit under `model` keys at any depth (agentOverrides, agentOverridesByProvider).
	const walk = (value) => {
		if (Array.isArray(value)) return value.map(walk);
		if (!value || typeof value !== "object") return value;
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === "model" && typeof item === "string" ? upgradeRef(item, keep) : walk(item)]));
	};
	if (settings.subagents) settings.subagents = set("subagents", settings.subagents, walk(settings.subagents));
	// A compaction budget moves to the new model unless that model already has one.
	const overrides = settings.compaction?.modelOverrides;
	if (overrides) {
		for (const key of Object.keys(overrides)) {
			const next = upgradeRef(key, keep);
			if (next === key) continue;
			if (!Object.hasOwn(overrides, next)) overrides[next] = overrides[key];
			delete overrides[key];
			changed.add("compaction");
		}
	}
	return [...changed];
}

/**
 * Offer the template's new models and withdraw the ones it dropped, model by model.
 * `template` is already on the user's provider routes. Returns the models added and removed.
 */
export function syncModelList(settings, template, previousTemplate, keep, statePath) {
	const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : null;
	// A newer version counts as a new offer: someone who removed GPT-6 Astra still gets GPT-6.3 Astra once.
	const offered = new Set(state?.offered ?? (previousTemplate ?? []).map(modelId).filter((id) => !NOT_YET_OFFERED.includes(id)));
	const list = settings.enabledModels ?? [];
	const ids = new Set(template.map(modelId));
	const added = [];
	const removed = [];
	for (const ref of template) {
		const id = modelId(ref);
		if (offered.has(id) || list.some((own) => modelId(own) === id)) continue;
		list.push(ref);
		added.push(id);
	}
	for (const id of offered) {
		if (ids.has(id) || keep.has(id)) continue;
		const before = list.length;
		list.splice(0, list.length, ...list.filter((own) => modelId(own) !== id));
		if (list.length < before) removed.push(id);
	}
	if (added.length || removed.length) settings.enabledModels = list;
	mkdirSync(dirname(statePath), { recursive: true });
	writeFileSync(statePath, `${JSON.stringify({ offered: [...ids] }, null, 2)}\n`);
	return { added, removed };
}

/** Upgrade the model Live Voice hands tasks to. */
export function upgradeLiveVoice(agentDir, keep) {
	const path = join(agentDir, "pi-live-voice.json");
	if (!existsSync(path)) return false;
	const config = JSON.parse(readFileSync(path, "utf8"));
	const model = config.openai?.taskDelegationModel;
	if (typeof model !== "string" || model === "default" || upgradeRef(model, keep) === model) return false;
	config.openai.taskDelegationModel = upgradeRef(model, keep);
	writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
	return true;
}
