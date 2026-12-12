// Shared by the pi-computer-use wrapper and scripts/pi-computer-use-helper.mjs.
//
// Vibes never installs upstream's prebuilt helper app. It builds the helper from the commit
// package.json pins and signs it with a certificate kept on this Mac, so Accessibility and
// Screen Recording survive rebuilds. The wrapper loads the extension only once that build is in
// place: with no helper, upstream's extension would install its prebuilt one.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const PACKAGE = "@injaneity/pi-computer-use";
export const REPOSITORY = "https://github.com/injaneity/pi-computer-use.git";
const vibes = join(dirname(fileURLToPath(import.meta.url)), "..");
export const packageRoot = join(vibes, "node_modules", PACKAGE);

const agentDir = () => process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
/** What Vibes last built: `{ commit, app }`. */
export const statePath = () => join(agentDir(), "vibes-computer-use.json");
/** The upstream checkout the helper is built from. */
export const sourceDir = () => join(agentDir(), "vibes-computer-use", "source");

export function pinnedCommit(): string {
	const spec: string | undefined = JSON.parse(readFileSync(join(vibes, "package.json"), "utf8")).dependencies[PACKAGE];
	const commit = spec?.split("#")[1] ?? "";
	if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`${PACKAGE} must be pinned to a full commit in package.json, not '${spec}'`);
	return commit;
}

/** The helper app path the extension uses, resolved by upstream's own code. */
export async function helperAppPath(): Promise<string> {
	const module = await import(pathToFileURL(join(packageRoot, "src", "platform", "macos", "helper-path.mjs")).href);
	return module.resolveMacosHelperAppPath();
}

/** Whether the helper at the extension's path is Vibes' build of the pinned commit. */
export async function helperBuilt(): Promise<boolean> {
	const app = await helperAppPath();
	if (!existsSync(join(app, "Contents", "MacOS", "bridge"))) return false;
	try {
		const state = JSON.parse(readFileSync(statePath(), "utf8"));
		return state.commit === pinnedCommit() && state.app === app;
	} catch {
		return false;
	}
}
