// The pi-subagents runner process (PI_SUBAGENT_RUNNER_PID is its own pid) skips the wrappers in INTERACTIVE_ONLY_FEATURES,
// which only draw the terminal or answer the person at it, and keeps every other wrapper, so it
// keeps every tool the parent has. Run with `npx jiti tests/test_subagent_child_features.mjs`.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import { featureDefaults, INTERACTIVE_ONLY_FEATURES, skippedInSubagentChild } from "../lib/features.ts";

const extensions = fileURLToPath(new URL("../extensions", import.meta.url));
const agentDir = mkdtempSync(join(tmpdir(), "vibes-child-features-"));
const project = mkdtempSync(join(tmpdir(), "vibes-child-features-project-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
// Every wrapper on, so the child's choice is the only difference between the two loads.
writeFileSync(join(agentDir, "vibes.json"), JSON.stringify({ features: Object.fromEntries(
	Object.keys(featureDefaults).map((name) => [name, !["ui-harness", "pi-computer-use", "pi-computer-use-mcp"].includes(name)]),
) }));
const wrappers = readdirSync(extensions).filter((file) => file.endsWith(".ts")).map((file) => join(extensions, file));
const factories = [];
for (const file of wrappers) factories.push({ name: basename(file, ".ts"), factory: (await import(pathToFileURL(file).href)).default });

for (const name of INTERACTIVE_ONLY_FEATURES) assert.ok(wrappers.some((file) => basename(file, ".ts") === name), `${name} has a wrapper`);
const runner = { PI_SUBAGENT_CHILD: "1", PI_SUBAGENT_RUNNER_PID: "42" };
assert.equal(skippedInSubagentChild("traceline", runner, 42), true);
assert.equal(skippedInSubagentChild("traceline", runner, 43), false, "a Pi started from a child's shell loads it");
assert.equal(skippedInSubagentChild("traceline", {}, 42), false, "interactive Pi loads it");
assert.equal(skippedInSubagentChild("web-access", runner, 42), false, "tools stay in children");

/** What each wrapper registers, by wrapper name, when loaded with `env`. */
async function load(env) {
	const saved = process.env.PI_SUBAGENT_RUNNER_PID;
	if (env.PI_SUBAGENT_RUNNER_PID) process.env.PI_SUBAGENT_RUNNER_PID = env.PI_SUBAGENT_RUNNER_PID;
	else delete process.env.PI_SUBAGENT_RUNNER_PID;
	try {
		const loader = new DefaultResourceLoader({
			cwd: project, agentDir, settingsManager: SettingsManager.inMemory(), noExtensions: true, noContextFiles: true,
			extensionFactories: factories,
		});
		await loader.reload();
		const { extensions: loaded, errors } = loader.getExtensions();
		assert.deepEqual(errors, []);
		return new Map(loaded.map((extension) => [extension.path.replace(/^<inline:|>$/g, "").replace(/:\d+$/, ""), {
			tools: [...extension.tools.keys()],
			registers: extension.handlers.size + extension.tools.size + extension.commands.size + extension.shortcuts.size + extension.flags.size,
		}]));
	} finally {
		if (saved === undefined) delete process.env.PI_SUBAGENT_RUNNER_PID;
		else process.env.PI_SUBAGENT_RUNNER_PID = saved;
	}
}

try {
	const interactive = await load({});
	const child = await load({ PI_SUBAGENT_RUNNER_PID: String(process.pid) });
	const find = (map, name) => [...map].find(([path]) => path.includes(name))?.[1];
	for (const name of INTERACTIVE_ONLY_FEATURES) {
		assert.equal(find(child, name)?.registers ?? 0, 0, `${name} registers nothing in a subagent child`);
		assert.deepEqual(find(interactive, name)?.tools ?? [], [], `${name} has no tools to lose`);
	}
	// pi-subagents registers its own tools only in the parent; the child runner supplies bg_wait and
	// contact_supervisor itself. That is pi-subagents' choice, not this one.
	const tools = (map) => [...map].filter(([path]) => !path.includes("subagents")).flatMap(([, entry]) => entry.tools).sort();
	assert.ok(tools(interactive).includes("web_search"), "the comparison covers tool wrappers");
	assert.deepEqual(tools(child), tools(interactive), "a subagent child keeps every Vibes tool");
	console.log(`subagent child features: ok (skips ${INTERACTIVE_ONLY_FEATURES.length}, keeps ${tools(child).length} tools)`);
} finally {
	rmSync(agentDir, { recursive: true, force: true });
	rmSync(project, { recursive: true, force: true });
}
