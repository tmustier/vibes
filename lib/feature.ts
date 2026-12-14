import assert from "node:assert/strict";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAgentDir, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { isFeature, isFeatureEnabled, readFeatureConfig, skippedInSubagentChild } from "./features.ts";

/** Check before invoking a factory, so disabled features register no resources or handlers. */
export function feature(source: string, factory: ExtensionFactory): ExtensionFactory {
	const name = basename(fileURLToPath(source), ".ts");
	assert(isFeature(name), `Unknown Vibes wrapper '${name}'`);
	return (pi) => {
		if (skippedInSubagentChild(name)) return;
		const choices = readFeatureConfig(join(getAgentDir(), "vibes.json"));
		// Explicit infrastructure requests must still work despite a personal opt-out.
		const requested = (name === "vibes-check" && process.env.VIBES_CHECK_READY)
			|| (name === "inventory" && process.env.VIBES_INVENTORY);
		if (isFeatureEnabled(name, choices) || requested) return factory(pi);
	};
}
