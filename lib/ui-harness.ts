// Shared by extensions/ui-harness.ts, scripts/ui-harness-helper.mjs and scripts/agent-skills.mjs.
//
// Vibes installs browser-use/ui-harness (Go MCP binary + macOS helper app) from a reviewed pinned
// commit and signs the macOS helper with a local certificate kept on this Mac, so Accessibility
// and Screen Recording permissions survive updates. On Apple silicon it downloads the build
// .github/workflows/ui-harness.yml made of that commit; elsewhere, or if that fails, it compiles it.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const REPOSITORY = "https://github.com/browser-use/ui-harness.git";
export const PINNED_COMMIT = "e8f014d7039a880cb6d539941f904b209c97e0b5";
/**
 * That workflow's build of PINNED_COMMIT, for macOS on Apple silicon. When moving the pin, set this
 * to undefined; the workflow's summary gives the new value. Until then every Mac compiles it.
 */
export const PREBUILT: { commit: string; url: string; sha256: string } | undefined = {
	commit: "e8f014d7039a880cb6d539941f904b209c97e0b5",
	url: "https://github.com/tmustier/vibes/releases/download/ui-harness-e8f014d/ui-harness-darwin-arm64.tar.gz",
	sha256: "3a22b2c2f5d26a85d7d3b14a88a3d25829a67f6920ffda91b856017ebf56a4f1",
};
export const LOCAL_SIGNING_COMMON_NAME = "ui-harness Local Signing (local.ui-harness.mac-tools)";
export const MCP_SERVER_NAME = "ui_harness";

const agentDir = () => process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");

/** What Vibes last built: `{ commit, binary, app, skillDir }`. */
export const statePath = () => join(agentDir(), "vibes-ui-harness.json");
export const rootDir = () => join(agentDir(), "vibes-ui-harness");
export const sourceDir = () => join(rootDir(), "source");
export const binaryPath = () => join(rootDir(), "bin", "ui-harness");
export const helperAppPath = () => join(rootDir(), "UI Harness Mac Tools.app");
export const skillDir = () => join(rootDir(), "skill");

/** Whether Vibes' build of the pinned ui-harness commit is in place. */
export function uiHarnessBuilt(platform: NodeJS.Platform = process.platform): boolean {
	const binary = binaryPath();
	const skill = join(skillDir(), "SKILL.md");
	const app = platform === "darwin" ? helperAppPath() : null;
	if (!existsSync(binary) || !existsSync(skill)) return false;
	if (app && !existsSync(join(app, "Contents", "MacOS", "ui-harness-mac-tools"))) return false;
	try {
		const state = JSON.parse(readFileSync(statePath(), "utf8"));
		return state.commit === PINNED_COMMIT && state.binary === binary && (state.app ?? null) === app;
	} catch {
		return false;
	}
}

export const helperExecutablePath = () => join(helperAppPath(), "Contents", "MacOS", "ui-harness-mac-tools");

/**
 * How ui-harness starts its macOS helper. When the app running Pi (the terminal) already has Accessibility and
 * Screen Recording, the helper runs as Pi's child and uses those grants, so nothing else needs granting. Otherwise
 * (no terminal, or a terminal without them) it runs as UI Harness Mac Tools.app with the app's own grants.
 */
export function uiHarnessMcpConfig(platform: NodeJS.Platform = process.platform, inheritPermissions = false) {
	const env = platform === "darwin" ? { BH_COMPUTER_USE_COMMAND: inheritPermissions ? helperExecutablePath() : helperAppPath() } : undefined;
	return {
		command: binaryPath(),
		args: ["mcp"],
		...(env ? { env } : {}),
		description: "Control logged-in Chrome tabs via CDP and native macOS app windows via Accessibility and Screen Recording.",
		exposure: "codemode" as const,
	};
}
