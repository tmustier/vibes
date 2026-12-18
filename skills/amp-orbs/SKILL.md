---
name: amp-orbs
description: Launch, brief, steer and monitor Amp orbs (Amp threads that run on Amp's machines) from Pi or the Amp CLI. Use when delegating work to an orb instead of a local worker, choosing an orb's model so it bills to the user's subscription, sending an orb a follow-up or a mid-turn steer, or checking what an orb is doing.
---

# Amp orbs

Orbs are Amp threads that run on Amp's machines, not this Mac. Prefer them to local workers when the work runs an app, tests or a browser. Each orb sets up its environment from the repository's `.agents/setup` and `AGENTS.md`.

## Launch

With the Pi tools (on by default; see [the tool docs](../../docs/amp-orbs.md)), call `create_thread` with the full brief, the absolute local `cwd` of the repository, a model ID (`provider/name`) in `mode`, and optionally `effort`. It returns the thread ID, and Pi is woken when the orb finishes, asks a question or fails.

Without them:

```bash
cd <repo>
amp -ox "$(cat brief.md)" --model <provider/name> --effort <level> --title "<title>" </dev/null
```

- Finish writing the brief file before you launch.
- Close stdin (`</dev/null`) from scripts: Amp appends piped stdin to the prompt.
- `--attach <path>` uploads a file with the message, only with `-ox`.

## Choose a model

Pass a model ID in `provider/name` form. `amp models` lists them with what each is good at, and `amp models --json` lists each model's effort levels. Without an effort, the model runs at its default. The old `low`, `medium`, `high` and `ultra` modes are deprecated; don't use them.

Use the model the user asked for. Otherwise choose one for the task that the user's subscription covers, so it bills to their plan rather than at API prices. `amp config model-providers list` shows their active connections:

- A Claude subscription covers `anthropic/` models and Claude Code.
- A ChatGPT subscription covers `openai/` models.
- A Google AI Ultra plan covers some Gemini models ([list](https://ampcode.com/docs/model-selector#use-your-google-ai-ultra-plan)), but only while an Amp app, the Amp CLI or `amp config model-providers google relay` runs on the user's device.

Pick a model the subscriptions don't cover only when the user asks for it or it is clearly the better choice for the task, and say that it bills to an API key or Amp credits. The orb's running time bills to Amp whatever the model.

Claude Code is a separate agent, for when you want Claude Code itself. It needs a linked Claude subscription. Use mode `external-agent:claude-code` and set the model in features, or it starts on Sonnet:

- Pi tool: `mode: "external-agent:claude-code"`, `features: ["model:<claude-model>"]`, `effort: "<level>"`
- CLI: `--mode external-agent:claude-code --features model:<claude-model>,effort:<level>`

Amp can silently ignore a misspelt feature. Check the model the orb actually ran: `amp threads export <id>` records it in each assistant message's `usage.model`.

## Steer and check progress

- `send_thread_message` steers the running turn or answers a question. `amp threads continue <id> -ox "<message>"` only queues behind the current turn.
- Questions marked `requiresHuman` and tool approvals are for the user to resolve in Amp.
- Status and wake-ups show only the latest assistant message, which may be a short reply after the report you need. Read the thread with `amp threads markdown <id>` before judging the result.
- Amp sometimes reports an error and then retries. Before acting on a failure, read `get_thread_status` again.
- Idle is not success. Check the work itself, then call `stop_tracking_thread`.
- Files an orb shares on ampcode.com need `amp files get <url> -o <path>`.

## Brief well

- A new orb knows nothing of this conversation. Give it the goal, the decided design, files others are editing, acceptance criteria and a deadline in absolute local time.
- Orbs act with the user's GitHub identity. Let them rebase and merge their own PRs unless someone else gates merges.
- Amp warns orbs when a message is relayed by another agent, so orbs sometimes refuse actions (like pushing, merging or editing external records) unless the initial brief makes clear what the user has already approved.
- Many orbs pushing directly to `main` at the same time can race each other on Git's non-fast-forward check (and any shared index or validation step), causing rebase/push loops; separate branches with a single merge avoid that contention.
