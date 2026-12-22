// ui-harness: browser (logged-in Chrome over CDP) + desktop MCP, on by default and Vibes' only
// browser and desktop control. Turn off with "ui-harness": false in ~/.pi/agent/vibes.json.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { feature } from "../lib/feature.ts";
import { helperAppPath, helperExecutablePath, MCP_SERVER_NAME, skillDir, uiHarnessBuilt, uiHarnessMcpConfig } from "../lib/ui-harness.ts";
// @ts-expect-error plain ESM helper
import { inheritedPermissions } from "../lib/ui-harness-permissions.mjs";

const buildScript = fileURLToPath(new URL("../scripts/ui-harness-helper.mjs", import.meta.url));
let building: Promise<number | null> | undefined;

export default feature(import.meta.url, async (pi) => {
	if (!uiHarnessBuilt()) {
		pi.on("session_start", (_event, ctx) => {
			// Build for the person at an interactive Pi. vibes update builds before its own check, so a
			// hidden `vibes check` (and every test that starts Pi on a scratch setup) never starts Go.
			if (!ctx.hasUI || ctx.mode !== "tui" || process.env.VIBES_CHECK_READY) return;
			ctx.ui.notify("Setting up UI Harness, which lets Pi use Chrome and Mac apps. This takes a few seconds, or a couple of minutes if it has to be compiled.", "info");
			building ??= new Promise((resolve) => {
				const child = spawn(process.execPath, [buildScript, "install"], { stdio: "ignore" });
				child.on("error", () => resolve(null));
				child.on("exit", resolve);
			});
			void building.then((code) => {
				ctx.ui.notify(
					code === 0
						? "UI Harness is ready. Run /reload to load it, then /ui-harness-setup if permissions aren't granted yet."
						: `UI Harness setup failed. Run \`node ${join("scripts", "ui-harness-helper.mjs")} install\` in the Vibes folder to see why.`,
					code === 0 ? "info" : "warning",
				);
			});
		});
		return;
	}

	const inherit = process.platform === "darwin" && (await inheritedPermissions(helperExecutablePath()));
	pi.registerMcpServer(MCP_SERVER_NAME, uiHarnessMcpConfig(process.platform, inherit));
	pi.on("resources_discover", () => ({ skillPaths: [skillDir()] }));
	pi.registerCommand("ui-harness-setup", {
		description: "Open System Settings and Finder to grant UI Harness macOS permissions",
		handler: async (_args, ctx) => {
			if (process.platform === "darwin") {
				const app = helperAppPath();
				spawn("/usr/bin/open", ["-R", app], { stdio: "ignore", detached: true }).unref();
				spawn("/usr/bin/open", ["x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"], { stdio: "ignore", detached: true }).unref();
				ctx.ui.notify(
					`Revealed ${app} and opened System Settings → Accessibility.\n1. Turn on Accessibility for the terminal app you run Pi in; UI Harness then uses its access, and Pi can turn on Screen & System Audio Recording for it. For Pi without a terminal (scheduled or remote runs), add UI Harness Mac Tools.app to both lists too.\n2. In Chrome, tick "Allow remote debugging" at chrome://inspect/#remote-debugging.\nThen /reload.`,
					"info",
				);
				return;
			}
			ctx.ui.notify("In Chrome, tick \"Allow remote debugging\" at chrome://inspect/#remote-debugging.", "info");
		},
	});
});
