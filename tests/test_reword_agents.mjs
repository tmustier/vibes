// scripts/reword-agents.mjs: replaces retired shared AGENTS.md wording only where it is unedited.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { REWORDED, reword } from "../scripts/reword-agents.mjs";

const dir = mkdtempSync(join(tmpdir(), "reword-agents-"));
const agents = join(dir, "AGENTS.md");
const backups = () => readdirSync(dir).filter((f) => f.startsWith("vibes-agents-backup-"));
try {
	const template = readFileSync(new URL("../AGENTS.template.md", import.meta.url), "utf8");
	const apply = (text, [from, to]) => text.split(from).join(to);
	// Older personal files still need these migrations, even for sections no longer in the template.
	const migrate = (text) => REWORDED.reduce(apply, text);
	REWORDED.forEach(([from, to], i) => {
		const final = REWORDED.slice(i + 1).reduce(apply, to);
		assert.equal(migrate(from), final, `old wording reaches its final replacement: ${from}`);
		assert.equal(migrate(final), final, `a second pass leaves the replacement alone: ${from}`);
	});
	// 2026-12-01: the separate model lines become one list of default models.
	const oldModels = `## Models and subagents

- \`openai-codex/gpt-6.1-sol\` (medium thinking; high for hard problems): technical work, debugging, data analysis and careful review.
- ChatGPT Business setups use \`openai-codex\`, including \`openai-codex/gpt-6-astra\`; sign in with \`/login openai-codex\`. Preserve a working provider. \`/login openai\` (**Sign in with ChatGPT**) is optional for eligible Plus/Pro users. Change provider only when the user chooses it and a real model/tool request succeeds; never copy credentials between providers.
- \`claude-code/claude-opus-5-5\` (high thinking): writing, UX judgement, product sense and design taste.
- \`claude-code/claude-fable-5-2\` (high thinking): bold ideation and inventive prototypes.
- Claude models run on the user's Claude subscription through Claude Code, via the Vibes \`claude-code\` extension (pi-claude-code; see the Vibes README). If a \`claude-code\` model fails because Claude Code is not logged in, ask the user to run \`claude auth login\` in a terminal on their Mac, then \`/claude-code-status\` in Pi.
- Delegation to subagents is authorised without asking.
`;
	const migratedModels = migrate(oldModels);
	assert.deepEqual(migratedModels.match(/^  - `[^`]+`/gm), [
		"  - `claude-code/claude-opus-5-5`",
		"  - `openai-codex/gpt-6.3-astra`",
		"  - `claude-code/claude-fable-5-2`",
		"  - `openai-codex/gpt-6.1-sol`",
	], "the legacy model list includes the later Astra update");
	assert.match(migratedModels, /^- Default models:\n  - /m);
	assert.doesNotMatch(migratedModels, /^- `/m, "no individual model bullets remain at the top level");
	assert.match(migratedModels, /including `openai-codex\/gpt-6\.3-astra`/);
	const [from, to] = REWORDED[0];

	assert.equal(reword(dir), undefined, "no AGENTS.md: nothing to do");
	writeFileSync(agents, template);
	assert.equal(reword(dir), undefined, "a fresh copy needs no automatic rewording");

	const personal = `# Thomas\n\n## Git\n\n- ${from}\n- Read full files before editing.\n`;
	writeFileSync(agents, personal);
	const backup = reword(dir, new Date("2026-11-24T01:00:00Z"));
	assert.equal(readFileSync(agents, "utf8"), `# Thomas\n\n## Git\n\n- ${to}\n- Read full files before editing.\n`, "old wording replaced, the rest kept");
	assert.equal(readFileSync(backup, "utf8"), personal, "backup holds the original");

	assert.equal(reword(dir), undefined, "second run: nothing to do");
	assert.equal(backups().length, 1, "second run: no new backup");

	const edited = `- ${from.replace("Prefer", "Always prefer")}\n`;
	writeFileSync(agents, edited);
	assert.equal(reword(dir), undefined, "an edited line is the user's");
	assert.equal(readFileSync(agents, "utf8"), edited);

	writeFileSync(agents, `- ${from}\n`);
	const out = execFileSync("node", [new URL("../scripts/reword-agents.mjs", import.meta.url).pathname, dir], { encoding: "utf8" });
	assert.match(out, /Updated shared wording in AGENTS.md/, "CLI reports the change");
	assert.equal(readFileSync(agents, "utf8"), `- ${to}\n`);

	// The Drive line carries each user's own account after the reworded part, which must survive.
	const [driveFrom, driveTo] = REWORDED[1];
	const tail = " Use `gog` (account `thomas@example.com`, `--json` for structured output).";
	writeFileSync(agents, `- ${driveFrom}${tail}\n`);
	reword(dir);
	assert.equal(readFileSync(agents, "utf8"), `- ${driveTo}${tail}\n`, "Drive line reworded, personal account kept");

	// Dropped beginner/non-technical boilerplate blocks are stripped cleanly with backup, while edited copies stay.
	const workingShort = `## Working with this user

Assume varying technical comfort. Keep the user oriented without slowing straightforward work down:

- Briefly explain unfamiliar, multi-step or risky work before doing it.
- Use plain English. Explain necessary jargon the first time it appears.
- Break complex work into clear steps, and ask a short question when intent materially affects the result.
- Give exact copy-pasteable commands when the user must act in a terminal, and explain warnings or unusual output.
- Mention useful concepts or shortcuts without lecturing.

`;
	const workingOld = `## Working with this user

This user is **non-technical**. They are learning to work with an AI coding agent and are building confidence. Adjust your style accordingly:

- **Explain what you're doing and why** — don't just silently run commands. A brief "I'm going to X because Y" before acting helps them learn and stay oriented.
- **Plain language over jargon** — say "save your changes" not "commit to the index". If you must use a technical term, explain it in parentheses the first time.
- **Break complex tasks into steps** — when the user asks for something multi-step, outline the plan first and check they're comfortable before proceeding.
- **Help them specify intent** — if a request is vague or could be interpreted multiple ways, ask a short clarifying question rather than guessing. Over time this helps them learn what details matter.
- **Be patient with terminal/CLI work** — if something requires their input in a terminal, give exact copy-pasteable commands and explain what each one does. Flag anything that might look scary (long output, warnings that are actually fine, etc.).
- **Proactively surface what they should know** — if you notice something they'd benefit from understanding (a concept, a shortcut, a pattern), mention it briefly. Don't lecture, but don't assume they'll figure it out alone either.

`;
	const gitIntro = "The user finds git intimidating but does need version control. **Handle git proactively so they don't have to think about it:**\n\n";
	const beforeCount = backups().length;
	writeFileSync(agents, `# Global Agent Guidelines\n\n## About you\nJane\n\n${workingShort}## Capability, scope and authority\n`);
	const boilerplateBackup = reword(dir, new Date("2026-12-08T01:00:00Z"));
	assert.ok(boilerplateBackup, "unmodified f70737d block creates a backup");
	assert.equal(readFileSync(agents, "utf8"), "# Global Agent Guidelines\n\n## About you\nJane\n\n## Capability, scope and authority\n");
	assert.equal(backups().length, beforeCount + 1);

	writeFileSync(agents, `# Global Agent Guidelines\n\n## About you\nJane\n\n${workingOld}## Git\n\n${gitIntro}- Commit often.\n`);
	assert.ok(reword(dir, new Date("2026-12-08T01:01:00Z")));
	assert.equal(readFileSync(agents, "utf8"), "# Global Agent Guidelines\n\n## About you\nJane\n\n## Git\n\n- Commit often.\n");

	// Adding a personal bullet or editing wording inside the block leaves it untouched with no backup.
	const countBeforeEdits = backups().length;
	const withExtraBullet = `## About you\nJane\n\n${workingShort.slice(0, -1)}- Always use British English.\n\n## Git\n`;
	writeFileSync(agents, withExtraBullet);
	assert.equal(reword(dir, new Date("2026-12-08T01:02:00Z")), undefined, "block with extra personal bullet stays");
	assert.equal(readFileSync(agents, "utf8"), withExtraBullet);

	const rewordedBoilerplate = `## About you\nJane\n\n${workingShort.replace("without lecturing", "briefly")}## Git\n`;
	writeFileSync(agents, rewordedBoilerplate);
	assert.equal(reword(dir, new Date("2026-12-08T01:03:00Z")), undefined, "edited boilerplate stays");
	assert.equal(readFileSync(agents, "utf8"), rewordedBoilerplate);
	assert.equal(backups().length, countBeforeEdits, "untouched edits create no backups");

	// 2026-12-18: unmodified 5cdff91 `## Shared guidance` is removed cleanly now that AGENTS.shared.md loads at runtime.
	const [legacySharedFrom] = REWORDED[REWORDED.length - 1];
	const personalOnly = "# Agent instructions\n\n## Personal context and preferences\n\nThe user is Jane.";
	writeFileSync(agents, `${personalOnly}${legacySharedFrom}\n`);
	assert.ok(reword(dir, new Date("2026-12-18T12:00:00Z")), "unmodified shared guidance is stripped with a backup");
	assert.equal(readFileSync(agents, "utf8"), `${personalOnly}\n`);

	const editedShared = `${personalOnly}${legacySharedFrom.replace("You can delegate without asking.", "Ask before delegating.")}\n`;
	writeFileSync(agents, editedShared);
	assert.equal(reword(dir, new Date("2026-12-18T12:01:00Z")), undefined, "edited shared guidance is preserved");
	assert.equal(readFileSync(agents, "utf8"), editedShared);
} finally {
	rmSync(dir, { recursive: true, force: true });
}
console.log("ok");
