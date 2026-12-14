# Vibes skills in other agents

`agent-skills` is **off by default**. Turning it on shares skills with other agents on this computer, moves personal Pi skills into a shared folder, and can register a Computer Use server with Claude Code. Review your personal skills before sharing them.

## Turn sharing on or off

Set `"agent-skills": true` under `features` in `~/.pi/agent/vibes.json`, keeping your other choices. From the Vibes checkout, run:

```bash
node scripts/agent-skills.mjs sync
```

Run the same command after changing features or installing another agent. To stop sharing, set `"agent-skills": false` and sync again. Vibes removes its own bundled skill links, Claude Code links and Computer Use registration. **Personal skills stay shared**, including the links back to their original locations.

## What sync changes

1. Links portable skills into `~/.agents/skills`, the [Agent Skills](https://agentskills.io) folder used by Pi, Codex, Amp, OpenCode and others. These include `ask-granola`, `bro`, `chrome-cookies`, `google-workspace-stack`, `linkedin-lookup`, `socratic-tutor`, `theory-of-mind`, `visual-verify` and `pi`. The `pi` skill explains how to ask your local Pi installation for help. Sharing a skill does not configure its services or sign you in.
2. Shares `amp-orbs`, `surf`, `deep-x-research`, `radius-api`, `tmux` and `ui-harness` only when their corresponding features are enabled and the skills are installed. Pi-only skills such as `unslop` stay in Pi.
3. Moves personal skills from `~/.pi/agent/skills` to `~/.agents/skills`, leaving links at the old paths. Skills that are already links or live in Git repositories stay in place and get shared links instead. A name conflict leaves both copies alone.
4. If `~/.claude` exists, links shared skills into `~/.claude/skills`, where Claude Code looks for them.

Vibes respects existing links, names already taken in either destination, and skill exclusions on the Vibes package. It records what it created in `~/.pi/agent/vibes-agent-skills.json`.

## Browser and desktop control

When the `claude` CLI is available, sync can add a user-scoped `vibes-computer-use` MCP server. It preserves an existing server of that name. By default it uses Codex Computer Use if `computer-use` is enabled. Set `"computer-use": false` and leave the alternatives off to share skills without adding that server.

The following alternatives are **opt-in** and can also be used in Pi without sharing skills:

- **`ui-harness`** builds [UI Harness](https://github.com/browser-use/ui-harness) from a pinned commit. Install Go and, on macOS, Apple's Command Line Tools. Start interactive Pi, wait for the build, then run `/reload` and `/ui-harness-setup`. Alternatively, build from the Vibes checkout with `node scripts/ui-harness-helper.mjs install`. Chrome remote debugging allows access to signed-in tabs; native macOS control needs Accessibility and Screen Recording permissions. When your terminal already has both, the helper uses them. For runs without that terminal, grant both permissions to UI Harness Mac Tools.app and run `/reload`. UI Harness replaces `browser`, `surf`, `computer-use`, `pi-computer-use` and `pi-computer-use-mcp` unless you explicitly enable them. Sync uses UI Harness in preference to other servers and waits for a completed build before sharing its skill and server.
- **`pi-computer-use`** builds the [macOS helper](https://github.com/injaneity/pi-computer-use) from the commit pinned in `package.json`. Install Apple's Command Line Tools and start interactive Pi, or run `node scripts/pi-computer-use-helper.mjs install`. Reload Pi and grant the requested permissions. To expose these tools to Claude Code instead of Codex Computer Use, also enable `pi-computer-use-mcp` and make sure `pi` is on your PATH. This experimental bridge runs an in-memory Pi session and calls the extension's desktop tools directly. It requires the built helper and may break when Pi or the extension changes.

After building a helper, run sync again to update Claude Code. Both build scripts skip disabled features. Use `npm ci --ignore-scripts` when installing Vibes dependencies manually so the upstream desktop package's postinstall does not install a prebuilt helper.
