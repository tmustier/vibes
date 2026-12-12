// scripts/migrate-voice-settings.mjs: GipPity Control's (or Codex Conversion's) voice settings reach Live Voice once.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrateVoiceSettings } from "../scripts/migrate-voice-settings.mjs";

const dir = mkdtempSync(join(tmpdir(), "migrate-voice-"));
const gippity = join(dir, "pi-gippity-control.json");
const conversion = join(dir, "pi-codex-conversion.json");
const target = join(dir, "pi-live-voice.json");
const read = () => JSON.parse(readFileSync(target, "utf8"));
const voice = { v3Voice: "cove", realtimeShortcut: "ctrl+alt+v", dictationShortcutMode: "toggle", inputDevice: "coreaudio:Headset", outputDevice: "coreaudio:Speakers", taskDelegationModel: "openai-codex/gpt-6.1-sol", taskDelegationReasoning: "medium" };
const cli = () => execFileSync("node", [new URL("../scripts/migrate-voice-settings.mjs", import.meta.url).pathname, dir], { encoding: "utf8" });
try {
	assert.equal(await migrateVoiceSettings(dir), undefined, "no legacy settings: nothing to do");
	assert.equal(existsSync(target), false);

	writeFileSync(conversion, JSON.stringify({ tools: { webRun: false } }));
	assert.equal(await migrateVoiceSettings(dir), undefined, "Codex Conversion without voice settings: nothing to do");
	assert.equal(existsSync(target), false);

	const original = JSON.stringify({ voice, lan: { port: 43999 } });
	writeFileSync(gippity, original);
	assert.equal(await migrateVoiceSettings(dir), target);
	const saved = read();
	assert.equal(saved.shortcuts.voice, "ctrl+alt+v", "shortcuts carry over");
	assert.equal(saved.shortcuts.dictationMode, "toggle");
	assert.equal(saved.lan.port, 43999);
	for (const key of ["v3Voice", "inputDevice", "outputDevice", "taskDelegationModel", "taskDelegationReasoning"]) {
		assert.equal(saved.openai[key], voice[key], `${key} carries over`);
	}
	assert.equal(readFileSync(gippity, "utf8"), original, "GipPity's file is left alone");

	writeFileSync(target, JSON.stringify({ openai: { v3Voice: "juniper" } }));
	assert.equal(await migrateVoiceSettings(dir), undefined, "Live Voice settings exist: they stay the user's");
	assert.deepEqual(read(), { openai: { v3Voice: "juniper" } });

	rmSync(target);
	rmSync(gippity);
	writeFileSync(conversion, JSON.stringify({ voice: { v3Voice: "ember" } }));
	assert.match(cli(), /Copied realtime voice settings/, "Codex Conversion's voice settings count too");
	assert.equal(read().openai.v3Voice, "ember");
	assert.equal(cli(), "", "CLI is quiet once done");

	rmSync(target);
	rmSync(conversion);
	const grok = join(dir, "grok-realtime.json");
	const legacyGrok = JSON.stringify({ voiceShortcut: "ctrl+alt+v", port: 43999 });
	writeFileSync(grok, legacyGrok);
	assert.equal(await migrateVoiceSettings(dir), target);
	assert.equal(read().provider, "grok");
	assert.equal(read().shortcuts.voice, "ctrl+alt+v");
	assert.equal(read().lan.port, 43999);
	assert.equal(readFileSync(grok, "utf8"), legacyGrok);
} finally {
	rmSync(dir, { recursive: true, force: true });
}
console.log("ok");
