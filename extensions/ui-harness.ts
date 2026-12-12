// ui-harness: opt-in browser + desktop MCP replacing browser, surf, computer-use,
// pi-computer-use and pi-computer-use-mcp. Off by default; turn on with "ui-harness": true
// in ~/.pi/agent/vibes.json.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { feature } from "../lib/feature.ts";
import { helperAppPath, MCP_SERVER_NAME, skillDir, uiHarnessBuilt, uiHarnessMcpConfig } from "../lib/ui-harness.ts";

const buildScript = fileURLToPath(new URL("../scripts/ui-harness-helper.mjs", import.meta.url));
let building: Promise<number | null> | undefined;

export default feature(import.meta.url, async (pi) => {
	if (!uiHarnessBuilt()) {
		pi.on("session_start", (_event, ctx) => {
			if (!ctx.hasUI) return;
			ctx.ui.notify("Setting up UI Harness: building the MCP binary and macOS helper from source. This takes about a minute.", "info");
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

	pi.registerMcpServer(MCP_SERVER_NAME, uiHarnessMcpConfig());
	pi.on("resources_discover", () => ({ skillPaths: [skillDir()] }));
	pi.registerCommand("ui-harness-setup", {
		description: "Open System Settings and Finder to grant UI Harness macOS permissions",
		handler: async (_args, ctx) => {
			if (process.platform === "darwin") {
				const app = helperAppPath();
				spawn("/usr/bin/open", ["-R", app], { stdio: "ignore", detached: true }).unref();
				spawn("/usr/bin/open", ["x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"], { stdio: "ignore", detached: true }).unref();
				ctx.ui.notify(
					`Revealed ${app} and opened System Settings → Accessibility.\n1. Drag or add UI Harness Mac Tools.app to Accessibility and Screen & System Audio Recording.\n2. In Chrome, tick "Allow remote debugging" at chrome://inspect/#remote-debugging.`,
					"info",
				);
				return;
			}
			ctx.ui.notify("In Chrome, tick \"Allow remote debugging\" at chrome://inspect/#remote-debugging.", "info");
		},
	});
});
