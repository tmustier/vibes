#!/usr/bin/env node
// Carries realtime voice settings from GipPity Control (and older Codex Conversion and Grok Realtime
// files) to Live Voice, once. Live Voice seeds its settings from those files only while
// pi-live-voice.json is missing, and saves them on the user's first change. sync-settings.mjs then
// writes the shared task delegation model into pi-live-voice.json, which would stop that seeding and
// lose the user's shortcuts and audio devices. So this saves Live Voice's own seeded settings first,
// through its host-settings export. The legacy files stay as they are.
//   node scripts/migrate-voice-settings.mjs <agent dir>
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// The files Live Voice seeds from (src/config/migration.ts). Codex Conversion's counts only with voice settings.
function hasLegacySettings(agentDir) {
	if (["pi-gippity-control.json", "grok-realtime.json"].some((name) => existsSync(join(agentDir, name)))) return true;
	const conversion = join(agentDir, "pi-codex-conversion.json");
	try {
		const { voice } = JSON.parse(readFileSync(conversion, "utf8"));
		return Boolean(voice) && typeof voice === "object";
	} catch {
		return false;
	}
}

/** The path written, or undefined when Live Voice already has settings or there is nothing to carry over. */
export async function migrateVoiceSettings(agentDir) {
	agentDir = resolve(agentDir);
	const target = join(agentDir, "pi-live-voice.json");
	if (existsSync(target) || !hasLegacySettings(agentDir)) return undefined;
	const { hostSettings } = await import("@howaboua/pi-live-voice/host-settings");
	// Reading without a patch seeds from the legacy files; an empty patch saves the seeded settings.
	const { identity } = await hostSettings({ agentDir, models: [] });
	await hostSettings({ agentDir, models: [], identity, patch: {} });
	return target;
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const target = await migrateVoiceSettings(process.argv[2]);
	if (target) console.log(`Copied realtime voice settings to ${target}`);
}
