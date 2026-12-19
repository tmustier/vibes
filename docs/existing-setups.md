# Moving an existing Pi setup onto Vibes

For the agent running `/onboard` on a Mac that already has Pi, or fixing a setup after an update. A long-lived setup usually has copies, links and jobs from older Vibes versions or from the user's own experiments. Each section below is a problem seen on a real Mac: how it shows up, and what to do.

Two rules apply throughout:

- Vibes owns the resources it manages. When two copies do the same job, migrate to the Vibes version even if the contents differ; `/onboard` and the automatic startup repair are authorised to do this without asking which copy to keep. Keep unrelated resources, explicit opt-outs and forks the user has explicitly chosen to maintain. An installed or differing copy, or extra instructions in it, is not that choice.
- Remove recoverably. Move loose copies to `~/.Trash`, remove a symlink without touching its target, and back up settings before editing. For a mixed package, exclude only the duplicate resource in the personal package and keep its other resources and source files. Repoint commands linked into an old skill before moving it. Keep useful personal instructions in the user's or project's own context rather than in a second active copy, and report a behaviour difference you could not reconcile instead of dropping it.

### A differing skill in a personal starter kit

A nightly update kept failing because a personal "ops kit" package and Vibes both provided `ask-granola`, and the kit's extra scope rules were taken as a reason to leave the collision alone. The fix: back up settings, add `!skills/ask-granola/SKILL.md` to the kit's skill filters (keeping its other skills and existing exclusions), leave the kit's source unchanged, and check in `vibes inventory` that `ask-granola` now loads from Vibes.

## One personal Vibes feature file

Use `~/.pi/agent/vibes.json` for ordinary Vibes feature choices:

```json
{ "features": { "whimsical": false, "cachemire": true, "meantime": true } }
```

Names match `extensions/<name>.ts`; `vibes features` lists choices and defaults. Cachemire, Meantime and `amp-orbs` default off. Vibes controls loading, not extension-specific flags: Meantime also needs `"enabled": true` in `~/.pi/agent/pi-meantime.json` (project config can override it). Opt-ins use the installed Vibes copy.

For an existing personal setup:

1. Update the installed Vibes package. Keep the same package entry, not a second checkout alongside it.
2. Run `vibes features migrate` to preview moving exact `!extensions/<name>.ts` or `-extensions/<name>.ts` opt-outs from its personal package entry into `features.<name>: false`. For a branch, local path or alternate source spelling, use its exact settings source: `vibes features migrate --source 'git:github.com/tmustier/vibes@my-branch'`.
3. Review the preview. Close Pi, then rerun the same command with `--apply`. It backs up both files under `~/.pi/agent/vibes-feature-backup-<time>/` and writes feature choices before removing the corresponding native filters. Existing feature choices are preserved; a conflicting `true` stops migration without writing. To restore, copy both backups back; if `vibes.json.absent` is present, remove the newly created `vibes.json` instead.
4. Review retained filters separately: globs, positive lists, `[]`, unknown paths and non-extension filters are unchanged. Native Pi exclusions still win over feature choices, including in projects.
5. Keep unrelated extras and deliberate forks. Matching separate copies still take precedence; compare them before removing redundant selections.
6. Add any desired opt-ins to `vibes.json`, then restart Pi and follow [checking your work](#checking-your-work). `/cache` and `/pace` should appear only when enabled, and a feature set to false should no longer load.

### Previously selected Cachemire/Meantime package resources

Some setups have a separate package entry selecting `extensions/pi-cachemire` and/or `extensions/pi-meantime` from `pine-of-glass`, including a local path inside the installed Vibes `node_modules`. The automatic migration leaves that entry unchanged. Review it explicitly:

1. Inspect the selected resources and Meantime's global/project flag. A selected resource alone does not prove Meantime was active.
2. Back up settings, remove only redundant observer selections, and put the user's desired choices in `vibes.json`. Keep other resources, forks and extension preferences.
3. Restart Pi, verify `/cache` and `/pace` as appropriate, and follow [checking your work](#checking-your-work).

Explicit `vibes check` and `vibes inventory` requests run their infrastructure helpers even if those features are false. Native exclusions can still prevent loading them.

Migration is explicit and personal only, never part of `vibes update`. `PI_CODING_AGENT_DIR` selects an isolated agent directory for previews/tests, following Pi's convention.

### Retired Continue shortcut and files-widget; Goal is opt-in

Vibes no longer loads `Ctrl+Shift+Enter` (send “continue”) or files-widget (`/readfiles`). Old boolean `features.continue-shortcut` and `features.files-widget` entries are accepted but inert, even when `true`; `vibes features` no longer lists them. Existing native exclusions for those wrapper paths are harmless and `vibes features migrate` leaves them in place. A migration of other features preserves the retired keys and the rest of `vibes.json`.

Goal now defaults off, including `/goal`, its tools and the `/create-goal` prompt. Set `"goal": true` in `features` to use it; existing explicit `true` and `false` choices stay unchanged. Native Pi exclusions still win. Saved goals are left untouched and remain available when Goal is enabled again.

Keep separately installed Goal or files-widget resources and personal Continue shortcuts working. They are no longer duplicates of the default bundle. If migrating a separate Goal copy to Vibes, preserve its active choice with `features.goal: true` before removing the separate entry; honour an explicit opt-out instead of enabling it. A separate `pi-extensions` entry can still supply files-widget: when migrating its overlapping `/code`, `/paste`, `/usage` or skills, exclude only those overlaps and keep files-widget selected. Vibes keeps that shared dependency and `pi-codex-goal` for the remaining features and Goal opt-ins.

Vibes no longer installs `bat`, `git-delta` or `glow` for files-widget. It does not uninstall existing copies. Users who keep a separate files-widget installation still need its prerequisites.

## Pi warns "Your Vibes setup is out of date"

```text
Warning: Your Vibes setup is out of date: your settings list the Vibes features from an older template, so you're missing the current ones. Run /onboard to update it.
```

Every Vibes template before the current one listed which Vibes files to load (`"extensions": ["extensions/tips.ts", …]`, `"skills": [...]`). Such a setup keeps loading only those files, so it misses everything Vibes has added since. Replace the entry with the plain source, `"git:github.com/tmustier/vibes"`, keeping only exclusions (`!…`) the user added, then work through the rest of this guide: the full Vibes set now loads, including defaults that may duplicate the user's own packages.

Older templates also installed `git:github.com/tmustier/pi-symphony`. Its install now fails (`sh: lefthook: command not found`), and `pi update` stops at the first failure, so the packages after it, Vibes included, never update. Remove it.

## Pi won't start: "Tool … conflicts with …"

```text
Error: Failed to load extension ".../tmustier/vibes/extensions/papercut.ts": Tool "papercut" conflicts with ~/.pi/agent/extensions/papercut.ts
```

Two extensions registered the same tool, so Pi exits. The usual cause is a copy of a Vibes extension in `~/.pi/agent/extensions/`, left by the old setup, which copied files there. Compare it with `$VIBES/extensions/` and apply the rules above. Move the redundant copy to the Trash. Exclude Vibes only for a deliberately maintained alternative (see [turning off one Vibes resource](#turning-off-one-vibes-resource)).

Also look through `~/.pi/agent/extensions/`, `skills/`, `prompts/` and `agents/` for other copies or links of Vibes files. `git -C $VIBES log --name-only --format= -- extensions prompts skills | sort -u` lists every file Vibes has shipped. Several are links into a personal repo (for example `~/projects/pi-setup`); remove the link, never the repo file.

## Skill, prompt or theme conflicts

```text
[Skill conflicts]
  "visual-verify" collision:
    ✓ auto (user) ~/.pi/agent/skills/visual-verify/SKILL.md
    ✗ ~/.pi/agent/git/github.com/tmustier/vibes/skills/visual-verify/SKILL.md (skipped)
```

Pi still starts, keeps the user's copy and warns on every start. The causes:

- **A loose copy or link of a Vibes skill or prompt** in `~/.pi/agent/skills/`, `~/.pi/agent/prompts/` or a project `.pi/skills/` (including `~/.pi/skills/` when working from home). If it does the same job, use Vibes: remove the link or move the old copy to the Trash. A Git checkout can be an older copy even if its files differ in personal paths; check for commands linked into it and repoint them to Vibes first. Back up differing edits, then migrate to Vibes; keep a separate fork active only when the user has explicitly chosen it.
- **The user's own install of a package Vibes bundles** (for example `git:github.com/tmustier/pi-extensions` or `pi-codex-goal`). The bundled copy steps aside for each kind of resource (extensions, skills, prompts) that the user's copy loads, after its filters: a copy installed with `"skills": []` leaves the bundled skills in place. It counts the user's global settings, and project settings in a folder Pi trusts, including a project package Pi hasn't installed yet; it matches by the installed package's name. Until Pi has decided whether to trust a folder, the bundled copy steps aside for that folder's copy; if Pi then doesn't trust the folder, it says so, and `/reload` restores the bundled copy. If a collision still names a file under `$VIBES/node_modules/`, the user's copy isn't installed through settings (for example a loose link): handle it like a duplicate command below.

## Skills in `~/.agents/skills` and `~/.claude/skills`

Vibes shares skills with other agents through `~/.agents/skills` and mirrors that folder into `~/.claude/skills` for Claude Code (`scripts/agent-skills.mjs`, run by `vibes update`; see [other agents](other-agents.md)). The update log line `Vibes skills are in ~/.agents/skills …` lists what it did and what it skipped.

- **"kept your own <name>"**: the user has their own skill of that name, in `~/.pi/agent/skills`, `~/.agents/skills` or a package, or switched the Vibes copy off in Pi. If it is an old copy or link of the Vibes skill, migrate it to Vibes as for the conflicts above (Trash the copy, remove the link), then run the sync again. If they keep it deliberately, leave it.
- **"left ~/.pi/agent/skills/<name>: ~/.agents/skills already has a different <name>"**: two different skills share a name. Compare them with the user and keep one; then run the sync again to move the other.
- **Hand-made links into `~/.claude/skills`** (older setups linked Pi skills there): a link that still works is left as the user's. A broken one, for example to `~/.pi/agent/skills/<name>` after the skill moved into Vibes, loads nothing: move it to the Trash, and the next sync adds the Vibes link.
- **Two Computer Use servers in Claude Code**: Vibes adds UI Harness as `vibes-computer-use` only when Claude Code has no Computer Use server of its own. An older hand-added `codex-computer-use` pointing at a separate checkout (for example `~/.local/share/codex-computer-use-mcp`) counts as its own and keeps UI Harness out. Vibes no longer ships Codex Computer Use, so unless the user deliberately keeps it, remove it with `claude mcp remove codex-computer-use -s user`, Trash the checkout, and run the sync to add UI Harness.
- **Skills a model never offers**: a skill with `disable-model-invocation: true` is hidden from Claude Code and Pi models by design; the user invokes it by name. Codex ignores the flag.

## Duplicate commands (`/name:2`)

The same extension loads twice, but not through a package entry in `settings.json`, so the bundled copy can't tell. For example, a local checkout linked into `~/.pi/agent/extensions/` (`pi-contextimate` → `~/projects/pine-of-glass/...`). If the user has explicitly chosen to maintain that fork, keep it and exclude the Vibes wrapper. Otherwise remove the link (the checkout keeps any edits) so Vibes owns the resource.

## Vibes removed the browser, Surf and Computer Use tools

On 17 December 2026 Vibes removed the `browser`, `surf`, `computer-use`, `pi-computer-use` and `pi-computer-use-mcp` features: the persistent `browser` tool (`/browser-import`, `/browser-status`, `/browser-reset`), Surf's Pi tools and its `surf` and `deep-x-research` skills, Codex Computer Use (`/computer-use-status`), pi-computer-use, and `vibes surf-setup`. UI Harness (`ui-harness`, on by default) is the only browser and desktop tool: Pi has its `ui_harness` MCP tools through codemode, Claude Code gets it as `vibes-computer-use` once built, and the `ui-harness` skill is shared in `~/.agents/skills`. Old choices for the removed names in `vibes.json` are accepted and ignored; `"ui-harness": false` now means no browser or desktop tools at all. Leftover native exclusions such as `!extensions/surf.ts` are harmless.

- **UI Harness isn't built**: `vibes update`, or the first interactive Pi session, builds it. If `ui_harness` tools are missing, run `node scripts/ui-harness-helper.mjs install` in the Vibes folder to see why. It needs Go (installed with Homebrew when missing; otherwise `brew install go`) and Apple's Command Line Tools (`xcode-select --install`). Then `/reload`.
- **Permissions**: run `/ui-harness-setup`. Turn on Accessibility and Screen & System Audio Recording for the terminal app you run Pi in; UI Harness uses its access once the terminal has Accessibility, and Pi can then turn on Screen Recording itself (`/onboard` step 9). For Pi without a terminal (scheduled or remote runs), add `UI Harness Mac Tools.app` to both lists instead. Codex Computer Use's grants were for the ChatGPT app and do not carry over. For Chrome, tick "Allow remote debugging" at `chrome://inspect/#remote-debugging` and click Allow when Chrome first asks.
- **What `vibes update` cleans up**: it removes the pi-computer-use helper Vibes built (the app recorded in `~/.pi/agent/vibes-computer-use.json`, usually `~/Applications/pi-computer-use.app`, and the `~/.pi/agent/vibes-computer-use` build folder), unless the user's own pi-computer-use package uses the app. Claude Code's `vibes-computer-use` server and the `surf` and `deep-x-research` skill links Vibes made go with the next skills sync.
- **What stays for the user to remove**: Vibes never recorded what it installed for Surf or the browser tool, so it leaves these alone. Remove them only once the user confirms they don't use them separately:
  - Surf's Chrome extension: remove the unpacked Surf card at `chrome://extensions`.
  - Surf's command line and native host: `npm uninstall -g surf-cli` with the prefix `type -a surf` shows (Vibes' default was `npm uninstall -g --prefix ~/.local surf-cli`), then Trash `~/Library/Application Support/surf-cli/` and the native host manifest `surf.browser.host.json` in `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/` (and the same folder of any other Chromium browser), after checking that its `path` points at Surf's `host-wrapper.sh`.
  - The browser tool's profile, which holds the Chrome cookies imported with `/browser-import`: Trash `~/.pi/agent/browser/`. Playwright's Chrome for Testing download in `~/Library/Caches/ms-playwright/` is shared with other Playwright users; leave it unless nothing else uses it.
  - Codex Computer Use's audit logs and settings in `~/.pi/agent/background-computer-use/` and `~/.pi/agent/direct-computer-use/`.
  - pi-computer-use's signing certificate (`pi-computer-use Local Signing` in Keychain Access) and its entries in System Settings → Privacy & Security → Accessibility and Screen Recording.
- **Keeping a removed tool**: install it yourself as a separate Pi package and maintain it; Vibes no longer updates or checks it.

## Shortcut conflicts

```text
Extension shortcut conflict: 'ctrl+shift+enter' registered by both A and B. Using B.
```

Two copies of an extension, often one global and one project-local (a repo's `.pi/extensions/`). It shows only inside that repo. Keep one copy.

Vibes no longer ships `Ctrl+Shift+Enter` (send “continue”). A global or project-local `continue-shortcut.ts` is now a personal resource; leave it alone unless the user wants it removed or it conflicts with another personal copy. Remove a redundant symlink without touching its target, or move a redundant file recoverably.

## Separate entries for packages Vibes bundles

The bundled copy steps aside for matching resources a separately installed package loads, so nothing registers twice. That is not an opt-out: at interactive startup or `/reload`, Pi warns and starts an agent turn that migrates those duplicates to Vibes (a failed update is handed to the agent the same way). Hidden `vibes check` runs, print and RPC sessions start no such turn, and only one session repairs at a time.

Back up settings and remove the redundant package entry, or exclude only its overlapping resources when the package also supplies unrelated ones; its source stays. Do not exclude Vibes to clear the warning. Then confirm in `vibes inventory` that the Vibes resource loads: a clean start alone does not show which copy won.

Session HUD is the rolling default inside Vibes: remove a redundant separate entry after comparing it, then run `vibes update` to fetch its published npm `latest`. All other bundled versions and Pi remain pinned. The checked-in lock is a CI snapshot for it; Pi's Git updater alone can reuse it or skip npm installation when Vibes hasn't changed. The explicit rolling refresh runs after nightly script handover and on actual hotfix installs, not on idle hourly checks.

### Pinet declares the same npm name as pi-extensions

`gugu91/pinet` currently names its root package `pi-extensions`, but a Slack-only installation loads `slack-bridge/dist/index.js`. That is not a personal copy of Vibes' `/code`, `/paste` or `/usage` modules: their wrappers match their explicit entry paths, not just the npm name. Keep the Slack package and its resource filters; do not remove it or exclude these Vibes wrappers merely because the names match. Verify the actual loaded resources with `vibes check` and the command list. A real personal copy loading the matching module still takes precedence.

### Pinet update fails to build model-aware compaction

On Pi 1.0.3, updating `git:github.com/gugu91/pinet` to `78b24b7` failed with `Cannot find module '@earendil-works/pi-ai/compat'`. Its Git install builds every workspace, including model-aware compaction, even for a Slack-only resource selection. The production install omits the workspace's development dependency on Pi 0.87.1, which supplies that compatibility export.

To repair the installed checkout without changing its source or resource filters, run `npm install --include=dev --legacy-peer-deps` and `npm run build:packages` inside the Pinet directory shown by `pi list`. Then run `vibes check`. This is a local workaround: another package update can omit those dependencies again. The upstream build needs a fix before production-only Git installs work reliably. Do not remove Pinet or change its loaded resources to hide the failure.

`pi-mcp-adapter` is no longer bundled: migrate its servers to native MCP below, then remove its separate package entry.

## Idle parking stopped working

Parking needs both the Vibes extension and `scripts/pi-park`, which keeps the terminal open after Pi exits and restarts the saved session on a keypress. A `~/bin/pi` symlink can stop being used when a Node upgrade puts its own `pi` earlier on PATH.

Since 17 December 2026 parking is on by default: `shell/zshrc.vibes` puts `scripts/park-bin` (holding only a `pi` link to the launcher) first on PATH unless `"park": false` is set in `~/.pi/agent/vibes.json`. `vibes update` and hotfixes add the line that loads it to `~/.zshrc`. An older `alias pi=…/scripts/pi-park` still works and can stay.

Run `whence -p pi` in a new terminal. It should end in `scripts/park-bin/pi`. If not, check that `~/.zshrc` sources `shell/zshrc.vibes` and that nothing later in `~/.zshrc` defines a `pi` alias or function pointing elsewhere. Then run `pi --help`: it should list `--park-after`. Restart existing Pi sessions from a new terminal; `/reload` cannot add the missing launcher to a running process. `/park` explains the launcher requirement when Pi was started directly.

Do not replace the npm `pi` executable. Slack and Pinet connections still prevent automatic parking.

### Rex restores parked sessions as plain shells

Parking quits Pi, and Pi tells the terminal to forget its session when it quits, so Rex used to bring a parked pane back as an empty shell after a server restart. While a session is parked, the launcher now reports `pi --session <id>` itself, from a waiter process that Rex trusts as Pi. For Rex to reopen the session through the launcher, so it keeps parking, the `pi` found first on the shell's PATH must be the launcher: `shell/zshrc.vibes` puts `scripts/park-bin` first unless parking is off.

Check with `whence -p pi` in a new terminal: it should print a path ending in `scripts/park-bin/pi`. If it prints Pi's own path, make sure `~/.zshrc` sources `shell/zshrc.vibes` (`vibes update` adds the line). Open a new terminal, then restart Pi sessions through it; panes started before the change still come back, but without the launcher. To see what a pane would resume, run `rex block call -b "$REX_BLOCK" program_resume_records`.

### Rex shows the shell icon and title for Pi

Older versions of `scripts/pi-park` kept the launcher as the terminal's foreground process. Rex then showed `zsh` even while Pi ran. The launcher now gives Pi its own foreground process group and takes the terminal back only when Pi exits or parks. Piped invocations keep their existing behaviour, and no additional user shell startup files load.

Update Vibes and restart through the launcher to use the change. `/reload` cannot change a running launcher's process handling. Rex should show the Pi icon and the title Pi sends. A title extension such as `tab-status` can still replace the session name with a folder and run status; the launcher leaves those choices alone.

## Fast mode from an older Vibes

Vibes now owns `extensions/fast-mode.ts`, including `/fast ultrafast`. A separate `@linioi/pi-fast-mode` install still takes precedence: Vibes leaves `/fast` to it and reports how to migrate. Unless the user has explicitly opted out, back up settings and remove the separate entry with `pi remove npm:@linioi/pi-fast-mode` (or its actual source from `pi list`) and reload. Check trusted projects for their own copies too. Keep `~/.pi/agent/fast-mode.json`: Vibes reads the old `enabled` preference. Existing exclusions of `extensions/fast-mode.ts` still work.

## Realtime voice from an older Vibes

Vibes used to bundle Codex Conversion in voice-only mode for realtime voice; it now bundles GipPity Control, from the same author, through the same `realtime-voice` feature. Shortcuts stay the same, and settings move from `/codex` to `/gippity`. `vibes update` copies the `voice` settings from `~/.pi/agent/pi-codex-conversion.json` to `~/.pi/agent/pi-gippity-control.json` once, while the second file is missing or holds only the task delegation keys Vibes sets. If a Mac's file holds only those keys after an update, run `vibes update` again to copy the rest. Both files use the same keys. A separate Codex Conversion install includes the same voice controls, so Vibes' voice steps aside for it. Keep that install if the user wants Codex Conversion's adapter on purpose; otherwise remove it (`pi remove npm:@howaboua/pi-codex-conversion`, or its actual source from `pi list`) and reload. `~/.pi/agent/pi-codex-conversion.json` can stay: nothing reads it once Codex Conversion is gone. `vibes update` then sets the task delegation model to `openai-codex/gpt-6.1-sol` at `medium` unless the user chose another; [realtime-voice.md](realtime-voice.md) says why.

Since 12 December 2026 Vibes bundles Live Voice (`@howaboua/pi-live-voice`), which its author made to replace GipPity Control. Shortcuts stay the same, and settings move from `/gippity` to `/live-voice` (`~/.pi/agent/pi-live-voice.json`). `vibes update` saves the user's GipPity settings (shortcuts, voices, audio devices, task delegation model) into Live Voice's file once, while that file is missing, using Live Voice's own import (`scripts/migrate-voice-settings.mjs`). `~/.pi/agent/pi-gippity-control.json` stays. A separate GipPity Control install would register the same shortcuts, so Vibes' voice steps aside for it; remove it (`pi remove npm:@howaboua/pi-gippity-control`, or its actual source from `pi list`) and reload to use Live Voice.

## Pi Dial from an older Vibes

Vibes used to bundle Pi Dial for subagents; it now bundles pi-subagents. A personal `@tmustier/pi-dial` entry in `settings.json` still loads Pi Dial alongside it, with its own `oracle` and `Task` tools. Remove the entry unless the user wants Pi Dial on purpose. Model switching moves to ⌘P, and ⇧Tab raises the thinking level. `/wut` is now part of Vibes: move any personal copy in `~/.pi/agent/extensions/` to the Trash, or Pi lists `/wut` twice.

## Claude Code artifact skill from an older Vibes

Vibes used to ship an opt-in `optional-skills/claude-code-artifact` skill with its own publishing scripts. The `claude-artifacts` feature replaces it with Claude Code's own Artifact tools. Pi ignores the old path, but remove `git/github.com/tmustier/vibes/optional-skills/claude-code-artifact` from `skills` in `~/.pi/agent/settings.json` (back the file up first). If the user used the skill, check that `claude auth status` shows them signed in (otherwise run `claude auth login`), then reload.

## Amp orbs skill from an older Vibes

Vibes now enables `amp-orbs` and ships `skills/amp-orbs` by default, and installs the Amp CLI (not the desktop app) when missing. Remove any old `git/github.com/tmustier/vibes/optional-skills/amp-orbs` entry from `skills` in `~/.pi/agent/settings.json` (back the file up first) and reload. Run `amp login` if the user has not signed in to Amp yet.

## iMessage through ChatGPT's `messages` MCP server

Some setups added an MCP server named `messages` to `~/.pi/agent/mcp.json` by hand, running `computer-use-client-launcher messages mcp` from inside ChatGPT.app, and sometimes a `skills` entry pointing into the same plugin folder. Vibes has the optional `imessage` skill instead (see the README): it reads the local Messages database on demand, whereas the MCP server starts a native process in every Pi window and subagent whether used or not, and breaks whenever ChatGPT for Work is missing or moves the plugin.

Offer the move; do not make it silently. With the user's agreement:

1. Add `git/github.com/tmustier/vibes/optional-skills/imessage` to `skills` in `~/.pi/agent/settings.json`, `/reload`, and run the skill's `imessage doctor`. If it reports Full Disk Access, follow the skill's steps and check again.
2. Check a real read: `imessage unread` or `imessage search <a word they remember>`.
3. Back up `mcp.json` and `settings.json` (`cp mcp.json mcp.json.bak-$(date +%Y%m%d)`), then remove the `messages` server entry and any `skills` entry under `/Applications/ChatGPT.app/…/plugins/messages`. Tell the user where the backups are.

The MCP server's `send_message` sent directly; the skill opens the draft in Messages and sends it by pressing Return with UI Harness, which needs Accessibility for the app that runs it (see the UI Harness setup).

## Oracle fails with "Agent is already processing"

A forked Oracle copies the parent's active goal, and the goal extension continues it during child startup, before the Oracle's task arrives. Vibes now starts Oracle fresh (`defaultContext: "fresh"` in `settings.template.json`) and gives it the parent session's JSONL path to read when it needs history.

Run `vibes update`, check any personal `subagents` settings that settings sync kept, and reload. An explicit `context: "fork"` can still hit the problem.

## OpenAI login and model references after Pi 0.99.1

Pi 0.99.1 added **Sign in with ChatGPT** to provider `openai`, using the OpenAI Responses API. This is a different OAuth flow, not a rename of `openai-codex` or its stored credential. [OpenAI’s DevDay announcement](https://learn.chatgpt.com/docs/whats-new/devday-2026#sign-in-with-chatgpt) describes new subscription sharing for eligible Plus/Pro users, not Business seats.

On a ChatGPT Business Mac, `/login openai` can fail with `3p_delegated_access_policy_denied` even while `openai-codex` works. Do not direct a working Codex user to the new login just because Pi labels Codex legacy.

1. Preserve the working provider, credentials and personal settings. Fresh ChatGPT Business setups use `/login openai-codex`, `openai-codex/gpt-6.1-sol` and `openai-codex/gpt-6.3-astra`.
2. `vibes update` keeps the selected OpenAI route while updating template-managed models and subagent references. It also preserves working `openai` setups; it does not infer eligibility from a saved credential or silently change billing paths.
3. If an earlier migration selected `openai` without a successful login, back up settings and explicitly restore the working `openai-codex` references in the default, model list, per-model settings and subagent routing. Leave stored credentials alone. Select Codex with `/model` in resumed sessions too.
4. An eligible user can explicitly choose the new `openai` route. Complete its own login, run a real prompt with tool calls and independently verify the result before changing defaults and launchers. Never copy credentials between providers or remove the working route as part of this change.

`/wut` previously preferred `openai/gpt-6-luna`, so it could fail authentication even when the main agent worked through Codex. It now tries `openai-codex/gpt-6-luna` first and retries through `openai/gpt-6-luna` on failure, using each provider's own credentials. Missing observer authentication is skipped; if neither observer is configured, it keeps the session-model fallback. Cancellation never starts a fallback request. Update Vibes and reload Pi to load the fix.

### Configure the wut model

To choose another model or fallback order, create `~/.pi/agent/wut.json`:

```json
{
  "models": ["openai-codex/gpt-6-luna", "openai/gpt-6-luna"]
}
```

The list runs in order for both `/wut` and its watchdog. Each entry is `provider/model-id`. Use one entry to select a model without a fallback, or several to retry after provider errors. Missing models and providers without configured authentication are skipped. Cancelling a request stops the entire chain.

An explicit list replaces the defaults and does not add the session model. Without the file, the default is the Luna chain shown above, with the session model used only if neither default has configured authentication. Changes apply on the next request, without a reload. `PI_CODING_AGENT_DIR` also applies to this file.

If an earlier fix exists only on a local branch, your installed Vibes copy will still use the old provider. Confirm that the fix was merged and that the installed `extensions/wut.ts` contains `observerModels`, then update and reload.

Follow the startup checks below. A login, model-picker entry or restored session label is not proof of a working request.

## Pi stays on an old version, or a new model such as GPT-6.3 Astra is missing

On 17 December 2026 a Mac ran Pi 1.8.0 although Vibes pins 1.10.0, and `gpt-6.3-astra` was missing from the model picker and `pi --list-models`. Pi's own installer (`curl -fsSL https://pi.dev/install.sh | sh`) had put a launcher in `~/.pi/agent/bin/pi`, linked from `~/.local/bin/pi`, with its releases under `~/.pi/agent/install/releases/` and the active one named in `~/.pi/agent/install/current-version`. `vibes update` moved only the nvm copy of Pi, which that shell never ran. Codex Provider builds the `openai-codex` model list from the Pi version that is running, so the old Pi also hid the newer model.

Check with `whence -ap pi` and `pi --version` in a new terminal. `vibes update` now installs the pinned version into the installer's own folder from Pi's locked release files and switches `current-version`, keeping older releases for sessions already open. Run `vibes update`, then start a new Pi session. Do not delete the installer copy or edit `~/.local/bin/pi`.

## Vibes.app fails to build: "plugin for module 'SwiftUIMacros' not found"

On 17 December 2026, the first `vibes update` after the Mac app was turned on by default failed at `mac-app` on a Mac with Apple's Command Line Tools but no Xcode. The Tools' macOS 27 SDKs treat SwiftUI's `@State` and `@Environment` as macros whose plugin only Xcode ships. `mac/build` now checks this and falls back to the newest older SDK in the Tools (macOS 26.5 on that Mac) that compiles. Run `vibes update` again. If no SDK there works, install Xcode or set `"mac-app": false`.

## Fable 5.2 rejects the Claude client version

Fable 5.2 can appear in the model picker after `pi update --models` but fail with `claude_code_version_too_old`. Pi 1.5.0 sends `claude-cli/2.1.280`, while Anthropic requires 2.1.290 or newer for Fable 5.2.

Pi 1.5.2 fixes the client header, and Vibes pins that version. The Fable 5.2 model definition comes from the official registry, without a Vibes header override. Run `vibes update`, restart Pi and verify a model request with a tool call, not just the model list. After confirming the installed Pi is 1.5.2 or newer, remove any personal Fable 5.2 `headers.user-agent` workaround. Keep unrelated model settings.

The Fable compaction override sets `reserveTokens: 600000`. With the model's 1M context window, Pi starts compaction above 400K projected context tokens. The override controls when compaction starts, not which model writes the summary.

## Pi crashes at startup with `DOMException [TimeoutError]` when using Claude Code models

Pi exits while starting, or `vibes update` fails its startup step, with `DOMException [TimeoutError]: The operation was aborted due to timeout`. It shows up when the Claude Code provider (`claude-code/...` models) is enabled and logged in. Upstream pi-claude-code ran `claude auth status` for every one of Pi's login checks, 16 times per start and 12 at once, and each `claude` start reads the macOS Keychain. When one check took longer than Pi's 15 second limit, Pi crashed.

Vibes now installs pi-claude-code from Thomas Mustier's public fork (`tmustier/pi-claude-code`), which shares one check per start and reuses the saved login (upstream [#60](https://github.com/earendil-works/pi-claude-code/issues/60), [PR #29](https://github.com/earendil-works/pi-claude-code/pull/29)). Run `vibes update`, then `vibes check`. If the user turned Claude Code off to work around the crash (`"claude-code": false` in `~/.pi/agent/vibes.json`) or moved their default model away from `claude-code/...`, offer to undo that; it is their choice. Run `claude auth status`: if Claude Code was logged out during the crashes, run `claude auth login` in a terminal.

## Claude Code status check is killed, or scoped models disappear despite a valid login

`Claude Code status check failed: Claude Code exited from signal SIGKILL` can occur even when `claude auth status` prints `loggedIn: true`. On macOS with Claude Code 2.1.332, the piped status process intermittently printed valid JSON but never exited. Pi killed it after 20 seconds. The status cache then saved that failed probe as a logout, hiding `claude-code/...` models in fresh sessions.

Vibes pins the fork's fix: only the macOS login check gets a temporary terminal through the system `script` utility, and diagnostic failures never overwrite a confirmed login. No terminal transcript or credentials are saved. Model discovery and conversation workers keep their normal stream-json transport.

Update Vibes and restart Pi or run `/reload`, then run `/claude-code-status`. Check the scoped models in a fresh session and make a real request, including a tool turn. A successful shell login check alone is not proof that Pi works. If the model catalog needs refreshing, use Pi's model refresh in the running session; do not change the user's selected models or reauthenticate solely because of a timeout. Existing sessions need a reload to stop using the old provider code.

## "Claude Code is not logged in, so claude-code models cannot run"

A `claude-code/...` request, the oracle, `/claude-code-status` or Pi's startup warning shows this when Claude Code on the Mac has no login. Older provider versions hid the models instead, so the same problem showed up as `No API key found for claude-code` or `Unknown subagent model 'claude-code/...'` with `anthropic/...` suggested as the closest model. Do not switch the user's models or oracle to `anthropic/...` to work around it.

Ask the user to run `claude auth login` in a terminal on the Mac itself, then `/claude-code-status` in Pi. An SSH session cannot check or fix this: macOS blocks the login keychain there, so Claude Code reports logged out even when it is logged in, and the message says so. To check from SSH, open a script in the user's desktop session (`open -g some.command`) and read its output from a file.

The message says when Pi last saw a login, since when it has seen a logout, and when macOS last changed the keychain item `Claude Code-credentials`. Two Macs lost their Claude Code login without explanation (25 and 30 November); when it happens again, record those times with what ran on the Mac then (Pi starts, `vibes update`, Claude Code use) with `vibes report`, which appends to `reports/<github-login>.md` at the telemetry destination when one is configured.

## Sol still shows a 272K context window

Pi 1.1.0's catalogue still lists `openai-codex/gpt-6.1-sol` at 272K after Codex raised its default to 500K. Vibes syncs `models.template.json` into the matching fields in personal `models.json`, preserving unrelated provider settings and deliberate model overrides. Restart Pi after updating and check `pi --list-models 'gpt-6.1-sol'` for 500K on the Codex route.

The Sol compaction override uses `reserveTokens: 50000`: Pi compacts above `500000 - 50000 = 450000` projected context tokens, matching Codex's 90% fallback budget. Pi estimates the canonical projected context, so provider-reported input usage need not trigger at precisely that count. This is not an ordinary-response output limit. It also sets Pi's history-summary output ceiling to 40K (80% of the reserve); recent retained history stays at Pi's default 20K. This matches the context and fallback trigger, not Codex's summarization implementation. Subscription billing remains server-controlled; Pi's displayed long-context cost estimate may be stale.

If settings sync reports that it kept a personal `compaction` object, inspect it and merge the Sol override explicitly if wanted. Do not replace the whole object or discard other model preferences.

## Pi hangs after a subagent finishes

With Pi's bundled CLI, a foreground child could leave a provider WebSocket open after its task finished. The child released resources in the SDK's registry but missed the host extension's registry, so `pi -p` could print its answer and never exit.

Pi 1.5.2 is paired with pi-subagents 0.88.0. The [upstream fix (#3141)](https://github.com/nicobailon/pi-subagents/pull/3141) was released in 0.85.0, so the temporary Git commit pin is no longer needed. After updating, run `vibes check` and a real subagent task, and confirm the parent process exits normally.

## Pi 1.0 migration on an existing Mac

Pi 1.0 stores MCP OAuth credentials per server name and URL. The first connection moves credentials stored under a URL alone to that server, after which Pi 0.99.2 may report the server as needing sign-in: do not downgrade without restoring an earlier credential backup. When several server names share one URL, check each account separately.

The first `vibes update` with the Pi 1.0 pin saves `pi mcp list --json` to `~/.pi/agent/vibes-pi-1.0.0-mcp-before.json` before installing Pi. After `vibes check`, it starts a Pi agent (`docs/pi-1-migration-agent.md`) with the user's model and full tools in a private `~/.pi/agent/vibes-pi-1-*` directory. The agent compares the MCP connections with that baseline, completes OAuth sign-ins with UI Harness where it can, calls a read-only MCP tool, and delegates a worker to prove background subagents start. `scripts/verify-pi-1-migration.mjs` then writes `vibes-pi-1.0.0-verified.json` only if every server connected before the upgrade still connects, the agent called a shell tool and `subagent`, and the worker wrote its proof file. Otherwise `vibes status` shows `pi-1-migration` failed, the run directory stays for diagnosis (it is never sent to telemetry), and the next update retries against the same baseline. Servers that were already unavailable do not count as a regression.

If a sign-in cannot finish unattended, complete the approval named in the run record, then rerun `vibes update`. Do not remove a working account or personal package to make the check pass. The check does not exercise the interactive TUI or session resume: open a fresh Pi session for those.

The bundled pi-subagents pin is newer than 0.74.0 and includes the upstream fix for Pi 1.0's removed `pi-agent-core/node` export. 0.74.0 also replaced `workflowScript` and `workflowScriptPath` with `workflow`; migrate personal workflow scripts that use them. Ordinary worker and oracle calls are unchanged.

## Native MCP after Pi 0.99.0

Pi now connects MCP servers itself. The old `pi-mcp-adapter` reads `~/.pi/agent/mcp-adapter.json`; native Pi reads `~/.pi/agent/mcp.json` (or a trusted project's `.pi/mcp.json`). Merely upgrading Pi does not move any servers. Leaving the adapter installed may also duplicate the `/mcp` command. Vibes retains its adapter-specific per-send approval during this transition, but an adapter session does not gain native codemode access to the old server entries. [Pi's MCP reference](https://github.com/earendil-works/pi/blob/v0.99.0/packages/coding-agent/docs/mcp.md) documents native config, supported fields and OAuth.

1. Back up `mcp-adapter.json`, `mcp.json` if present, and `settings.json`. Inspect *every* adapter server and any adapter imports, project overrides or dynamically registered servers before changing anything. Do not paste credentials into logs, issues or telemetry.
2. Add each server to native `mcp.json` without replacing existing native servers. Simple stdio entries use `command`, `args` and optionally `cwd`/`env`; streamable HTTP entries use `url`, `headers` and optionally `oauth`. Legacy SSE endpoints are unsupported. Adapt authentication rather than copying adapter-specific `auth`, `bearerToken`, `bearerTokenStore` or `oauth.redirectUri` fields: native OAuth uses `oauth.clientId` and `oauth.callbackUrl` when needed; a static token should be referenced through an environment variable or a command in `headers`, not copied in plaintext. Adapter-stored OAuth and bearer tokens do not transfer automatically; sign in again with `pi mcp login <server>` or arrange the supported header credential. Keep the old file until verification passes.
3. Review adapter-only `lifecycle`, `directTools`, `approveTools`, `requestTimeoutMs` and `debug` settings. Native `toolExposure` can make named tools `direct`, native `timeout` is in **seconds**, and Vibes' `send-approval.ts` covers Superhuman `send_draft` and Front `send_message` on native calls. Do not silently drop a required approval or credential behavior. Pi's default exposure is `codemode`; choose `direct` per tool when the workflow needs it.
4. Remove the separate `pi-mcp-adapter` entry from `settings.json` and any personal adapter extension only after its servers have native equivalents. Vibes no longer bundles it. Reload or start a fresh session; `pi mcp list --json` checks connection state, but is not proof that the model can use tools. Run a real prompt through representative servers and inspect actual results. Test Superhuman sends only with a disposable draft and explicit user approval; confirm an unapproved/headless send is blocked. Restore the backup if a critical connector is unavailable rather than leaving a half-migrated configuration.

Update any private instructions referring to the `mcp` proxy or `mcpScript`: native tools are `mcp__<server>__<tool>`, and codemode scripts call them via `tools.mcp__<server>__<tool>(args)`. Native `pi mcp` commands see native config only, not the adapter's old file.

## Terminal browser does not recognise the terminal

An older curl installation reported "terminal-browser cannot control this terminal" in Rex, even though the current release supports it. Check `command -v terminal-browser` and `terminal-browser --version`. Vibes installs missing copies through Homebrew and updates Homebrew copies, but leaves curl installations and forks intact. Upgrade those through their own installer. Very old copies do not implement `upgrade`; rerun the [official installer](https://github.com/zenbu-labs/terminal-browser#installation) instead. No terminal switch is needed: current terminal-browser supports cmux, Ghostty and Rex, among others.

Run `terminal-browser --version` to initialise the upstream skill in `~/.agents/skills/terminal-browser`, then `/reload`. Do not copy a second skill into Pi's skills folder. If the user previously declined upstream skill installation, preserve that choice; `terminal-browser setup` lets them change it. Check `terminal-browser open https://example.com --split right`, `terminal-browser ls` and `terminal-browser action -- snapshot`. Use `ls --all` and `action --browser <key> -- snapshot` when checking a browser in another terminal tab. Quit a disposable test pane with Ctrl+Q; keep the user's other browsers open.

## Gog keeps asking to access the macOS Keychain

If `gog` repeatedly triggers macOS Keychain access dialogs (especially after Homebrew upgrades), check `gog auth keyring` and `codesign -dv "$(which gog)"`. An ad-hoc-signed gog binary can lose its Keychain trust when replaced. Follow [gog credentials](gog-credentials.md) to set up the encrypted file keyring and migrate tokens without discarding the original Keychain entries. Switching the backend alone does not move tokens. Verify a real gog read, and check that Pi's actual launch environment has the keyring password; a Google browser sign-in is a different problem.

## Deferred tools cause a prompt-cache miss when enabled

An extension that returns a replacement `systemPrompt` from `before_agent_start` makes Pi collapse its prompt and tool history. Later tool additions then replace the initial tool list instead of appending a delta, even on models with native append-only support. The earlier eager-web workaround addressed this symptom, not a provider limitation.

Vibes adds papercut guidance through `event.systemPromptOptions.sections`, preserving its tool and instructions. During settings sync it also patches the known Google Workspace prompt hook in a separately installed official npm `@earendil-works/pi-radius-work` package. This is an optional compatibility edit, not a bundled Google integration: commands, login, status, accounts and other package files stay unchanged. The patch is idempotent and reapplies after a reinstall. Git/local forks are left alone. The edit covers global npm installs only, not project-scoped packages. If the upstream hook or a custom edit no longer matches, sync reports the failure and leaves web loading unchanged; inspect the hook rather than overwriting it blindly. If loading is already `auto`, that failure is a report, not a rollback: pin the previous Radius Work version or use `eager` until the hook is fixed.

A direct `pi update --all` or Radius Work reinstall can restore the forcing hook. Run `vibes update` afterwards to reapply the compatibility edit before starting a fresh session.

`web-search.template.json` sets `"toolActivation": "auto"`. On models with append-only support, `web_enable` loads `web_search`, `fetch_content` and `get_search_content` when needed. Other models retain pi-web-access's eager fallback. `source_check` stays disabled by default. `vibes update` preserves deliberate activation and tool overrides, and updates the config location pi-web-access already uses, including legacy `~/.pi/web-search.json` and XDG setups.

For an existing setup, update Vibes, run its settings sync and inspect any personal `before_agent_start` hooks that return `systemPrompt`. Add guidance through structured sections or `appendSystemPrompt` instead; keep genuine whole-prompt replacements only when needed. Restart Pi and start a fresh session; resumed sessions retain recorded tools. Verify an actual tool activation and cached-token usage. On OpenAI, the top-level tools and original request prefix should stay unchanged while the request appends `additional_tools`. On Anthropic, look for `tool_addition` blocks and retained cache reads; deferred definitions can also be appended to the top-level tools. Seeing model compatibility flags or reconstructing a request from the saved transcript is not enough. Herdr subagent child sessions still use their own whole-prompt override; this fix does not remove that separate source of cache misses. See [Pi extension prompt contracts](https://github.com/earendil-works/pi/blob/v0.99.1/packages/coding-agent/docs/extensions.md#follow-the-extension-contracts) and [pi-web-access tool activation](https://github.com/nicobailon/pi-web-access#tool-activation).

## Old update jobs

Older setups update Pi in their own way: a launchd agent or cron line running a `pi update --all` or `pi update --extensions` script, or a copy of an old Vibes update script. `--all` moves Pi past the version Vibes pins, and both update every personal package overnight. That is how a breaking release (such as pi-mcp-adapter 3) arrives unannounced. Replace them with the `ai.vibes.pi-update` calendar job running `vibes update` (`/onboard` step 12). Keep the managed `ai.vibes.pi-refresh` and `ai.vibes.pi-hotfix` companion jobs; `vibes update` removes the retired `ai.vibes.chatgpt-update` job itself. Move old scripts to the Trash, and remove old cron lines with `crontab -e`.

### Many extensions fail after an npm timeout

An overnight update advanced the Vibes Git checkout, then npm failed with `EIDLETIMEOUT`. Pi had already run `git clean -fdx`, deleting the working `node_modules`; the later rolling refresh also failed. The next Pi start reported 22 extension load errors. This is an interrupted package installation, not evidence that tools need disabling or credentials/models need changing.

`vibes update` and actual hotfix installs now copy each managed Git package to a same-filesystem staging directory, run Pi's package updater there, and atomically exchange the complete source/dependency tree only after success. Rolling Session HUD installs are staged too, keeping their `latest` policy. Failed downloads leave the live checkout, dependencies and Pi's incomplete-update marker unchanged, record the failed stage, and stop before later settings/runtime steps. Normal failures clean up staging. This needs temporary space for another copy of the package and macOS atomic directory exchange; unsupported/shared Git layouts fail without changing the live install.

If an older updater already removed dependencies, inspect `vibes status`, `~/Library/Logs/pi-update.log` and the installed checkout's HEAD first. Restore dependencies for that exact checkout with `npm ci --omit=dev --legacy-peer-deps --no-audit --no-fund` from the installed Vibes directory shown by `pi list` (normally `~/.pi/agent/git/github.com/tmustier/vibes`). Once the connection works, rerun `vibes update` to apply the fix and refresh the rolling Session HUD, then follow [checking your work](#checking-your-work), including the user's project folder. Do not point settings at a worktree or remove extensions to hide the errors.

The protection belongs to Vibes' locked updater, not upstream Pi: a direct `pi update --extension git:github.com/tmustier/vibes` or `pi update --all` still updates in place. Use `vibes update` for the managed setup; do not run a raw Pi package update concurrently. A forcibly killed staging process can leave a `.vibes-package-stage-*` sibling directory; after confirming no update holds the lock, remove only that abandoned staging directory, never the live package.

### Catch-up after shutdown or time away

A Mac's `StartCalendarInterval` job runs after waking from sleep, but missed events during shutdown do not provide a reliable login trigger. The first `vibes update` with this change installs `ai.vibes.pi-refresh`. It runs `vibes refresh` at login and hourly (agent default, not requested), using the existing update lock.

`~/.pi/agent/vibes-refresh.json` tracks successful full updates separately from telemetry uploads and hotfixes. After a missed night or a longer absence, one update brings the Mac current. Failed updates retry at the hourly cadence; failed uploads retry without repeating Homebrew, npm and repository updates. A crash leaves no stale kernel lock. Pi does not start a competing repair or show stale-update warnings while an update holds that lock.

Run `vibes refresh` to check immediately, then inspect `vibes status` and the log. A telemetry-only retry can clear upload failures without changing the date of the full update. `vibes-inventory.json` keeps the last valid raw startup report locally for retry; uploads still pass through the inventory redactor. [Usage telemetry](usage-telemetry.md) maintains its own durable collection and upload progress, with no lookback cutoff after holidays.

### Vibes no longer updates ChatGPT for Work

On 17 December 2026 Vibes dropped its `ai.vibes.chatgpt-update` job and `vibes chatgpt-update`. The next `vibes update` (or the old job's own next run) unloads and deletes the job's plist and removes `~/.pi/agent/vibes-chatgpt-update.json` and the Sparkle build in `~/.pi/agent/chatgpt-updater/`. The ChatGPT for Work app stays installed and updates itself as any Mac app does; nothing is uninstalled with Homebrew.

### Update succeeded, but telemetry upload is pending

An hourly refresh can fail to connect to `api.github.com` after a successful nightly update. Older Vibes versions called this “GitHub CLI is not logged in”, set the update's `ok` to false, and started an unnecessary repair turn in Pi.

When only `telemetry` or `usage-telemetry` failed, Pi and `vibes status` now say **“Update succeeded; telemetry upload pending”**, including for old status files. Uploads retry hourly; run `vibes refresh` to retry now. Do not reinstall packages or change credentials because of a connection error. Check the underlying error in `~/Library/Logs/pi-update.log`: HTTP 401 means authentication failed (`gh auth status`); GitHub CLI exit 4 means authentication is required (`gh auth login`). DNS, connection and service failures do not establish that credentials are invalid; HTTP 403 can also mean permissions or rate limits.

Core update failures still request repair, and overdue updates still warn. A successful installation can still offer the existing AGENTS.md template review; that is not an upload repair.

## Prompt templates that fail to parse

```text
~/.pi/agent/prompts/do-less.md
  Nested mappings are not allowed in compact mappings at line 1, column 14
```

The frontmatter is YAML, and a `description` that contains `: ` must be quoted: `description: "Simplify recent work: cut …"`.

## Warnings that are not conflicts

- Pi's "What's New" changelog, shown once on the first start after a Pi upgrade, quotes errors that release fixed. On 4 December 2026 the nightly update failed at `startup` because Pi 1.8.0's notes include "failing with SyntaxError: …". `vibes check` used to read only the last screen of a fullscreen Pi, so it saw changelog lines and missed any real error printed before the notes. It now starts Pi in regular mode, reads the whole output and skips the What's New and Extension Updates blocks. If an older script reported changelog lines, run `vibes check` again.

- Messages from an extension about its own configuration (for example Pinet's guardrail notice) are that extension's business. Mention them to the user, but don't change their settings to hide them.
- "Package updates available" lists the user's own packages. `vibes update` leaves those alone on purpose.
- In a checkout of a repository that is also installed as a Pi package (such as a workspace repository), Pi lists skill collisions between the checkout's own skills and the same files in the installed package. Pi uses the checkout's copy, which is the one being edited, and `vibes check` ignores these. Leave them: don't add local settings to hide them.

## Turning off one Vibes resource

For a whole named feature, prefer `"whimsical": false` in `vibes.json` (see above). It disables the wrapper and the skills/prompts it brings. Use native Pi filters for individual resources or project-specific exclusions. Existing exclusions remain valid and always win over `vibes.json`.

Add an exclusion to the Vibes entry in `~/.pi/agent/settings.json`. Excluding a wrapper also turns off the skills and prompts it brings:

```json
{
  "source": "git:github.com/tmustier/vibes",
  "extensions": ["!extensions/whimsical.ts"],
  "prompts": ["!prompts/papercuts-review.md"]
}
```

## Checking your work

After any migration or update, and before telling the user it is done:

1. Run `vibes check`. It starts Pi in a hidden tmux session from an empty folder and prints every conflict, extension issue and load error it shows. Fix each one using this guide, then run it again until it reports a clean start.
2. Run `vibes check <folder>` for the folders the user works in that have their own `.pi` config, including the home folder if it has `~/.pi/skills/`. Project-local skills and extensions only load there. Check that the intended Vibes resource loaded, not just that the collision warning disappeared.
3. After migrating duplicates, check in `vibes inventory` that each migrated resource loads from Vibes, the old copy does not, and unrelated resources still load.
4. Run a real prompt through the tools you changed. For MCP, for example: `pi -p --no-session "Use the Notion MCP server to search for one page title."`. Inspect the tool calls as well as the answer. A config that loads is not the same as one that works.
5. Run `vibes status` after changing the update job, and read `~/Library/Logs/pi-update.log` if any step failed.

Tell the user what you removed, what you turned off and why, and where the backups are.
