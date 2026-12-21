// Realtime voice's task delegation model follows the Vibes template unless the user chose their own.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const team = { taskDelegationModel: "openai-codex/gpt-6.1-sol", taskDelegationReasoning: "medium" };
const liveDefault = { taskDelegationModel: "default", taskDelegationReasoning: "low" };
assert.deepEqual(JSON.parse(readFileSync("pi-live-voice.template.json", "utf8")), { openai: team });
assert.equal(existsSync("pi-gippity-control.template.json"), false);
const root = mkdtempSync(join(tmpdir(), "vibes-voice-settings-"));
const write = (path, value) => {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify(value));
};
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
try {
	const previous = join(root, "previous");
	const vibes = join(root, "vibes");
	const agent = join(root, "agent");
	const config = join(agent, "pi-live-voice.json");
	mkdirSync(previous);
	write(join(vibes, "pi-live-voice.template.json"), { openai: team });
	const sync = () => execFileSync(process.execPath, ["scripts/sync-settings.mjs", previous, vibes, agent], { env: { ...process.env, VIBES_UPDATE_LOCKED: "" } });
	const devices = { inputDevice: "coreaudio:Headset", v3Voice: "cove" };

	// No legacy settings: the file gets the team's model.
	sync();
	assert.deepEqual(read(config), { openai: team });
	// Live Voice's own default written out by /live-voice moves to the team's; other settings stay.
	write(config, { lan: { port: 43120 }, openai: { ...devices, ...liveDefault } });
	sync();
	assert.deepEqual(read(config), { lan: { port: 43120 }, openai: { ...devices, ...team } });

	// A model the user chose stays theirs, on the first update and later ones.
	const own = { taskDelegationModel: `anthropic/${JSON.parse(readFileSync("settings.template.json", "utf8")).enabledModels.find((ref) => ref.includes("claude-opus")).replace(/^[^/]*\/|:.*$/g, "")}`, taskDelegationReasoning: "high" };
	write(config, { openai: { ...devices, ...own } });
	sync();
	assert.deepEqual(read(config), { openai: { ...devices, ...own } });
	write(join(previous, "pi-live-voice.template.json"), { openai: team });
	sync();
	assert.deepEqual(read(config), { openai: { ...devices, ...own } });
	rmSync(join(previous, "pi-live-voice.template.json"));

	// API Live picks its own rewrite model: Vibes leaves its delegation settings alone.
	write(config, { openai: { model: "api-live-1.1", ...liveDefault } });
	sync();
	assert.deepEqual(read(config), { openai: { model: "api-live-1.1", ...liveDefault } });

	// Moving from GipPity: its settings are saved to Live Voice's file before the template is applied,
	// so the user's shortcuts and devices survive, and the template does not stop Live Voice's seeding.
	rmSync(config);
	write(join(agent, "pi-gippity-control.json"), { voice: { ...devices, realtimeShortcut: "ctrl+alt+v", taskDelegationModel: "openai-codex/gpt-6-luna", taskDelegationReasoning: "low" } });
	sync();
	const migrated = read(config);
	assert.equal(migrated.shortcuts.voice, "ctrl+alt+v");
	assert.equal(migrated.openai.inputDevice, devices.inputDevice);
	assert.equal(migrated.openai.v3Voice, devices.v3Voice);
	assert.ok(existsSync(join(agent, "pi-gippity-control.json")), "GipPity's file stays");
	// A GipPity user who chose their own delegation model keeps it.
	rmSync(config);
	write(join(agent, "pi-gippity-control.json"), { voice: { ...devices, ...own } });
	sync();
	assert.equal(read(config).openai.taskDelegationModel, own.taskDelegationModel);
	assert.doesNotMatch(readFileSync("scripts/vibes", "utf8"), /migrate-voice-settings/, "one copy step, which a hotfix's previous script also runs");
} finally {
	rmSync(root, { recursive: true, force: true });
}
console.log("ok");
