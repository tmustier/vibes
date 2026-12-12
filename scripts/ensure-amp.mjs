#!/usr/bin/env node
// Install the Amp CLI (not the desktop app) when missing; leave existing installations alone.
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { featureDefaults, readFeatureConfig } from "../lib/features.ts";

const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
const features = readFeatureConfig(join(agentDir, "vibes.json"));
if (!(features["amp-orbs"] ?? featureDefaults["amp-orbs"])) process.exit(0);

const found = spawnSync("bash", ["-c", 'command -v amp'], { encoding: "utf8" });
if (found.status === 0) {
	console.log("Amp CLI is already installed; left alone.");
	process.exit(0);
}
// agent-default (not a user rule): 2026-12-08. Bound the installer fetch so a hung network fails cleanly.
const install = spawnSync(
	"bash",
	["-o", "pipefail", "-c", "curl -fsSL --max-time 60 https://ampcode.com/install.sh | bash"],
	{ stdio: ["ignore", "inherit", "inherit"] },
);
if (install.error) console.error(install.error.message);
if (install.status !== 0) process.exit(install.status ?? 1);
console.log("Amp CLI installed. Run `amp login` to sign in.");
