# Vibes skills in other agents

`agent-skills` is **on by default**. Each update shares skills with other agents on this computer, moves personal Pi skills into a shared folder, and can register UI Harness with Claude Code as its browser and desktop server. To keep Pi skills separate, opt out before your first update.

## Turn sharing on or off

Set `"agent-skills": false` under `features` in `~/.pi/agent/vibes.json` to opt out. Remove that entry to resume sharing. The next `vibes update` applies your choice. To sync immediately from the Vibes checkout, run:

```bash
node scripts/agent-skills.mjs sync
```

When you opt out, Vibes removes its own bundled skill links, Claude Code links and UI Harness registration. **Personal skills stay shared**, including the links back to their original locations.

## What sync changes

1. Links portable skills into `~/.agents/skills`, the [Agent Skills](https://agentskills.io) folder used by Pi, Codex, Amp, OpenCode and others. These include `ask-granola`, `bro`, `chrome-cookies`, `google-workspace-stack`, `linkedin-lookup`, `socratic-tutor`, `theory-of-mind`, `visual-verify` and `pi`. The `pi` skill explains how to ask your local Pi installation for help. Sharing a skill does not configure its services or sign you in.
2. Shares `amp-orbs`, `radius-api`, `tmux` and `ui-harness` only when their corresponding features are enabled and the skills are installed. Pi-only skills such as `unslop` stay in Pi.
3. Moves personal skills from `~/.pi/agent/skills` to `~/.agents/skills`, leaving links at the old paths. Skills that are already links or live in Git repositories stay in place and get shared links instead. A name conflict leaves both copies alone.
4. If `~/.claude` exists, links shared skills into `~/.claude/skills`, where Claude Code looks for them.

Vibes respects existing links, names already taken in either destination, and skill exclusions on the Vibes package. It records what it created in `~/.pi/agent/vibes-agent-skills.json`.

## Browser and desktop control

When the `claude` CLI is available, sync adds UI Harness as a user-scoped `vibes-computer-use` MCP server once `ui-harness` is on (the default) and built. It preserves an existing server of that name. An earlier Vibes added Codex Computer Use or the experimental pi-computer-use bridge under that name; sync removes that entry and adds UI Harness once it is built. Links an earlier Vibes made to the removed `surf` and `deep-x-research` skills are taken away. Set `"ui-harness": false` to share skills without adding that server.

**`ui-harness`** builds [UI Harness](https://github.com/browser-use/ui-harness) from a pinned commit, installing Go with Homebrew when it is missing. Install Apple's Command Line Tools on macOS. Start interactive Pi, wait for the build, then run `/reload` and `/ui-harness-setup`. Alternatively, build from the Vibes checkout with `node scripts/ui-harness-helper.mjs install`. Chrome remote debugging allows access to signed-in tabs; native macOS control needs Accessibility and Screen Recording permissions. When your terminal already has both, the helper uses them. For runs without that terminal, grant both permissions to UI Harness Mac Tools.app and run `/reload`. Sync waits for a completed build before sharing its skill and server; run it again after the build to update Claude Code.
