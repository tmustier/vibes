import { createMcpExtension } from "@earendil-works/pi-coding-agent";
import { bundled } from "../lib/bundled.ts";
import { feature } from "../lib/feature.ts";

const loadSubagents = bundled(import.meta.url, { package: "pi-subagents" });

/**
 * A background child whose agent inherits the parent's tools: pi-subagents' runner sets
 * `PI_SUBAGENT_CHILD` and leaves `MCP_DIRECT_TOOLS` unset only for that case. It loads Vibes as
 * ambient extensions and gives the child codemode, but adds Pi's built-in MCP only for explicit
 * `mcp:<server>` selections, so without this the child has none of the user's MCP servers.
 */
const inheritsParentTools = () => process.env.PI_SUBAGENT_CHILD === "1" && process.env.MCP_DIRECT_TOOLS === undefined;

export default feature(import.meta.url, async (pi) => {
	if (inheritsParentTools()) await createMcpExtension()(pi);
	await loadSubagents(pi);
	// A fresh Oracle gets the parent's history as a file to read, not as an inherited session.
	pi.on("before_agent_start", (event, ctx) => {
		const parent = ctx.sessionManager.getHeader()?.parentSession;
		if (!parent || !/^<active_agent name="(?:oracle|advisor)"\/>/m.test(event.systemPrompt)) return;
		event.systemPromptOptions.sections.oracle_parent = `Parent session JSONL: ${JSON.stringify(parent)}\nRead this file when you need context from the parent conversation.`;
	});
});
