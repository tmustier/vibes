// lib/model-sync.mjs: model choices follow the template model by model, even in an edited list.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SUCCESSORS, modelId, syncModelList, upgradeLiveVoice, upgradeSettings } from "../lib/model-sync.mjs";

const template = JSON.parse(readFileSync("settings.template.json", "utf8"));
assert.equal(SUCCESSORS["gpt-6-astra"], "gpt-6.3-astra");
assert.ok(!template.enabledModels.some((ref) => ref.includes("gpt-6-astra")), "6.3 Astra replaces 6 Astra in the template");
const before63 = template.enabledModels.map((ref) => ref.replace("gpt-6.3-astra", "gpt-6-astra"));

const root = mkdtempSync(join(tmpdir(), "vibes-model-sync-"));
const write = (path, value) => writeFileSync(path, JSON.stringify(value));
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
try {
	const previous = join(root, "previous"), agent = join(root, "agent");
	mkdirSync(previous); mkdirSync(agent);
	const settingsPath = join(agent, "settings.json");
	const run = ({ prev, settings, keep, fresh = true }) => {
		write(join(previous, "settings.template.json"), prev);
		if (settings) write(settingsPath, settings);
		write(join(agent, "vibes.json"), keep ? { features: {}, keepModels: keep } : { features: {} });
		if (fresh) rmSync(join(agent, "vibes-models.json"), { force: true });
		execFileSync(process.execPath, ["scripts/sync-settings.mjs", previous, process.cwd(), agent], { env: { ...process.env, VIBES_UPDATE_LOCKED: "" } });
		return read(settingsPath);
	};
	const prevTemplate = { ...template, enabledModels: before63 };

	// An edited list used to miss model updates. Upgrade Astra in place and keep the user's Fable route.
	const edited = ["anthropic/claude-fable-5-2", "claude-code/claude-opus-5-5:medium", "openai-codex/gpt-6.1-sol", "openai-codex/gpt-6-astra"];
	let synced = run({ prev: prevTemplate, settings: { ...template, enabledModels: edited } });
	assert.deepEqual(synced.enabledModels, ["anthropic/claude-fable-5-2", "claude-code/claude-opus-5-5:medium", "openai-codex/gpt-6.1-sol", "openai-codex/gpt-6.3-astra"]);
	// The same list with both Astras: one 6.3 Astra, no duplicate.
	synced = run({ prev: prevTemplate, settings: { ...template, enabledModels: [...edited, "openai-codex/gpt-6.3-astra"] } });
	assert.deepEqual(synced.enabledModels, ["anthropic/claude-fable-5-2", "claude-code/claude-opus-5-5:medium", "openai-codex/gpt-6.1-sol", "openai-codex/gpt-6.3-astra"]);

	// Distinct providers and thinking levels are intentional, even for the same model ID.
	const variants = ["openai/gpt-6-astra:high", "openai/gpt-6-astra:low", "openai-codex/gpt-6-astra:high"];
	synced = run({ prev: prevTemplate, settings: { ...template, enabledModels: variants } });
	assert.deepEqual(synced.enabledModels, variants.map((ref) => ref.replace("gpt-6-astra", "gpt-6.3-astra")));

	// An edited list without either Astra still gets the template's new model, once.
	const noAstra = ["anthropic/claude-fable-5-2", "openai-codex/gpt-6.1-sol"];
	synced = run({ prev: prevTemplate, settings: { ...template, enabledModels: noAstra } });
	assert.deepEqual(synced.enabledModels, [...noAstra, "openai-codex/gpt-6.3-astra:medium"]);
	// Removed afterwards, it stays removed on later updates.
	const removed = { ...synced, enabledModels: noAstra };
	assert.deepEqual(run({ prev: template, settings: removed, fresh: false }).enabledModels, noAstra);
	assert.deepEqual(run({ prev: template, settings: undefined, fresh: false }).enabledModels, noAstra, "and on the update after");

	// Upgrades reach every model setting and keep the user's provider and thinking level. A future
	// successor is added in this process only; the script's end-to-end path is covered above.
	SUCCESSORS["claude-opus-5-4"] = "claude-opus-5-5";
	const own = () => ({
		enabledModels: ["anthropic/claude-opus-5-4:high", "openai-codex/gpt-6.1-sol"],
		defaultProvider: "anthropic",
		defaultModel: "claude-opus-5-4",
		subagents: { agentOverrides: { worker: { model: "anthropic/claude-opus-5-4:low" } } },
		compaction: { modelOverrides: { "anthropic/claude-opus-5-4": { reserveTokens: 600000 } } },
	});
	let settings = own();
	assert.deepEqual(upgradeSettings(settings, new Set()), ["enabledModels", "defaultModel", "subagents", "compaction"]);
	assert.deepEqual(settings, {
		enabledModels: ["anthropic/claude-opus-5-5:high", "openai-codex/gpt-6.1-sol"],
		defaultProvider: "anthropic",
		defaultModel: "claude-opus-5-5",
		subagents: { agentOverrides: { worker: { model: "anthropic/claude-opus-5-5:low" } } },
		compaction: { modelOverrides: { "anthropic/claude-opus-5-5": { reserveTokens: 600000 } } },
	});
	const voicePath = join(agent, "pi-live-voice.json");
	write(voicePath, { openai: { taskDelegationModel: "anthropic/claude-opus-5-4", taskDelegationReasoning: "high" } });
	assert.equal(upgradeLiveVoice(agent, new Set(["claude-opus-5-4"])), false);
	assert.equal(upgradeLiveVoice(agent, new Set()), true);
	assert.equal(read(voicePath).openai.taskDelegationModel, "anthropic/claude-opus-5-5");
	// keepModels: an old model kept on purpose stays everywhere.
	settings = own();
	assert.deepEqual(upgradeSettings(settings, new Set(["claude-opus-5-4"])), []);
	assert.deepEqual(settings, own());
	delete SUCCESSORS["claude-opus-5-4"];

	// A model the template drops leaves lists it was offered to; a user's own model, or a kept one, stays.
	const statePath = join(agent, "vibes-models.json");
	const offeredAll = () => write(statePath, { offered: template.enabledModels.map(modelId) });
	const dropped = template.enabledModels.filter((ref) => !ref.includes("fable"));
	const withOwn = () => ({ enabledModels: ["claude-code/claude-fable-5-2", "openai-codex/gpt-6.1-sol", "openai-codex/my-own"] });
	offeredAll();
	settings = withOwn();
	assert.deepEqual(syncModelList(settings, dropped, undefined, new Set(), statePath), { added: [], removed: ["claude-fable-5-2"] });
	assert.deepEqual(settings.enabledModels, ["openai-codex/gpt-6.1-sol", "openai-codex/my-own"]);
	offeredAll();
	settings = withOwn();
	syncModelList(settings, dropped, undefined, new Set(["claude-fable-5-2"]), statePath);
	assert.deepEqual(settings.enabledModels, withOwn().enabledModels, "kept models are not dropped");

	// An unedited list still follows the template exactly, and a repeat sync changes nothing.
	synced = run({ prev: prevTemplate, settings: prevTemplate });
	assert.deepEqual(synced.enabledModels, template.enabledModels);
	assert.deepEqual(run({ prev: template, settings: synced, fresh: false }), synced);
	assert.ok(existsSync(join(agent, "vibes-models.json")));

	// Pins apply before the whole-setting sync, even when the settings exactly match the old template.
	const pinned = structuredClone(prevTemplate);
	pinned.defaultProvider = "openai-codex";
	pinned.defaultModel = "gpt-6-astra";
	pinned.subagents.agentOverrides.worker.model = "openai-codex/gpt-6-astra";
	pinned.compaction.modelOverrides["openai-codex/gpt-6-astra"] = { reserveTokens: 12345 };
	const delegation = { openai: { taskDelegationModel: "openai-codex/gpt-6-astra" } };
	write(voicePath, delegation);
	write(join(previous, "pi-live-voice.template.json"), delegation);
	synced = run({ prev: pinned, settings: pinned, keep: ["gpt-6-astra"] });
	assert.deepEqual(synced, { ...pinned, enabledModels: [...before63, "openai-codex/gpt-6.3-astra:medium"] });
	assert.equal(read(voicePath).openai.taskDelegationModel, delegation.openai.taskDelegationModel);
	assert.deepEqual(run({ prev: template, settings: synced, keep: ["gpt-6-astra"], fresh: false }), synced);

	// keepModels takes model IDs only.
	write(join(agent, "vibes.json"), { keepModels: ["anthropic/claude-opus-5-4"] });
	const bad = spawnSync(process.execPath, ["scripts/sync-settings.mjs", previous, process.cwd(), agent], { encoding: "utf8" });
	assert.notEqual(bad.status, 0);
	assert.match(bad.stderr, /keepModels must list model IDs/);
	console.log("model sync: ok");
} finally {
	rmSync(root, { recursive: true, force: true });
}
