# vibes

A shared [Pi](https://pi.dev) setup for Macs: an AI assistant that works across your email, calendar, CRM, meeting notes, Slack and documents. Use it yourself, or fork it and [run it for a group of Macs](#run-it-for-a-group).

## Before you start

You need:

- a Mac with macOS 14 or later
- a GitHub account
- accounts for the services you want Pi to use, such as Google Workspace, Slack, Notion, Granola, Superhuman, Front and Radius
- Anthropic (Claude) and OpenAI (ChatGPT) subscriptions

## Mac app

1. Build the app with `mac/build` from a checkout (see the end of this section), or open a **Vibes.dmg** you made with `mac/dmg`, drag **Vibes** to **Applications** and open it from there. You need macOS 14 or later, internet access and a Mac administrator account.
2. Choose **Set up this Mac**. Terminal asks for your Mac password and GitHub sign-in. Vibes installs the tools it needs, including Chrome, Node and Pi. You can keep your default browser.
3. Choose **Continue with ChatGPT** and sign in with your work account. Pi starts `/onboard` in Terminal to help you connect your work apps and grant Mac permissions.

If installation stops, check the message in Terminal and reopen Vibes to retry. Choose **Not now** to skip account setup. You can sign in and resume from **Accounts** later. Existing installations open on **Overview**.

Use the **Go** menu to switch sections. Control + Tab moves down the sidebar and Control + Shift + Tab moves up. Both wrap around. Command + 1 through 9 and Command + 0 keep their original shortcuts, shown in the Go menu. On pages with a search field, type in the middle column to filter the list or press Command + F. Select a row to see its details on the right. If Vibes controls the setting, its switch is beside the title.

Use ↑ and ↓ to move through a list. Use ← and → to change the preview phase or filter. With the list focused in Interface, Tab cycles through preview stages and Shift + Tab goes back. Elsewhere, they move between controls and panes. Press Space to toggle a switch, Return to open details or activate a button, and Escape to close the inspector, leave details or clear a search. Vibes remembers your place in each section until you quit.

In **Interface**, click part of the sample terminal to see which setting controls it. Choose a stage or click a setting to see where it applies. Hold Option to preview the Vibes defaults without saving. Press Escape from the list to leave the selected setting, then press it again to reach the Defaults button.

* **Startup** shows Pi’s version, shortcuts, model scope and context usage. Hover over a skill or prompt for its description, or click its name to open it in **Skills & Prompts**. Click **more** to browse the full list. Names and context counts come from the last global startup inventory saved by Refresh or `vibes update`, not a specific project. Vibes reads descriptions from local Markdown files. Without an inventory, it shows a sample.
* **Working** plays a sample turn. Pause or replay it to see tool calls and queued messages appear. Return steers the next turn and Option + Return queues a follow-up for when Pi finishes. **Message queues** adds two lists you can edit in place with Option + ↑. You can also queue skills, prompts, `/compact` and `/reload`.
* **Finished** shows the reply.

The composer stays visible as you scroll. Session HUD controls the editor border and footer. The sample uses fictional messages and makes no model requests.

In **Capabilities**, choose a task to see an example, its feature name and the apps it needs. Where a feature needs a macOS permission, open the relevant pane in System Settings and follow the guide beside it. Vibes checks for installed helpers, not permission grants or sign-ins.

**Models** lists the models you cycle through with Control + P in Pi. The starred default for new sessions stays first. Choose **Add scoped model**, search the catalogue, choose **Add model**, then **Save**. Provider and model combinations outside the Vibes list show **Personal**. Choose **Edit cycle** to remove models or move them with Up and Down (Command + ↑ or ↓). An empty list uses all available models.

Select a model to make it the default, change its provider or set its default thinking level. Drag the slider or use ← and → on the selected row. The reset arrow makes that model follow **Fallback thinking** above the list.

For GPT-6.3 Astra on `openai-codex`, move past Max to **Persistent ∞**. Confirm to open a new Pi session in Terminal. Persistent can use much more quota and does not change your saved thinking level. In an existing Astra session, use `/persistent on` or `/persistent off`.

The **Agents** group has three pages in the sidebar. Command + 5 returns to the last one you used. When you follow a link to another page, use the back button or Command + [ to return. Switches save automatically. Run `/reload` in Pi after changing them.

* **Main agent** opens your instructions. Select a heading to jump to it, or press Command + F to find text. Dots mark sections that differ from the installed Vibes template. Select **Differences only** to filter the outline. Turn on **Show differences from the Vibes template** to see additions in green and removed template text crossed out in red. Hover to see the full block and how many lines the arrow will restore or remove. If part of the block is off screen, review the preview before confirming. To restore just one run of changed words, select it and choose **Restore selection** below the editor. This option appears only when the editor can match the selection to a complete change. The menu beside the arrows also lets you restore a section or the whole template. Command + Z undoes a restore. Choose a project folder to see which instruction files apply there. Command + S saves without closing the editor. **Ask Pi** opens Terminal and asks Pi to propose an edit to the selected file and section. **Startup context** shows the estimated tokens Pi loaded at the last global startup check. Choose **Refresh** to measure again.
* **Delegation** separates your written guidance on when to delegate from the switches for local agents and Amp orbs. Edit a local role to change its model or instructions, including overrides for different parent providers.
* **Autonomy** covers goals, wake-ups, persistent thinking, steering and supervision. The send approval switch controls prompts for Superhuman and Front. Editing approval instructions changes what you ask Pi to do, not the switch.

**Shortcuts** shows examples and lets you copy commands into Pi. **Park sessions** is under **System**. You’ll find **Pi Codex Provider** under **Models**. Vibes does not bundle Codex Conversion.

**Extensions** shows what each extension adds to Pi. Choose **Ask Pi** and describe what you want. Pi can install an existing extension or build one for you. Return to Vibes to see the changes. If you used another Pi session, choose **Refresh** here. This starts Pi locally to check your global extensions, skills and prompts without running an update. It does not include project settings.

In **Extensions** and **Skills & Prompts**, use the filter button in the search field to choose **Vibes** or **Added by you**. The latter includes personal files and separately installed packages. In either list, press ← or → to change the source. Skills and prompts appear together under separate headings.

**Skills & Prompts** lists the skills and prompt templates Pi loaded at the last global startup check. Search by name, description or source. Select an item to copy its command, read its instructions or open its Markdown file. Pi can choose a skill for a matching task, or you can start your request with `/skill:name`. Run a prompt template by typing its command, such as `/do-less`.

Switches appear only for skills Vibes controls individually. Turning off the tmux skill leaves the tmux program in place for startup checks. **Shared skills** under **Sharing** controls sharing with other agents on the next update.

**All features** is a searchable index of the same switches, grouped by sidebar page. Use the filter button in the search field and choose **Overrides only** to see your changes to Vibes defaults. Click the curved arrow beside the switch to follow the Vibes setting again. To keep a setting even if the default changes, right-click the row and choose **Always on** or **Always off**. Run `/reload` in Pi afterwards. **Maintenance** shows the last update and lets you check startup. Choose **Update now** to run the nightly update inside the app. If the app changed, quit and reopen it to use the new version.

To build the app on macOS 14 or later with Apple’s Command Line Tools, run `mac/build` from this checkout. It installs a locally signed copy in `~/Applications/Vibes.app`. Run `mac/test` to build and test with temporary settings. `vibes update` builds it when it is missing and rebuilds it when its source changes. To stop that, set `"mac-app": false` in `~/.pi/agent/vibes.json`; an app you already have stays. The macOS CI job runs `mac/test` against the pinned Pi and checkout dependencies. If a renderer changes, update `mac/preview.mjs` and check both palettes.

To make a disk image for other Macs, set `VIBES_SIGN_IDENTITY` to your Developer ID Application identity and `VIBES_NOTARY_PROFILE` to your [notarytool keychain profile](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution). Run `mac/dmg`. It builds for Apple silicon and Intel, signs the app and disk image, submits the image to Apple and checks the notarisation ticket before saving `~/Downloads/Vibes.dmg`. For local testing only, `mac/dmg --local` makes `~/Downloads/Vibes-local.dmg` without notarisation.

## Getting started

Open **Terminal**, paste this whole block and press Return. It installs Homebrew, the GitHub command line, Node and Pi, then starts Pi.

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" &&
{ grep -qs 'brew shellenv' ~/.zprofile || echo 'eval "$(/opt/homebrew/bin/brew shellenv 2>/dev/null || /usr/local/bin/brew shellenv)"' >> ~/.zprofile; } &&
eval "$(/opt/homebrew/bin/brew shellenv 2>/dev/null || /usr/local/bin/brew shellenv)" &&
HOMEBREW_NO_ASK=1 brew install gh &&
touch ~/.zshrc && curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.8/install.sh | bash &&
. ~/.nvm/nvm.sh && nvm install 26 &&
gh auth login --hostname github.com --git-protocol https --web &&
gh auth setup-git &&
npm i -g @earendil-works/pi-coding-agent &&
pi install git:github.com/tmustier/vibes &&
pi
```

It needs you twice:

- Homebrew asks for your Mac password. Nothing appears while you type it. It then asks you to press Return to continue.
- GitHub shows a one-time code. Press Return, sign in to GitHub in the browser and enter the code.

The block stops at the first step that fails. Once you have fixed the cause, paste it again; steps that are already done are quick.

In Pi, type `/login openai-codex` and sign in with ChatGPT, then let `/onboard` guide you through Claude sign-in. Use `openai-codex`, not `openai`: ChatGPT Business seats work through it. Pi sets up the rest with you and explains each step as it goes.

Run `/onboard` again whenever you want your setup to catch up with the shared one.

## Using Pi

- **Control + P** switches models: GPT-6.1 Sol for precision, Opus for writing and design taste, Fable for creative exploration.
- **⇧Tab** toggles deeper thinking.
- **Subagents** take work off Pi's hands: ask for a worker to build something alongside you, or the oracle for a second opinion. They run in the background, and Pi picks up each result when it's ready.
- **Messages you send while Pi works get a reply at once.** Ask how it is going, or add a request, and a one- or two-sentence answer appears straight away without interrupting the work; the agent sees your message and that answer at its next step and does what you asked. The answer sits under your queued message and folds to one line after 30 seconds (`Option+Up` opens it again). Edit the queued message and you get a new answer. It reuses the conversation's prompt cache and writes nothing to it. Turn it off with the `aside` feature.
- **`/wut`** tells you in plain language what Pi has been doing, without interrupting it. Its watchdog nudges an agent that keeps going in circles, and stops a tool call that has blocked the agent for 10 minutes and looks hung, such as a wait that can never finish. `/wut auto off` turns the watchdog off.
- **`/fast`** toggles faster OpenAI responses. **`/fast ultrafast`** requests Ultrafast on Astra or GPT-6.1 Sol for eligible accounts; compaction summaries run at Fast by default, **`/fast compaction ultrafast`** makes them Ultrafast; **`/fast status`** shows the selected tiers. See [fast mode](docs/fast-mode.md) for access and usage costs.
- Large direct Claude requests use gzip to reduce upload size. It works with or without `pi-oauth` and does not reduce token usage. See [Anthropic request gzip](packages/pi-anthropic-gzip/README.md) for scope and the `anthropic-gzip` opt-out.
- **`/paste`** keeps your next large paste fully editable instead of condensing it, **`/code`** picks a command or file path from Pi's recent replies to copy or insert, and **`/usage`** shows your usage statistics.
- **`/open`** opens a file in its Mac app (with no path, the last file Pi touched).
- **Radius**: ask Pi to publish a page as a Radius artifact, or to look something up in your Radius organization.
- Pi can **generate and edit images** with your OpenAI login, and **transcribe** audio and video files locally. **Ctrl+Alt+Z** starts and stops dictation with the local model; `/voice-settings` changes the model, language and shortcut.
- **Ctrl+Alt+Space** starts realtime voice and **`/live-voice`** changes its settings; hold **Ctrl+Alt+D** to dictate.
- **Terminal browser** shows a live website beside your conversation in cmux, Ghostty, Rex and other supported terminals. Ask Pi to open a page beside you, or run `terminal-browser open https://example.com --split right`. Pi can read and interact with the page using the upstream `terminal-browser` skill. `vibes update` installs the browser and updates Homebrew copies; installations from elsewhere stay intact.
- **Esc** cancels anything.

Ask in plain language: "What's unread in my email?", "Prep me for my 2pm call", "Process my call with [customer]", "Draft a follow-up to [person]". If Pi can't do something yet, ask it to build the tool.

Emails always need your approval: Superhuman sends ask you first and wait 60 seconds so you can undo, Front sends ask you first, and other email sends go through `send-gate`.

## Customising

Vibes is a Pi distro manager and the default source for the starter set of extensions: MCP connectors, web access, UI Harness (your logged-in Chrome and native Mac apps), the session HUD, queue steering, replies to messages sent mid-run, fast mode, contextimate, traceline, realtime voice, whimsical messages, repo-aware instructions, background subagents (pi-subagents), `/wut`, `/paste`, `/code`, `/usage`, `/open`, image generation, local speech-to-text, desktop notifications when Pi finishes, and a guard that stops git and pagers from hanging Pi. Each extension is exposed under a stable name in `extensions/`.

- **Agent instructions**: The shared guidance (`AGENTS.shared.md`) loads automatically from Vibes and updates with `vibes update`. Edit your personal `~/.pi/agent/AGENTS.md` (including any explicit overrides) in the Mac app under **Agents → Main agent**. To change the shared guidance, see [how to review it](docs/agents-review.md).
- **Choose Vibes features** in one personal file, `~/.pi/agent/vibes.json`:
  ```json
  { "features": { "whimsical": false, "cachemire": true, "meantime": true } }
  ```
  `vibes features` lists names and defaults. Omitted choices follow the default; Goals (`/goal`), Cachemire (`/cache`) and Meantime (`/pace`) default off. `codex-provider` is on by default. It replaces Pi's `openai-codex` transport with [Pi Codex Provider](docs/codex-provider.md): persistent mode (`/persistent`) and audio input (`read_audio`) on GPT-6.3 Astra, Codex V2 compaction and quota tracking. `ui-harness` is on by default and is Vibes' browser and desktop tool: [browser-use/ui-harness](https://github.com/browser-use/ui-harness) works in your logged-in Chrome through CDP and controls native macOS apps over MCP. Vibes builds the pinned Go binary and locally signed macOS helper app (installing Go with Homebrew if needed). It uses the Accessibility and Screen Recording access of the terminal you run Pi in, falling back to the helper app's own access when Pi runs without one; `/ui-harness-setup` opens System Settings and Finder to grant them. `"ui-harness": false` leaves Pi without browser and desktop tools. The earlier `browser`, `surf`, `computer-use`, `pi-computer-use` and `pi-computer-use-mcp` features are gone; old choices for them in `vibes.json` are ignored ([what changed](docs/existing-setups.md#vibes-removed-the-browser-surf-and-computer-use-tools)). Opt-ins use Vibes' installed copies. Meantime also requires `"enabled": true` in `~/.pi/agent/pi-meantime.json`; Vibes does not override extension-specific flags. Run `/reload` after editing.
- **Background compaction** (on by default): Pi prepares a summary while you keep working on Claude or Codex, so compaction does not stop you for 10 to 30 seconds. It keeps later messages and tool results. Unused summaries, about one in ten, count towards your plan. To turn it off, set `"background-compaction": false` under `features` and run `/reload`. [How it works](docs/background-compaction.md).
- **Composer predictions** (on by default): after Pi replies, press Tab to insert a suggested follow-up as an editable draft. Enter sends the draft. Typing hides the suggestion. Clear the draft, even after pressing Tab, to bring back the same suggestion without another model request. Escape, including opening the history with Escape twice, leaves the suggestion in place. If you queue messages, Pi waits for the last reply before suggesting a follow-up. Each prediction uses one extra request to your active model, even when it returns no suggestion. Pi saves the suggestion and how you responded in the [local session](docs/usage-telemetry.md#side-calls). It uses recent messages and replies, not tool results, images or reasoning. Use `/predictions off` or `/predictions on` for the current session. To turn it off across sessions, switch it off in the Mac app’s **Interface** panel or set `"composer-predictions": false` under `features` in `~/.pi/agent/vibes.json`, then run `/reload`.
- **Session names** (on by default): Pi names each session after its topic, so terminal tabs and `/resume` are easy to tell apart. It picks a name when the agent first finishes, and checks it again at the first reply after each compaction. Each check is one short request to your active model that reads the conversation from the prompt cache. A name you set with `/name` is never changed. To turn it off, set `"session-name": false` under `features` and run `/reload`.
- **Migrate old feature exclusions**: `vibes features migrate` previews; close Pi and rerun with `--apply` to back up and move exact wrapper opt-outs into `vibes.json`. Other filters, packages and deliberate forks stay untouched. See [existing setups](docs/existing-setups.md#one-personal-vibes-feature-file).
- **Low-level escape hatch**: `pi config` and native resource exclusions still work, including skills/prompts not controlled by a feature. They apply before Vibes: `true` cannot re-enable a wrapper Pi excluded. Prefer named features for ordinary opt-ins/outs, and exclusions (`!`) over positive resource lists so you still get new defaults.
- **Use Vibes for duplicates**: when Pi finds your own copy of something Vibes bundles, it starts an agent turn at startup or `/reload` that migrates it to Vibes, even if the contents differ. The agent backs up settings, keeps your edits recoverable and leaves unrelated resources alone, then checks that the Vibes copy is the one that loads.
- **Maintain your own version instead**: set its Vibes feature to `false` (or exclude the resource). Installing a separate copy is not an opt-out; the bundled copy only steps aside so nothing registers twice.
- **Swap in a different tool for the same job** (for example another subagent or HUD extension): set its Vibes feature to `false` first. Two extensions that register the same tool stop Pi from starting.
- **Sleep idle sessions** (on by default): Vibes' shell extras, which `vibes update` loads from `~/.zshrc`, put the launcher's own `pi` first on your PATH, so `pi` starts through it, and a terminal that reopens programs after a restart, such as Rex, brings sessions back through it, parked ones included. Open a new terminal after the update to pick it up. To turn it off, set `"park": false` in `~/.pi/agent/vibes.json`; new prompts then run Pi directly. A Pi session that has been idle for 60 minutes then exits to free memory and shows the session abridged and greyed instead: its name and folder, your first message, then the latest exchange (your message, the commands as Traceline draws them, and the reply), with the model and any unsent draft in the input box. The card fits itself to the pane when you resize it. Start typing to bring it back; what you type goes into its editor. Ctrl-C closes it and leaves the transcript in your scrollback. `/park` sleeps it straight away, `/park off` keeps the current session awake, and `pi --park-after 30` changes the wait. Sessions connected to Slack or Pinet never sleep on their own.

  The launcher also draws Pi's editor box as soon as you type `pi`, so you can start typing while Pi loads; your text moves into Pi's editor when Pi is ready, and the screen changes in one step without going blank. It does this in fullscreen mode only. Set `PI_PARK_PLACEHOLDER=0` to turn it off.
- **Scheduled wake-ups** (on by default): instead of running `sleep` in bash to wait, the agent calls `wake` to schedule its own wake-up: at a time, when a process exits, or when a file appears. Its turn ends, and when the wake-up is due a message starts a new turn. Wake-ups are saved in the session, so one that comes due while Pi is closed fires when you resume it, and a parked session wakes itself when one is due. `/wakes` lists them and `/wakes cancel <id>` cancels one.
- **Claude Code subscription**: Vibes bundles [pi-claude-code](https://github.com/earendil-works/pi-claude-code) and installs Claude Code if missing during updates or `/onboard`. Pi turns off Claude Code's own updater, so `vibes update` also brings an older Claude Code up to the tested minimum version (`claudeCodeMinimum` in `package.json`), the way it was installed (npm, Homebrew or Anthropic's installer); a newer one is left alone. The nightly update raises the minimum once it has checked a new release. Run `claude auth login` and check `/claude-code-status` in Pi. While this feature is on, the Vibes Claude defaults (model list and oracle) use **Claude Code Subscription (Experimental)** (`claude-code/...`) instead of `anthropic/...`; `vibes update` moves them unless you changed them yourself. Usage counts against your Claude subscription; upstream warns that billing may change. Set `"claude-code": false` in `~/.pi/agent/vibes.json` to disable the provider, skip CLI installation and updates and keep the Claude defaults on `anthropic/...`.
- **Claude artifacts**: Pi publishes, updates, reads and shares pages on claude.ai with Claude Code's own Artifact tools when Claude Code is installed and signed in to a paid Claude plan. Turn it off with `"claude-artifacts": false` in `~/.pi/agent/vibes.json`. See [Claude artifact tools](docs/claude-artifacts.md).
- **Claude Code, Codex and other agents**: Vibes puts the Vibes skills that don't need Pi, and your own skills from `~/.pi/agent/skills`, in the shared `~/.agents/skills` folder that Codex, Amp, Antigravity, OpenCode, Droid and Cursor read, links them into `~/.claude/skills` for Claude Code, and gives Claude Code UI Harness. `"agent-skills": false` turns this off. See [Vibes skills in other agents](docs/other-agents.md).
- **Amp orbs** (on by default): Vibes enables [Amp orb tools](docs/amp-orbs.md) and the `amp-orbs` skill by default, and installs the Amp CLI (not the Amp desktop app) if missing during updates or `/onboard`. Run `amp login` to sign in. Set `"amp-orbs": false` in `~/.pi/agent/vibes.json` to disable the tools, skip CLI installation and stop sharing the `amp-orbs` skill.
- **Internal meeting review** (not installed by default): reviews an internal team meeting from its transcript. It covers your own part against eight team behaviours, where the conversation got stuck, and what was left without a decision or an owner. The review stays in your session unless you ask to share it. Add the skill to `skills` in `~/.pi/agent/settings.json` and run `/reload`:
  ```json
  { "skills": ["git/github.com/tmustier/vibes/optional-skills/internal-meeting-review"] }
  ```
  It reads a transcript file or a Granola meeting.
- **iMessage** (not installed by default): reads and searches your Messages history (iMessage, SMS and RCS) on this Mac, names people from your Contacts, and drafts and sends iMessages through the Messages app (sending uses UI Harness). Reading uses the local database, so nothing leaves the Mac. Add the skill the same way and run `/reload`:
  ```json
  { "skills": ["git/github.com/tmustier/vibes/optional-skills/imessage"] }
  ```
  The app you run Pi in (your terminal) needs Full Disk Access; the skill explains how to grant it.
- **Add anything else**: `pi install` it. Vibes updates never touch your own packages. They keep the shared models, cache warming, full-screen display, compaction and subagent settings current, except any you have changed yourself.

Vibes pins Pi and the bundled packages, except one owned package: **Session HUD** (`@tmustier/pi-session-hud`) follows published npm `latest`. Its lockfile version is the snapshot CI tests; `vibes update` and actual hotfix installations refresh it inside Vibes even if Vibes itself hasn't changed. It does not need a separate Pi package entry.

## Updates

A nightly launchd job (`vibes update`) moves Pi and Vibes to the versions on `main` (including npm `latest` for Session HUD), keeps Homebrew, Node and npm current, and updates the workspace repository, if settings name one, at 4:04 AM, or when the Mac next wakes. A companion job (`vibes refresh`) checks at login and hourly (agent default, not requested), so a Mac that was switched off catches up without waiting another night. It runs one overdue update, even after weeks away, and retries failed uploads separately from installation work. Updates aren't optional: Pi installs the jobs at startup if the nightly one is missing. Offline, an update stops straight away without recording a failure, and the hourly check retries it. The log is at `~/Library/Logs/pi-update.log`. It never updates packages you installed yourself; run `pi update --extensions` when you want those updated. `vibes status` shows the last run. If your own changes in the workspace repository stop it fast-forwarding, the update still brings it up to date and keeps the uncommitted changes git can merge with upstream, staged as they were. For the rest (local commits, and edits that conflict), a Pi agent (`openai/gpt-6.1-sol:medium`, set in `scripts/vibes`) opens a PR, or drops them if they aren't worth keeping. Pi tells you which next time it starts, and a backup under `refs/vibes/resolved/` keeps them either way. Each update ends with `vibes check`, which starts Pi out of sight and reports any conflicts or load errors; run it yourself after changing your setup.

A second launchd job (`vibes hotfix-check`) looks for a hotfix every hour and does nothing when there isn't one; it refreshes the rolling Session HUD only when installing an actual hotfix. Maintainers of the repository Vibes is installed from (its `origin`) ship a hotfix with `vibes hotfix "<what it fixes>"` once CI has passed on `main`: every Mac then installs Vibes `main`, the settings and the pinned Pi within the hour and runs `vibes check`, without the rest of the nightly update. A hotfix that moves Pi to another version waits until Pi is closed. A macOS notification says what the hotfix fixes; restart Pi, or `/reload`, to use it.

## Setup inventory

When a telemetry destination is configured, `vibes update` also uploads a description of your Pi setup there each night, so whoever runs the setup can see which setups work and fix problems early. This repository configures none: nothing is uploaded until you, or the fork you install from, set one. The inventory lists your extensions, skills, prompts, tools and commands and whether each is switched on, estimates what fills the model's context, and includes the text of skills, prompts and extensions you wrote yourself. It also includes how your `AGENTS.md` differs from the shared template, and how Claude Code, Codex and their desktop apps are set up: your `CLAUDE.md` and Codex `AGENTS.md`, plugins, MCP server names and connectors ([details](docs/other-agents.md#setup-inventory)). It records which Vibes features you switched on or off. For Pi's own MCP servers it says how each starts: remote or a local program, the program or package name, and whether its settings read your shell's environment variables, never arguments or values. Credentials and email addresses are removed first. A `crypto` section records whether the Mac meets the [post-quantum baseline](docs/post-quantum.md): algorithm names and counts, never keys, hosts or repository names.

Run `vibes inventory` to see the setup inventory. `telemetryDestination` in `~/.pi/agent/settings.json` can select another GitHub repository, an HTTP receiver, or `null` for local-only collection. This repository's template sets `null`. See [telemetry destinations](docs/telemetry-destinations.md). To stop telemetry collection and uploads, add `"vibesTelemetry": false`.

## Usage telemetry

The refresh also collects aggregate usage from local Pi transcripts, including tool calls, skill loads and model usage by provider, model and effort level. Model totals include input, output and cached tokens, weighted cache-hit percentages and recorded cost estimates. Cost estimates are not subscription bills. Only aggregates are uploaded, and only to a configured destination; prompts, tool arguments, outputs and project paths stay local.

Collection catches up from its saved progress after time offline, and failed uploads retry without counting the same events twice. `vibes usage` shows the local aggregates. See [usage telemetry](docs/usage-telemetry.md) for the schema, period reports, opt-out and coverage limits.

With a destination, it also uploads daily work-shape figures for an Agent work patterns page, from Pi, Claude Code, Codex and your own Amp threads: how many prompts you sent, how long agents ran, how much of that time two or more agents ran at once, and token counts by model. These are counts, durations and histograms per UTC day, never message text, titles, paths or thread IDs. `"vibesTelemetry": false` stops this too. See [work-shape telemetry](docs/usage-telemetry.md#work-shape-telemetry).

## Papercuts

When Pi hits a small workflow snag, it records a sanitized note with `papercut`. Notes stay on your Mac unless `papercutRepo` in settings names a private GitHub repository; then they also go there as issues, with session metadata, never prompts, messages or tool output. `/papercuts-review` reviews your local notes; `/papercuts-harvest` reviews that inbox.

## Run it for a group

Vibes started as one company's setup for all its Macs, and keeps the parts that need someone to run them: shared uploads of setup inventories and usage, a papercut inbox, an hourly hotfix lane and a nightly agent that moves the pins. Here they are present but off. To run Vibes for your own group, fork this repository and switch them on in your fork:

- **Install from your fork**: replace `tmustier/vibes` with your repository in `settings.template.json` (`packages`) and in the install commands above. `vibes update` follows whatever `origin` the installed checkout has.
- **Telemetry**: set `telemetryDestination` in `settings.template.json` to a private GitHub repository or an HTTP receiver ([telemetry destinations](docs/telemetry-destinations.md)). `vibes update` then uploads the setup inventory, usage and work-shape figures each night, `vibes report` sends update-fix reports there, and the hourly `vibes refresh` retries failed uploads. Without it, all of these stay local: update-fix reports go to `~/.pi/agent/vibes-reports.md`.
- **Papercut inbox**: set `papercutRepo` to a private GitHub repository. Pi then also files each papercut there as an issue, and `/papercuts-harvest` reviews them.
- **Workspace repository**: set `workspaceRepo` to `{"repository": "owner/name", "path": "~/projects/name"}`. `/onboard` clones it and `vibes update` keeps it current, handing local work that can't fast-forward to an agent that opens a pull request.
- **Hotfixes**: maintainers of the fork run `vibes hotfix "<what it fixes>"` once CI has passed on `main`; every Mac installed from it picks the hotfix up within the hour. It tags the installed checkout's own `origin`.
- **Nightly pin updates**: [the nightly brief](docs/nightly-update.md) and [sign-in runbook](docs/pi-sign-in.md) describe the agent that moves the pins each night and proves them on a clean Mac.

Personal `telemetryDestination`, `papercutRepo` and `workspaceRepo` settings in `~/.pi/agent/settings.json` override the template. Set one to `null` to turn it off.

## Moving from a `~/projects/vibes` clone

The retired `ai.personal.pi-update` job migrates your install on its next run. To migrate now, pull this version, run `~/projects/vibes/scripts/migrate-home-install`, then `vibes update`.

A clean standalone clone moves to `~/.pi/agent/git/github.com/tmustier/vibes`, leaving a link at the old path. Otherwise Pi installs a separate checkout. Migration backs up `settings.json` and `~/.zshrc` before updating them, keeps your package filters, points the Vibes command at Pi’s checkout and replaces the old job with the update, hotfix and refresh jobs.

## Granola

If Granola's MCP connection times out despite a valid login, see the [compatibility fix](docs/granola-mcp.md).

## License

MIT; see [LICENSE](LICENSE). Bundled packages keep their own licenses, as do skills with their own `LICENSE` file, such as `skills/unslop` and `skills/google-workspace-stack`.
