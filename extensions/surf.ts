import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { fileURLToPath } from "node:url";
import { bundled } from "../lib/bundled.ts";
import { feature } from "../lib/feature.ts";

const loadSurf = bundled(import.meta.url, {
	package: "surf-cli",
	skills: ["skills"],
});

// After an update, Chrome keeps running Surf's old extension code until the extension is reloaded.
// The old code still works until Chrome restarts; then every command fails with
// extension_identity_missing. Restarting Chrome, which Surf's own error suggests, does not help.
const STALE_EXTENSION = /extension_identity_missing|Unknown tool: session\./;
// Only Surf's own results: a file read or grep that shows these error strings is not a stale extension.
const SURF_COMMAND = /(^|[\s;&|(`]|\$\()surf\s/;
const ranSurf = (toolName: string, input: Record<string, unknown>) =>
	toolName.startsWith("surf_") || (toolName === "bash" && typeof input.command === "string" && SURF_COMMAND.test(input.command));
const RELOAD = "Vibes: Chrome is running a different version of Surf's extension than the installed Surf. Reload it yourself, then retry: with Computer Use, open chrome://extensions in a new tab of the user's Chrome, click Reload on the Surf card, and close that tab. Restarting Chrome does not fix this. Ask the user to click Reload only if you cannot reach Chrome.";
// Upstream surf-cli 2.26.0 behaviours with a known workaround; recheck docs/surf-traps.md when the pin moves.
const TRAPS_DOC = fileURLToPath(new URL("../docs/surf-traps.md", import.meta.url));
const TRAPS = `Vibes: before trusting Surf results, read ${TRAPS_DOC} (silent OK clicks, truncated js output, and other surf-cli 2.26.0 traps with workarounds).`;
const ERROR_HINTS: Array<[RegExp, string]> = [
	[/t is not iterable|t\.includes is not a function|No key provided/, "Vibes: the Surf CLI turns digits into numbers. Pass them as strings: surf do 'type \"42\"' or surf do 'key \"5\"'."],
	[/Unknown tool: reload\b/, "Vibes: Surf has no reload command; use surf tab.reload [--hard]."],
];

export default feature(import.meta.url, async (pi: ExtensionAPI) => {
	await loadSurf(pi);
	let trapsShown = false;
	pi.on("session_start", () => {
		trapsShown = false;
	});
	pi.on("tool_result", (event) => {
		if (!ranSurf(event.toolName, event.input)) return;
		const text = event.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
		const notes: string[] = [];
		// Surf 2.26+ can report version skew even when the command succeeds.
		// A host-only mismatch or an unknown extension version does not prove Chrome needs a reload.
		const versions = text.match(/surf: version mismatch \(cli (\d+\.\d+\.\d+), host [^,]+, extension (\d+\.\d+\.\d+)\)/);
		if (STALE_EXTENSION.test(text) || (versions && versions[1] !== versions[2])) notes.push(RELOAD);
		for (const [pattern, hint] of ERROR_HINTS) if (pattern.test(text)) notes.push(hint);
		if (!trapsShown) {
			trapsShown = true;
			notes.push(TRAPS);
		}
		if (!notes.length) return;
		return { content: [...event.content, ...notes.map((note) => ({ type: "text" as const, text: note }))], structuredContent: event.structuredContent };
	});
});
