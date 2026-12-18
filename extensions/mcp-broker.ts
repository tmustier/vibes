// MCP broker (off by default; /onboard turns it on for new setups): local MCP servers run once in a background
// broker instead of once per Pi process. Each starts on its first call, so a session or subagent that never uses a
// server pays nothing for it. `vibes mcp-broker on` turns it on and moves local servers from mcp.json to the
// broker; the nightly update moves ones added later. See docs/mcp-broker.md.
import { randomUUID } from "node:crypto";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { feature } from "../lib/feature.ts";
// @ts-expect-error plain ESM helper shared with the broker process
import { brokeredServers, startRelay } from "../lib/mcp-broker/client.mjs";

// One id per Pi process: its subagent children are processes of their own with their own ids.
const clientId = randomUUID();

export default feature(import.meta.url, async (pi) => {
	// The startup check runs Pi in a hidden tmux session, often from the nightly launchd job, without the user's
	// terminal environment or macOS grants. A broker it started would keep that environment for every later session.
	if (process.env.VIBES_CHECK_READY) return;
	const agentDir = getAgentDir();
	const servers = brokeredServers(agentDir) as Record<string, { description?: string; exposure?: string; toolExposure?: Record<string, string>; timeout?: number; enabled?: boolean }>;
	const names = Object.keys(servers).filter((name) => servers[name].enabled !== false);
	if (!names.length) return;
	// Pi talks to a relay in this process, which finds the broker and starts it again if it has gone.
	let relay: { url: string; token: string };
	try {
		relay = await startRelay(agentDir);
	} catch (error) {
		pi.on("session_start", (_event, ctx) => {
			if (ctx.hasUI) ctx.ui.notify(`MCP broker unavailable, so ${names.join(", ")} cannot be reached: ${(error as Error).message}`, "warning");
		});
		return;
	}
	for (const name of names) {
		const { description, exposure, toolExposure, timeout } = servers[name];
		pi.registerMcpServer(name, {
			url: `${relay.url}/mcp/${name}`,
			headers: {
				Authorization: `Bearer ${relay.token}`,
				"X-Vibes-Pid": String(process.pid),
				"X-Vibes-Client": clientId,
				"X-Vibes-Cwd": process.cwd(),
			},
			...(description ? { description } : {}),
			...(exposure ? { exposure } : {}),
			...(toolExposure ? { toolExposure } : {}),
			...(timeout ? { timeout } : {}),
		} as Parameters<typeof pi.registerMcpServer>[1]);
	}
});
