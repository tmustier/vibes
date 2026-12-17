#!/usr/bin/env node
// Remove what Vibes itself installed for the browser and desktop tools UI Harness replaced, and for
// the ChatGPT for Work update job (both removed 17 December 2026): only what Vibes recorded making.
// `scripts/home-update`, `vibes update` and hotfixes run this, and so does an old ChatGPT job's
// `vibes chatgpt-update` until the job is gone.
//
// The pi-computer-use helper: Vibes built it from a checkout in ~/.pi/agent/vibes-computer-use and
// recorded the app it installed in ~/.pi/agent/vibes-computer-use.json. The app stays when the user's
// own pi-computer-use package uses it. Vibes recorded nothing about the Surf runtime, native host or
// Chrome extension, or pi-browser's profile, so those stay: docs/existing-setups.md says how to remove them.
//
// The ai.vibes.chatgpt-update launchd job, its state file and the Sparkle CLI it built go. The
// ChatGPT for Work app stays installed, with whatever update ChatGPT's own updater has staged.
// agent-default (not a user rule): 2026-12-17. Remove once every Mac has updated.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, join } from "node:path";

const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
const state = join(agentDir, "vibes-computer-use.json");
const buildDir = join(agentDir, "vibes-computer-use");
const CHATGPT_JOB = "ai.vibes.chatgpt-update";
const chatgptPlist = join(homedir(), "Library", "LaunchAgents", `${CHATGPT_JOB}.plist`);
const chatgptFiles = [join(agentDir, "vibes-chatgpt-update.json"), join(agentDir, "chatgpt-updater")];
const readJson = (path, fallback) => {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return fallback;
	}
};

/** Whether the user's own Pi settings install pi-computer-use, whose extension uses the same app. */
function ownPiComputerUse() {
	const settings = readJson(join(agentDir, "settings.json"), {});
	return (settings.packages ?? []).some((pkg) => /pi-computer-use/.test(typeof pkg === "string" ? pkg : pkg?.source ?? ""));
}

if (process.argv[2] !== "remove") {
	console.error("usage: retired-tools.mjs remove");
	process.exit(2);
}
const removed = [];
if (existsSync(state)) {
	const { app } = readJson(state, {});
	if (typeof app === "string" && basename(app) === "pi-computer-use.app" && existsSync(app)) {
		if (ownPiComputerUse()) {
			console.log(`Left ${app}: your own pi-computer-use package uses it.`);
		} else {
			// A helper a Pi session started keeps running from the deleted app; stop it only when no Pi is open.
			if (spawnSync("pgrep", ["-x", "pi"], { stdio: "ignore" }).status !== 0) {
				spawnSync("pkill", ["-f", `${join(app, "Contents", "MacOS", "bridge")} serve`], { stdio: "ignore" });
			}
			rmSync(app, { recursive: true, force: true });
			removed.push(app);
		}
	}
	rmSync(state, { force: true });
	removed.push(state);
}
if (existsSync(buildDir)) {
	rmSync(buildDir, { recursive: true, force: true });
	removed.push(buildDir);
}
for (const path of chatgptFiles) {
	if (!existsSync(path)) continue;
	rmSync(path, { recursive: true, force: true });
	removed.push(path);
}
// Only the job Vibes wrote: it runs `vibes chatgpt-update`.
const vibesJob = existsSync(chatgptPlist) && readFileSync(chatgptPlist, "utf8").includes("<string>chatgpt-update</string>");
if (vibesJob) {
	rmSync(chatgptPlist, { force: true });
	removed.push(chatgptPlist);
}
console.log(removed.length ? `Removed what Vibes installed for the retired browser, desktop and ChatGPT update tools: ${removed.join(", ")}` : "Nothing left from the retired browser, desktop and ChatGPT update tools.");
// Last: when the job itself runs this, unloading it ends this process.
if (vibesJob) spawnSync("launchctl", ["bootout", `gui/${userInfo().uid}/${CHATGPT_JOB}`], { stdio: "ignore" });
