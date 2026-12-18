import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import { feature } from "../lib/feature.ts";

/**
 * Loads the shared guidance (`AGENTS.shared.md`) at runtime, right before the user's
 * personal `~/.pi/agent/AGENTS.md`, so team updates roll out automatically while personal
 * preferences and explicit overrides in `~/.pi/agent/AGENTS.md` remain separate and take
 * precedence. Disable in `~/.pi/agent/vibes.json` with `{"features":{"shared-guidance":false}}`.
 */

const VIBES_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const SHARED_GUIDANCE_PATH = join(VIBES_DIR, "AGENTS.shared.md");

/**
 * The unmodified `## Shared guidance` block from the 14 Dec 2026 single-file template (5cdff91).
 * Stripped in memory when still present verbatim in `~/.pi/agent/AGENTS.md`, so Macs that have
 * not run `reword-agents.mjs` yet do not pay twice for the same instructions.
 */
export const LEGACY_SHARED_GUIDANCE_BLOCK = [
	"## Shared guidance",
	"",
	"### When to ask for permission",
	"",
	"#### Continuing or delegating a task",
	"",
	"- “Continue” refers to the task the user agreed to. If you propose a fix during an investigation, “continue” still means investigate.",
	"- You can delegate without asking.",
	"",
	"#### Customers and production",
	"",
	"Sharing work with customers or changing customer-facing production needs specific authorisation.",
	"",
	"#### Repository contributions",
	"",
	"- In your organisation's repositories, commit and push requested changes according to the repository’s conventions.",
	"- Outside your organisation, contributions to repositories you don't own, including issues and comments, need an explicit request.",
	"",
	"#### Messages and invitations",
	"",
	"- For email, even internally, show the recipients, subject, full body and attachments. Wait for explicit approval to send that version. Ask again after any material change.",
	"- Calendar invitations need no extra approval. On iMessage, send only the exact message requested or approved. Ask before other external outreach.",
	"",
	"### Completing work and estimating effort",
	"",
	"You usually have all the tools and access needed to complete a task end to end, unless you have proof to the contrary. Completing work end to end is much more valuable to the user than requiring them to perform manual actions you could have done yourself.",
	"",
	"Agents sometimes mistake a limitation of their current approach for a limitation of what’s possible. A task that apparently requires the user’s intervention may be achievable through browser or computer use. A question that apparently requires asking a colleague may be answerable from existing records. A problem that apparently requires an upstream code change may be solvable through configuration or a plugin.",
	"",
	"Estimates based on how long a human would take can dramatically overstate how long an agent needs. Distinguish implementation time from external dependencies.",
	"",
	"### Reading sources and writing for others",
	"",
	"Agents are most powerful when the ground truth is in the context window. You can often read the underlying material yourself, even in large volumes. Doing so can reveal patterns you wouldn’t have thought to measure and details that summaries and aggregate statistics miss.",
	"",
	"Consider who will consume your output, what they’ll already know and what they’ll be trying to achieve. They may lack context you acquired during the task, but equally may have no use for implementation details, the history of your work or commentary on how you fulfilled the brief.",
	"",
	"### Limits and defaults",
	"",
	"Agents often reach for arbitrary limits, timeouts, thresholds and fallback values when implementing a feature. Sometimes these silently prevent legitimate behaviour. Other times, reaching for a magic number is a sign that a different implementation would better achieve the goal.",
	"",
	"If you choose a threshold, cap, gate or default the user didn’t specify, mark it where you set it: `# agent-default (not a user rule): <YYYY-MM-DD>` in code, “(agent default, not requested)” in prose.",
	"",
	"### Briefing agents and choosing models",
	"",
	"Agents you delegate to are typically trusted and capable. They benefit from knowing the goal and context. However, hard restrictions (“never …”, “do not …”) can prevent them from exercising judgement in nuanced cases or stop them completing the work.",
	"",
	"Pi’s catalogue may list several versions of a model. For explicit choices, use the `provider/model` IDs in `enabledModels` in `~/.pi/agent/settings.json`.",
	"",
	"### Working locally",
	"",
	"When local, you share a machine with the user and other agents.",
	"",
	"- You have tools to keep apps and browsers in the background to not interfere with the user.",
	"- Another agent may be using a shared checkout even when it’s clean. Prefer a fresh worktree or clone. After verifying the push, remove your copy and leave the original checkout unchanged unless the repository’s instructions say otherwise.",
	"- Local processes and worktrees consume resources unless cleaned up regularly.",
].join("\n");

function canonical(file: string): string {
	try {
		return realpathSync(file);
	} catch {
		return file;
	}
}

export function stripLegacySharedGuidance(content: string): string {
	if (!content.includes(LEGACY_SHARED_GUIDANCE_BLOCK)) return content;
	return content
		.replace(`\n\n${LEGACY_SHARED_GUIDANCE_BLOCK}\n`, "\n")
		.replace(`\n\n${LEGACY_SHARED_GUIDANCE_BLOCK}`, "")
		.replace(`${LEGACY_SHARED_GUIDANCE_BLOCK}\n`, "")
		.replace(LEGACY_SHARED_GUIDANCE_BLOCK, "")
		.trimEnd() + "\n";
}

export function injectSharedGuidance(
	contextFiles: Array<{ path: string; content: string }>,
	sharedPath: string,
	sharedContent: string,
	agentDir: string,
): void {
	const text = sharedContent.trim();
	if (!text) return;
	const sharedReal = canonical(sharedPath);
	if (contextFiles.some((file) => canonical(file.path) === sharedReal)) return;

	const personalCandidates = new Set([
		canonical(join(agentDir, "AGENTS.md")),
		canonical(join(agentDir, "CLAUDE.md")),
	]);
	const personalIndex = contextFiles.findIndex((file) => personalCandidates.has(canonical(file.path)));
	if (personalIndex >= 0) {
		const personal = contextFiles[personalIndex];
		const cleaned = stripLegacySharedGuidance(personal.content);
		if (cleaned !== personal.content) {
			contextFiles[personalIndex] = { ...personal, content: cleaned };
		}
	}

	const insertAt = personalIndex >= 0 ? personalIndex : 0;
	contextFiles.splice(insertAt, 0, { path: sharedPath, content: text });
}

export default feature(import.meta.url, (pi: ExtensionAPI) => {
	pi.on("before_agent_start", (event) => {
		if (!existsSync(SHARED_GUIDANCE_PATH)) return;
		const content = readFileSync(SHARED_GUIDANCE_PATH, "utf8");
		injectSharedGuidance(event.systemPromptOptions.contextFiles, SHARED_GUIDANCE_PATH, content, getAgentDir());
	});
});
