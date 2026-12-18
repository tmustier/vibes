import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharedGuidance, {
	injectSharedGuidance,
	LEGACY_SHARED_GUIDANCE_BLOCK,
	SHARED_GUIDANCE_PATH,
	stripLegacySharedGuidance,
} from "../extensions/shared-guidance.ts";
import { skippedInSubagentChild } from "../lib/features.ts";

const scratch = mkdtempSync(join(tmpdir(), "vibes-shared-guidance-"));
const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
try {
	const sharedContent = readFileSync(SHARED_GUIDANCE_PATH, "utf8").trim();
	assert.match(sharedContent, /^# Shared guidance$/m);
	assert.match(sharedContent, /When to ask for permission/);
	assert.match(sharedContent, /Completing work and estimating effort/);

	// 1. Inserts AGENTS.shared.md immediately before ~/.pi/agent/AGENTS.md and before repo AGENTS.md.
	const agentDir = join(scratch, "agent");
	const personalPath = join(agentDir, "AGENTS.md");
	const repoPath = join(scratch, "repo", "AGENTS.md");
	const files = [
		{ path: personalPath, content: "# Personal\n\n## Overrides\n\nAlways write in French.\n" },
		{ path: repoPath, content: "# Repo\n" },
	];
	injectSharedGuidance(files, SHARED_GUIDANCE_PATH, sharedContent, agentDir);
	assert.deepEqual(
		files.map((f) => f.path),
		[SHARED_GUIDANCE_PATH, personalPath, repoPath],
		"shared guidance precedes personal AGENTS.md which precedes repo AGENTS.md",
	);
	assert.match(files[1].content, /Always write in French/);

	// 2. Idempotent across turns (never inserts twice).
	injectSharedGuidance(files, SHARED_GUIDANCE_PATH, sharedContent, agentDir);
	assert.equal(files.length, 3);

	// 3. Strips unmodified legacy 5cdff91 `## Shared guidance` in memory so users don't pay twice.
	const withLegacy = `# Agent instructions\n\n## Personal context and preferences\n\nThe user is Test.\n\n${LEGACY_SHARED_GUIDANCE_BLOCK}\n`;
	const legacyFiles = [{ path: personalPath, content: withLegacy }];
	injectSharedGuidance(legacyFiles, SHARED_GUIDANCE_PATH, sharedContent, agentDir);
	assert.equal(legacyFiles.length, 2);
	assert.equal(legacyFiles[0].path, SHARED_GUIDANCE_PATH);
	assert.doesNotMatch(legacyFiles[1].content, /## Shared guidance/);
	assert.match(legacyFiles[1].content, /The user is Test\./);

	// 4. Edited legacy shared guidance stays untouched in memory so intentional edits are never dropped silently.
	const editedLegacy = withLegacy.replace("You can delegate without asking.", "Always ask before delegating.");
	assert.equal(stripLegacySharedGuidance(editedLegacy), editedLegacy);

	// 5. Works when ~/.pi/agent/AGENTS.md is absent (prepends at index 0).
	const repoOnly = [{ path: repoPath, content: "# Repo\n" }];
	injectSharedGuidance(repoOnly, SHARED_GUIDANCE_PATH, sharedContent, agentDir);
	assert.deepEqual(repoOnly.map((f) => f.path), [SHARED_GUIDANCE_PATH, repoPath]);

	// 6. Extension hooks before_agent_start without setting forceSystemPrompt (cache-safe) and obeys feature opt-out.
	const runHook = (features) => {
		const dir = mkdtempSync(join(scratch, "ext-"));
		process.env.PI_CODING_AGENT_DIR = dir;
		if (features) writeFileSync(join(dir, "vibes.json"), JSON.stringify({ features }));
		let handler;
		sharedGuidance({ on: (event, fn) => { if (event === "before_agent_start") handler = fn; } });
		return { dir, handler };
	};

	const enabled = runHook(undefined);
	assert.equal(typeof enabled.handler, "function");
	const event = {
		type: "before_agent_start",
		systemPrompt: "Base",
		systemPromptOptions: { contextFiles: [{ path: join(enabled.dir, "AGENTS.md"), content: "# Mine\n" }] },
	};
	assert.equal(enabled.handler(event), undefined, "does not return forceSystemPrompt");
	assert.equal(event.systemPromptOptions.forceSystemPrompt, undefined);
	assert.equal(event.systemPromptOptions.contextFiles[0].path, SHARED_GUIDANCE_PATH);
	assert.equal(event.systemPromptOptions.contextFiles[1].path, join(enabled.dir, "AGENTS.md"));

	const disabled = runHook({ "shared-guidance": false });
	assert.equal(disabled.handler, undefined, "respects vibes.json opt-out");

	// 7. Stays active in background subagent children.
	assert.equal(skippedInSubagentChild("shared-guidance", { PI_SUBAGENT_RUNNER_PID: "99" }, 99), false);

	console.log("ok");
} finally {
	if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
	rmSync(scratch, { recursive: true, force: true });
}
