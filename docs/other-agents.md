# Vibes skills in other agents

Many people also use Claude Code or Codex, in the terminal or in the Claude and ChatGPT desktop apps, and some use Amp, Antigravity, OpenCode, Droid or Cursor. The `agent-skills` feature, on by default, gives them the Vibes skills that don't depend on Pi, through the shared skills folder most agents already read.

## How it works

`~/.agents/skills` is the [Agent Skills](https://agentskills.io) folder for personal skills. On 2 December 2026 a test skill linked there was found and used by Pi, Codex, Amp, Antigravity (`agy`) and OpenCode; Droid and Cursor document it. Claude Code does not read it: it reads `~/.claude/skills`.

`vibes update` (and each hotfix) runs `scripts/agent-skills.mjs sync`, which:

1. Links each Vibes skill that works without Pi into `~/.agents/skills`: `ask-granola`, `bro`, `chrome-cookies`, `google-workspace-stack`, `linkedin-lookup`, `socratic-tutor`, `theory-of-mind`, `visual-verify`, `radius-api`, `tmux`, `ui-harness` once UI Harness is built, and `pi`, which hands a task to Pi when it needs a connector only Pi has, such as Granola or Superhuman. `extending-pi` and `unslop` only work with Pi and stay Pi's. A skill whose Vibes feature is off (for example `radius-api`) is left out. Links an earlier Vibes made to the removed `surf` and `deep-x-research` skills are taken away.
2. Moves the user's own skills from `~/.pi/agent/skills` to `~/.agents/skills`, so every agent gets them too, and leaves a link at the old path so nothing that refers to it breaks. A skill that is itself a link, or sits inside a Git repository, stays where it is and gets a link in `~/.agents/skills` instead.
3. Links everything in `~/.agents/skills` into `~/.claude/skills`, for Claude Code and the Code tab of the Claude desktop app.
4. Adds UI Harness to Claude Code (`claude mcp add` as `vibes-computer-use`, running `ui-harness mcp` with `BH_COMPUTER_USE_COMMAND` on macOS) once `ui-harness` is on (the default) and built, unless Claude Code already has a Computer Use server of its own. Codex has its own. An earlier Vibes added Codex Computer Use or the experimental pi-computer-use bridge under the same name; the sync removes that entry, and adds UI Harness once it is built.

If `rex` is on PATH and `~/.agents/skills/rex` is missing, sync runs `rex skill setup --agent pi` to install the loader before mirroring to Claude Code. Later syncs leave it alone. The loader reads the guide from the installed Rex CLI each time it runs, so a Rex upgrade does not need a Vibes release. This doesn't install hooks, replace a custom skill or remove the loader when sharing is turned off.

Pi loads each skill once: it skips a second path to the same files.

## What stays the user's

- A name already taken in `~/.agents/skills` or `~/.claude/skills`. Vibes skips it and says so in the update log.
- A Vibes skill the user switched off in Pi (an exclusion on the Vibes package) or replaced with their own copy.
- Links the user made themselves, including links to Vibes' own files.

Vibes records what it made in `~/.pi/agent/vibes-agent-skills.json` and only ever changes or removes those links.

## Turn it on or off

It is on unless `"agent-skills": false` is under `features` in `~/.pi/agent/vibes.json`. The next update applies a change; to apply it now, run:

```bash
node ~/.pi/agent/git/github.com/tmustier/vibes/scripts/agent-skills.mjs sync
```

Turning it off removes Vibes' links and its UI Harness entry in Claude Code. Skills it moved stay in `~/.agents/skills`, with their links in `~/.pi/agent/skills`, so they keep working everywhere.

Amp and OpenCode also read `~/.claude/skills`, so they see each skill twice and use the first; that is harmless.

## Setup inventory

The nightly inventory (`vibes inventory`) has an `otherAgents` section so we can see what a change could break before shipping it. For Claude Code and Codex it lists:

- the version, and the text of `~/.claude/CLAUDE.md` or `~/.codex/AGENTS.md` (redacted like other personal files)
- chosen settings (model, permission mode, hook events, plugins turned on, skills turned off)
- installed plugins and marketplaces
- MCP server names and transports
- claude.ai connectors and Claude in Chrome
- skills folders, including broken links
- Claude Code's own skill and plugin use counts

It also gives the Claude and ChatGPT desktop app versions, the Claude desktop app's MCP server names, and `~/.agents/skills`. It sends names, not values: no server URLs, headers, tokens or environment variables.
