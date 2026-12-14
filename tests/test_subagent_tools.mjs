// Every bundled pi-subagents agent that runs in Pi gets the parent's tools (`tools: "inherit"`).
// Its upstream definitions carry strict tool lists, which leave background children without web,
// extension and MCP tools. A pi-subagents update that adds such an agent fails here, so the
// nightly update cannot ship it without a decision.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const agents = fileURLToPath(new URL("../node_modules/pi-subagents/agents", import.meta.url));
const template = JSON.parse(readFileSync(new URL("../settings.template.json", import.meta.url), "utf8"));
// agent-default (not a user rule): 2026-12-14. The read-only reviewer has not been decided yet.
const STRICT_FOR_NOW = new Set(["reviewer"]);

const strict = readdirSync(agents).filter((file) => file.endsWith(".md")).flatMap((file) => {
	const frontmatter = readFileSync(join(agents, file), "utf8").split(/^---$/m)[1] ?? "";
	const name = frontmatter.match(/^name:\s*(\S+)/m)?.[1];
	// External CLI runners (Claude Code, Codex, Cursor) bring their own tools.
	return name && /^tools:/m.test(frontmatter) && !/^runner:/m.test(frontmatter) ? [name] : [];
});
assert.ok(strict.includes("worker"), `found no strict pi-subagents agents in ${agents}`);
const missing = strict.filter((name) => !STRICT_FOR_NOW.has(name) && template.subagents?.agentOverrides?.[name]?.tools !== "inherit");
assert.deepEqual(missing, [], `pi-subagents agents with strict tool lists that settings.template.json does not give tools: "inherit"`);
console.log(`subagent tools inherit: ok (${strict.length} strict upstream agents)`);
