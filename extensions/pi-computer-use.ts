// pi-computer-use: background desktop control, as an alternative to Codex Computer Use.
// Off by default; turn on with "pi-computer-use": true in ~/.pi/agent/vibes.json.
//
// Loads only once Vibes has built the helper app from source (lib/pi-computer-use.ts). Until then,
// a session with a terminal starts that build and says to /reload when it is done. The extension's
// three managed-browser tools are switched off: that browser has none of the user's sign-ins, and
// Surf and Pi's browser tool cover browsing.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundled } from "../lib/bundled.ts";
import { feature } from "../lib/feature.ts";
import { helperBuilt, PACKAGE } from "../lib/pi-computer-use.ts";

const BROWSER_TOOLS = new Set(["launch_browser", "navigate_browser", "evaluate_browser"]);
const buildScript = fileURLToPath(new URL("../scripts/pi-computer-use-helper.mjs", import.meta.url));
const load = bundled(import.meta.url, { package: PACKAGE });
let building: Promise<number | null> | undefined;

export default feature(import.meta.url, async (pi) => {
	if (process.platform !== "darwin") return;
	if (!(await helperBuilt())) {
		pi.on("session_start", (_event, ctx) => {
			if (!ctx.hasUI) return;
			ctx.ui.notify("Setting up desktop control (pi-computer-use): building its helper app from source. This takes about a minute.", "info");
			building ??= new Promise((resolve) => {
				const child = spawn(process.execPath, [buildScript, "install"], { stdio: "ignore" });
				child.on("error", () => resolve(null));
				child.on("exit", resolve);
			});
			void building.then((code) => {
				ctx.ui.notify(
					code === 0
						? "Desktop control is ready. Run /reload to load it."
						: `Desktop control setup failed. Run \`node ${join("scripts", "pi-computer-use-helper.mjs")} install\` in the Vibes folder to see why.`,
					code === 0 ? "info" : "warning",
				);
			});
		});
		return;
	}
	await load(pi);
	pi.on("session_start", () => {
		pi.setActiveTools(pi.getActiveTools().filter((name) => !BROWSER_TOOLS.has(name)));
	});
});
