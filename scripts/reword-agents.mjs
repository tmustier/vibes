#!/usr/bin/env node
// Applies shared AGENTS.md wording that has changed to each user's personal copy.
// /onboard copies AGENTS.template.md to ~/.pi/agent/AGENTS.md, and a template change normally waits
// for the user to accept the review that update-status asks for. A line listed here is replaced
// without asking, but only where the user's copy still has the old wording exactly; an edited line
// is theirs and stays. The original file is backed up first.
//   node scripts/reword-agents.mjs <agent dir>
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// [old wording, new wording]. Keep each pair once it has shipped: a Mac that missed the night
// it went out still needs it.
export const REWORDED = [
	[
		// 2026-11-23: some repositories push work straight to main.
		"Prefer a focused branch and PR over pushing to shared branches. Follow stricter repository instructions when present.",
		"Follow the repository's own rules for branches and pull requests. Some push work straight to `main`. Where a repository has no rule, prefer a focused branch and PR over pushing to shared branches.",
	],
	[
		// 2026-11-24: agents read "final customer-facing files" as the only Drive use and left working files in My Drive.
		"**Google Drive**: final or sent customer-facing files.",
		"**Google Drive**: Work files others need, internal or customer-facing. Create or upload them into the matching shared-drive folder (GTM for commercial work) with `--parent`; without it `gog` puts them in your My Drive, where nobody else can open them.",
	],
	[
		// 2026-11-24: commercial work left Linear; next steps live in deal.md.
		"**Linear**: tasks, commercial follow-ups, and repo, platform and agent workstreams.",
		"**Linear**: repo, platform and agent workstreams.\n- **Commercial next steps**: each deal's next step (action, owner and due date) lives in its `deal.md` in the workspace repository.",
	],
	[
		// 2026-11-24: commercial work left Linear; next steps live in deal.md.
		"create a Linear follow-up assigned to the sender straight away: what was sent, to whom, the expected reply, the Monaco account or opportunity, and why you chose the due date. Do not create a parallel Monaco task. Close the original \"send\" issue once the send succeeds.",
		"record it straight away as the deal's next step in its `deal.md` (or `account.md` when there is no deal), owned by the sender: what was sent, to whom, the expected reply, the due date and why you chose it. Do not create a parallel Monaco task.",
	],
	[
		// 2026-11-26: say where things live, without noting what moved out of Linear.
		"**Linear**: repo, platform and agent workstreams. Commercial tasks and follow-ups do not go in Linear: each deal's next step (action, owner and due date) lives in its `deal.md` in the workspace repository.",
		"**Linear**: repo, platform and agent workstreams.\n- **Commercial next steps**: each deal's next step (action, owner and due date) lives in its `deal.md` in the workspace repository.",
	],
	[
		// 2026-11-26: say where things live, without noting what moved out of Linear.
		"the account's implementation folder, not Linear.",
		"the account's implementation folder.",
	],
	[
		// 2026-11-26: plain wording, without commentary on how it changed.
		"The new `/login openai` → **Sign in with ChatGPT** subscription-sharing flow is an optional route for eligible Plus/Pro users, not a required migration.",
		"`/login openai` (**Sign in with ChatGPT**) is optional for eligible Plus/Pro users.",
	],
	[
		// 2026-11-26: plain wording, without commentary on how it changed.
		"**Google Drive**: Work files others need, including internal working sheets and docs as well as final or sent customer-facing files. Create",
		"**Google Drive**: Work files others need, internal or customer-facing. Create",
	],
	[
		// 2026-11-30: agents asked "May I deploy this change there?" about the user's own internal dashboard.
		"Each delivery stage needs its own authority: implementing or committing does not authorise pushing, opening or merging a PR, installing, publishing or deploying.",
		"A step that reaches customers, customer-facing production or a repository outside your organisation needs its own authority. Deploying or installing what the user asked you to build for their own work, such as an internal dashboard, tool or automation, is part of finishing it: do it, check it works and say what you did.",
	],
	[
		// 2026-11-30: "other people" could be read as colleagues; name customers, production and outside repositories.
		"A step that reaches other people needs its own authority: publishing, releasing to customers, merging a PR others review, or changing shared production.",
		"A step that reaches customers, customer-facing production or a repository outside your organisation needs its own authority.",
	],
	[
		// 2026-12-01: Claude defaults go through the Claude subscription (claude-code), not Pi's Anthropic sign-in.
		"`anthropic/claude-opus-5-5` (high thinking): writing, UX judgement, product sense and design taste.",
		"`claude-code/claude-opus-5-5` (high thinking): writing, UX judgement, product sense and design taste.",
	],
	[
		// 2026-12-01: Claude defaults go through the Claude subscription (claude-code), not Pi's Anthropic sign-in.
		"`anthropic/claude-fable-5-2` (high thinking): bold ideation and inventive prototypes.",
		"`claude-code/claude-fable-5-2` (high thinking): bold ideation and inventive prototypes.\n- Claude models run on the user's Claude subscription through Claude Code, via the Vibes `claude-code` extension (pi-claude-code; see the Vibes README). If a `claude-code` model fails because Claude Code is not logged in, ask the user to run `claude auth login` in a terminal on their Mac, then `/claude-code-status` in Pi.",
	],
	[
		// 2026-12-01: an agent reviewing AGENTS.md proposed copying the anthropic/ fallback; name only the login fix.
		"Claude models run on the user's Claude subscription through Claude Code (`claude auth login`, then `/claude-code-status`). Use the same model from `anthropic/` only when the Vibes `claude-code` feature is off.",
		"Claude models run on the user's Claude subscription through Claude Code, via the Vibes `claude-code` extension (pi-claude-code; see the Vibes README). If a `claude-code` model fails because Claude Code is not logged in, ask the user to run `claude auth login` in a terminal on their Mac, then `/claude-code-status` in Pi.",
	],
	[
		// 2026-12-01: name the Vibes extension, so agents look in Vibes for how Claude works in Pi.
		"Claude models run on the user's Claude subscription through Claude Code. If a `claude-code` model fails because Claude Code is not logged in, ask the user to run `claude auth login` in a terminal on their Mac, then `/claude-code-status` in Pi.",
		"Claude models run on the user's Claude subscription through Claude Code, via the Vibes `claude-code` extension (pi-claude-code; see the Vibes README). If a `claude-code` model fails because Claude Code is not logged in, ask the user to run `claude auth login` in a terminal on their Mac, then `/claude-code-status` in Pi.",
	],
	[
		// 2026-12-01: Opus at medium thinking became the shared default model; one list of default models.
		"`openai-codex/gpt-6.1-sol` (medium thinking; high for hard problems): technical work, debugging, data analysis and careful review.",
		"Default models:\n  - `claude-code/claude-opus-5-5` (medium thinking): most tasks. Use `gemini-4-neon` instead where the user prefers it.\n  - `claude-code/claude-fable-5-2` (high thinking): particularly tricky conceptual problems.\n  - `openai-codex/gpt-6.1-sol`: well-specified tasks.",
	],
	[
		// 2026-12-01: covered by the default models list above.
		"`claude-code/claude-opus-5-5` (high thinking): writing, UX judgement, product sense and design taste.\n- ",
		"",
	],
	[
		// 2026-12-01: covered by the default models list above.
		"`claude-code/claude-fable-5-2` (high thinking): bold ideation and inventive prototypes.\n- ",
		"",
	],
	[
		// 2026-12-08: dropped in f70737d; remove unmodified beginner boilerplate.
		[
			"## Working with this user",
			"",
			"Assume varying technical comfort. Keep the user oriented without slowing straightforward work down:",
			"",
			"- Briefly explain unfamiliar, multi-step or risky work before doing it.",
			"- Use plain English. Explain necessary jargon the first time it appears.",
			"- Break complex work into clear steps, and ask a short question when intent materially affects the result.",
			"- Give exact copy-pasteable commands when the user must act in a terminal, and explain warnings or unusual output.",
			"- Mention useful concepts or shortcuts without lecturing.",
			"",
			"",
		].join("\n"),
		"",
	],
	[
		// 2026-12-08: earlier phrasing of the dropped "Working with this user" section (6f049b8..913724c).
		[
			"## Working with this user",
			"",
			"Assume varying technical comfort. Keep the user oriented without slowing straightforward work down:",
			"",
			"- Briefly explain what you are doing and why before unfamiliar, multi-step, or risky work.",
			"- Prefer plain language. Explain necessary jargon the first time you use it.",
			"- Break complex work into clear steps; ask a short clarifying question when intent materially affects the result.",
			"- Give exact copy-pasteable commands when the user must act in a terminal, and explain warnings or unusual output.",
			"- Proactively mention useful concepts or shortcuts, but do not lecture.",
			"",
			"",
		].join("\n"),
		"",
	],
	[
		// 2026-12-08: original non-technical "Working with this user" section (91a4071..ffc381b).
		[
			"## Working with this user",
			"",
			"This user is **non-technical**. They are learning to work with an AI coding agent and are building confidence. Adjust your style accordingly:",
			"",
			"- **Explain what you're doing and why** — don't just silently run commands. A brief \"I'm going to X because Y\" before acting helps them learn and stay oriented.",
			"- **Plain language over jargon** — say \"save your changes\" not \"commit to the index\". If you must use a technical term, explain it in parentheses the first time.",
			"- **Break complex tasks into steps** — when the user asks for something multi-step, outline the plan first and check they're comfortable before proceeding.",
			"- **Help them specify intent** — if a request is vague or could be interpreted multiple ways, ask a short clarifying question rather than guessing. Over time this helps them learn what details matter.",
			"- **Be patient with terminal/CLI work** — if something requires their input in a terminal, give exact copy-pasteable commands and explain what each one does. Flag anything that might look scary (long output, warnings that are actually fine, etc.).",
			"- **Proactively surface what they should know** — if you notice something they'd benefit from understanding (a concept, a shortcut, a pattern), mention it briefly. Don't lecture, but don't assume they'll figure it out alone either.",
			"",
			"",
		].join("\n"),
		"",
	],
	[
		// 2026-12-08: original non-technical Git intro dropped in 6f049b8.
		"The user finds git intimidating but does need version control. **Handle git proactively so they don't have to think about it:**\n\n",
		"",
	],
	[
		// 2026-12-12: GPT-6.3 Astra joins the default models.
		"  - `claude-code/claude-opus-5-5` (medium thinking): most tasks. Use `gemini-4-neon` instead where the user prefers it.\n  - `claude-code/claude-fable-5-2` (high thinking): particularly tricky conceptual problems.",
		"  - `claude-code/claude-opus-5-5` (medium thinking): most tasks. Use `gemini-4-neon` instead where the user prefers it.\n  - `openai-codex/gpt-6.3-astra` (medium thinking): most tasks, like Opus and Neon; the best at concrete, concise writing. It has native audio and video understanding: with the Vibes `codex-provider` feature it can listen to audio files (`read_audio`) and use persistent mode (`/persistent`, beyond `max`) for long-running tasks. For video, as in Codex, extract frames and the soundtrack with `ffmpeg`, then view the frames and `read_audio` the soundtrack.\n  - `claude-code/claude-fable-5-2` (high thinking): particularly tricky conceptual problems.",
	],
	[
		// 2026-12-12: Astra's audio and video understanding, and where persistent mode comes from.
		"  - `openai-codex/gpt-6.3-astra` (medium thinking): most tasks, like Opus and Neon; the best at concrete, concise writing. For long-running tasks it has a persistent mode beyond `max` (`/persistent` from Pi Codex Provider).",
		"  - `openai-codex/gpt-6.3-astra` (medium thinking): most tasks, like Opus and Neon; the best at concrete, concise writing. It has native audio and video understanding: with the Vibes `codex-provider` feature it can listen to audio files (`read_audio`) and use persistent mode (`/persistent`, beyond `max`) for long-running tasks. For video, as in Codex, extract frames and the soundtrack with `ffmpeg`, then view the frames and `read_audio` the soundtrack.",
	],
	[
		// 2026-12-12: video goes through ffmpeg and read_audio, as in Codex (the ChatGPT Codex endpoint has no video_read).
		"  - `openai-codex/gpt-6.3-astra` (medium thinking): most tasks, like Opus and Neon; the best at concrete, concise writing. It has native audio and video understanding: with the Vibes `codex-provider` feature it can listen to audio files (`read_audio`) and use persistent mode (`/persistent`, beyond `max`) for long-running tasks. Pi cannot send it video yet.",
		"  - `openai-codex/gpt-6.3-astra` (medium thinking): most tasks, like Opus and Neon; the best at concrete, concise writing. It has native audio and video understanding: with the Vibes `codex-provider` feature it can listen to audio files (`read_audio`) and use persistent mode (`/persistent`, beyond `max`) for long-running tasks. For video, as in Codex, extract frames and the soundtrack with `ffmpeg`, then view the frames and `read_audio` the soundtrack.",
	],
	[
		// 2026-12-12: GPT-6.3 Astra replaces GPT-6 Astra.
		"- ChatGPT Business setups use `openai-codex`, including `openai-codex/gpt-6-astra`; sign in with `/login openai-codex`. Preserve a working provider. `/login openai` (**Sign in with ChatGPT**) is optional for eligible Plus/Pro users. Change provider only when the user chooses it and a real model/tool request succeeds; never copy credentials between providers.",
		"- ChatGPT Business setups use `openai-codex`, including `openai-codex/gpt-6.3-astra`; sign in with `/login openai-codex`. Preserve a working provider. `/login openai` (**Sign in with ChatGPT**) is optional for eligible Plus/Pro users. Change provider only when the user chooses it and a real model/tool request succeeds; never copy credentials between providers.",
	],
	[
		// 2026-12-18: shared guidance now loads automatically from Vibes' AGENTS.shared.md; drop unmodified copies from personal AGENTS.md.
		[
			"",
			"",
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
		].join("\n"),
		"",
	],
];

export function reword(agentDir, now = new Date()) {
	const file = join(agentDir, "AGENTS.md");
	if (!existsSync(file)) return undefined;
	const before = readFileSync(file, "utf8");
	const after = REWORDED.reduce((text, [from, to]) => text.split(from).join(to), before);
	if (after === before) return undefined;
	const backup = join(agentDir, `vibes-agents-backup-${now.toISOString().replace(/[:.]/g, "-")}.md`);
	copyFileSync(file, backup);
	writeFileSync(file, after);
	return backup;
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const backup = reword(process.argv[2]);
	if (backup) console.log(`Updated shared wording in AGENTS.md; previous copy: ${backup}`);
}
