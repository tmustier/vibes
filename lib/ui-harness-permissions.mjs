// Whether the macOS helper, started as a child of this process, can use the terminal's grants. macOS attributes a
// child's access to the app that started the process tree, usually the terminal running Pi. Accessibility is enough:
// it lets Pi click and type, including turning on Screen Recording for the terminal itself in System Settings.
import { McpClient, StdioTransport } from "@earendil-works/pi-mcp";

// A local helper answers in tens of milliseconds; past this, use the app's own grants instead.
// agent-default (not a user rule): 2026-12-14
const PROBE_TIMEOUT_MS = 3_000;

export async function inheritedPermissions(executable) {
	const client = new McpClient({ name: "vibes-ui-harness-probe", version: "1", connectTimeoutMs: PROBE_TIMEOUT_MS, requestTimeoutMs: PROBE_TIMEOUT_MS });
	try {
		await client.connect(new StdioTransport({ command: executable, args: [] }));
		const result = await client.callTool("permissions", {});
		const granted = result.structuredContent ?? {};
		return granted.accessibility === true;
	} catch {
		return false;
	} finally {
		await client.close().catch(() => {});
	}
}
