# Personal Vibes

A personal [Pi](https://pi.dev) setup with bundled extensions, skills and prompts. Features include browser and desktop control through UI Harness, background subagents, voice, image generation, fast mode, context tools and Anthropic request compression. [Amp orbs](docs/amp-orbs.md) are on by default. Sign in with `amp login` to use them.

## Install on a Mac

Install Node through [nvm](https://github.com/nvm-sh/nvm), using the major version in `.node-version`. Then clone the repository, install the pinned Pi version and load the package:

```sh
mkdir -p ~/projects
git clone https://github.com/tmustier/vibes.git ~/projects/vibes
cd ~/projects/vibes
npm ci --omit=dev --ignore-scripts
npm install -g --ignore-scripts \
  --before "$(node -p 'require("./package.json").piDependencyCutoff')" \
  "@earendil-works/pi-coding-agent@$(node -p 'require("./package.json").devDependencies["@earendil-works/pi-coding-agent"]')"
pi install "$HOME/projects/vibes"
scripts/home-install-job
pi
```

Run `/onboard` in Pi. It preserves your settings and credentials, applies the initial profile in `profiles/home.vibes.json`, checks the nightly schedule and checks startup and real tool use. The setup uses the `openai-codex` login and, for Claude models, Claude Code's own login (the `anthropic` login when the `claude-code` feature is off). Connect your own accounts and keep credentials and MCP configuration outside Git.

## Choose features

Your choices live in `~/.pi/agent/vibes.json`:

```json
{ "features": { "whimsical": false, "cachemire": true } }
```

Run `vibes features` to list feature names and defaults. The initial home profile is not an overwrite policy: later choices stay yours. Dependencies remain installed when their features are off.

Goals are opt-in. Set `"goal": true` under `features` and run `/reload` to use `/goal` and `/create-goal`.

The optional [iMessage skill](optional-skills/imessage/SKILL.md) searches local Messages history and opens drafts. Add the absolute path of `optional-skills/imessage` in your clone to `skills` in `~/.pi/agent/settings.json` and run `/reload`. Reading needs Full Disk Access for your terminal. Sending through Messages uses UI Harness.

An optional skill reviews an internal team meeting from its transcript: your own part, where the conversation got stuck and what was left without a decision or an owner. To use it, add the path of `optional-skills/internal-meeting-review` in your clone to `skills` in `~/.pi/agent/settings.json` and run `/reload`. It reads a transcript file or a Granola meeting.

See [existing setups](docs/existing-setups.md), [fast mode](docs/fast-mode.md) and the package guide for [request compression](packages/pi-anthropic-gzip/README.md).

## Browser and desktop

[UI Harness](https://github.com/browser-use/ui-harness) is on by default and is the only browser and desktop tool: it works in your logged-in Chrome through CDP and controls native Mac apps. `vibes update`, or the first interactive Pi session, builds the pinned binary and a locally signed helper app, installing Go with Homebrew if needed. Run `/ui-harness-setup` to grant Accessibility and Screen Recording to the terminal you run Pi in. `"ui-harness": false` leaves Pi without browser and desktop tools. The earlier `browser`, `surf`, `computer-use`, `pi-computer-use` and `pi-computer-use-mcp` features are gone; old choices for them in `vibes.json` are ignored ([what changed](docs/existing-setups.md#vibes-removed-the-browser-surf-and-computer-use-tools)).

## Mac app

On macOS 14 or later with Apple’s Command Line Tools installed, run `bash mac/build` from the clone. Open `~/Applications/Vibes.app`. It uses the checkout linked to `~/.local/bin/vibes` or falls back to `~/projects/vibes`. Choose **Maintenance → Update now** to update Pi and Vibes without opening Terminal. The app rebuilds itself when its source changes. Quit and reopen it to use the new version. See the [Mac guide](mac/README.md) for setup and build options.

- In **Models**, add or reorder the models you cycle through with Control + P. Choose a provider, a default model and a thinking level for each model. Fable 5.2 starts at high unless you choose another level.
- In **Main agent**, [compare your instructions with the Vibes template](docs/agents-review.md), preview what Restore will change and save the sections you want. **Delegation** lets you edit agent roles. **Autonomy** controls goals, wake-ups and approval prompts.
- In **Extensions** or **Skills & Prompts**, search with Command + F and filter by source. Choose **Refresh** to see what Pi loads globally. **Interface** previews the terminal and message queues.
- Use Control + Tab to move down the sidebar and Control + Shift + Tab to move back. Run `/reload` in Pi to pick up feature changes.

## Working in Pi

- Pi can suggest a follow-up once the message queue is empty. Tab inserts an editable draft. Escape dismisses the suggestion. This uses an extra model request. Pi saves the response and whether you used the suggestion [in the local session](docs/usage-telemetry.md#side-calls). Use `/predictions off` for the session or set `"composer-predictions": false` in `features`.
- Ask Pi to wake up at a given time, when a file appears or when a process exits. Use `/wakes` to see pending requests.
- The model list now includes GPT-6.3 Astra. To keep a particular version during updates, put `"keepModels": ["gpt-6-astra"]` alongside `features` in `vibes.json`. The [Codex provider](docs/codex-provider.md) is on by default. It adds audio input and the option to start persistent mode.
- [Background compaction](docs/background-compaction.md) can prepare a summary while you work and keep later messages and tool results. Set `"background-compaction": true` to try it. Unused summaries still use quota.
- The optional [MCP broker](docs/mcp-broker.md) starts local servers on demand instead of starting a copy in every Pi process. Read the guide before moving any servers.
- [Skill sharing](docs/other-agents.md) is on by default. Updates move personal Pi skills to `~/.agents/skills`, leave links in Pi and share skills and UI Harness, once built, with Claude Code. To keep Pi skills separate, set `"agent-skills": false` before the first update.

## Claude artifacts

Ask Pi to publish a page on claude.ai, update an existing artifact, read its comments or use its shared database. The tools load when needed and require Claude Code on `PATH`, signed in with `claude auth login` to an account with artifacts enabled. Without Claude Code, the feature adds nothing.

Set `"claude-artifacts": false` in your feature choices to disable it. See [Claude artifact tools](docs/claude-artifacts.md) for details and limitations, or [existing setups](docs/existing-setups.md#claude-artifact-skill-from-an-older-vibes) if you used the old publishing skill.

## Claude Code subscription

Vibes bundles [pi-claude-code](https://github.com/earendil-works/pi-claude-code). `vibes update` and `/onboard` install Claude Code if it is missing. Run `claude auth login` and check `/claude-code-status` in Pi. While this feature is on, the Vibes Claude defaults (model list and oracle) use **Claude Code Subscription (Experimental)** (`claude-code/...`) instead of `anthropic/...`; `vibes update` moves them unless you changed them yourself. Usage counts against your Claude subscription; upstream warns that billing may change.

Set `"claude-code": false` in your feature choices to disable the provider, skip the CLI installation and keep the Claude defaults on `anthropic/...`.

## Terminal browser

[terminal-browser](https://terminal-browser.com/) shows a live website beside your conversation in cmux, Ghostty, Rex and other supported terminals. Ask Pi to open a page beside you, or run `terminal-browser open https://example.com --split right`. Pi reads and drives the page with the `terminal-browser` skill the CLI installs in `~/.agents/skills`. `vibes update` installs it with Homebrew when it is missing and upgrades Homebrew copies; an installation from elsewhere stays as it is (`terminal-browser upgrade` updates it).

## Idle parking

Parking is optional and needs the launcher as well as the extension. To enable it, add this alias to `~/.zshrc`, adjusting the path if your clone lives elsewhere:

```zsh
alias pi="$HOME/projects/vibes/scripts/pi-park"
```

Open a new terminal and run `pi --help` to check for `--park-after`. `/park` parks a session, and a keypress resumes it. `/reload` cannot add the launcher to an existing session. In fullscreen mode you can start typing into the editor while Pi loads, and the screen changes to Pi's in one step without going blank. Set `PI_PARK_PLACEHOLDER=0` to turn off this preview. If `~/.zshrc` also sources Vibes' shell extras (`source "$HOME/projects/vibes/shell/zshrc.vibes"`), they put the launcher's own `pi` first on your PATH, so a terminal that reopens programs after a restart, such as Rex, brings sessions back through it, parked ones included.

## Updates

`~/.local/bin/vibes` points to `scripts/home-vibes` in your clone. `vibes update` fast-forwards from this repository, installs dependencies, updates unchanged template settings, keeps Pi at the tested version, refreshes the model registry and runs `vibes check`. It does not merge another repository or push commits. A dirty or diverged checkout needs manual review.

The updater prepares the new checkout and dependencies in a temporary directory before swapping them into place. If a download fails, the working installation stays in place. Settings sync now checks each subagent setting and each model's thinking level separately, so changing one does not stop the others from updating.

On Mac, `vibes update` also checks for a local build at `~/Applications/Vibes.app`. It does not install the app if you only use the command line. If you are upgrading from an older updater, run `vibes update` again after it downloads this change.

Use a standalone clone for the installed copy. If an update stops because the checkout has linked worktrees, run `git worktree list` there. Save your work and use `git worktree remove <path>` only for finished worktrees. If you still need them, keep them in the development clone and install Vibes from a separate clone.

The home updater writes `~/.pi/agent/vibes-update.json` with `updater: "home"`, a success or failure result and step details, plus a personal update log. `vibes status` shows the structured result and launchd state. The update-status extension warns about failed or stale updates and recommends `vibes update`, not managed refresh. Home repairs stay local, create no central report and do not ask you to synchronize an AGENTS template.

On macOS, installation and `vibes update` schedule `ai.personal.pi-update` for 04:04 local time by default. They keep existing schedules and respect `launchctl disable "gui/$(id -u)/ai.personal.pi-update"`. To stop a loaded job as well, run `launchctl bootout "gui/$(id -u)/ai.personal.pi-update"` between updates. To resume, run `launchctl enable "gui/$(id -u)/ai.personal.pi-update"` and `vibes update`.

If you’re updating from a version without automatic scheduling, run `vibes update` again after it downloads the new script. Check the job with `vibes status`.

The home command does not run managed refresh or hotfix jobs, update other workspaces or install upload jobs. `vibes update` removes the ChatGPT for Work update job an older Vibes could schedule, and the helper it built for Pi Computer Use; see [existing setups](docs/existing-setups.md#vibes-no-longer-updates-chatgpt-for-work).

`vibes check` starts Pi in a hidden tmux session. Behaviour changes also need a real prompt and tool call. If Granola times out despite a valid login, see the [compatibility fix](docs/granola-mcp.md).

### Realtime voice

**Ctrl+Alt+Space** starts Live Voice. Use `/live-voice` to change settings and audio devices. `vibes update` imports your GipPity Control settings once. Pi receives both the voice model’s handoff and your original words. See [Realtime voice](docs/realtime-voice.md).

## Privacy

There is no default telemetry destination. Inventory and usage tools can collect local data; remote uploads require an explicitly configured destination. Inventory can include the text of your own extensions, skills and prompts. Review it before choosing a destination, and use a private repository or receiver. See [telemetry destinations](docs/telemetry-destinations.md) and [usage telemetry](docs/usage-telemetry.md). Set `"vibesTelemetry": false` in personal settings to disable collection and uploads.

Papercut notes stay local by default. Publishing this repository does not make it an inbox for private setup data or workflow notes. `/papercuts-review` reviews local notes; any remote submission is a separate, explicit action.

## License

[MIT](LICENSE). Third-party code and dependencies retain their own license terms.
