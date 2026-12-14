# Background compaction

Set `"background-compaction": true` under `features` in `~/.pi/agent/vibes.json`, then run `/reload`. To turn it off, remove the setting and reload. This does not change Pi's automatic compaction settings.

Pi keeps working with the full conversation. When a turn finishes at or above 70% of the model's compaction threshold (agent default, not requested), Vibes starts a second Pi process with an in-memory copy of the current branch. The threshold is the context window minus `reserveTokens`, including any override for that model. The copy uses the same model. It can use quota even if you never reach the threshold.

At the usual threshold, Pi uses the prepared summary if it is ready, the original history still matches and the retained messages fit. Otherwise Pi compacts as usual. Manual `/compact` and overflow recovery always use the normal path. Switching models or branches discards the copy.

This works with `claude-code`, `anthropic` and `openai-codex`. The Codex provider normally uses a readable Pi summary. If you choose Codex V2, the provider replaces all messages before the compaction entry with its encrypted checkpoint and retained input. Vibes adds the intervening turns to that input so replay includes them too. It uses the pinned provider's serializer. If that serializer is unavailable or the new messages are not supported, Pi compacts normally.

## Live check

Run `node tests/background_compaction_acceptance.mjs pi`, then repeat with `v2` and `claude`. These tests use your subscriptions. Each lowers the threshold in a scratch session, asks the model to remember a random code, then has it read another code with `bash` after preparation starts. The test removes the file and checks that Pi applied the prepared result once and the model recalled both codes. It also checks the saved Codex V2 input.

This follows [T3 Code's Pi implementation](https://github.com/pingdotgg/t3code/pull/53064) and [Anthropic's guidance on preserving later turns](https://platform.claude.com/docs/en/build-with-claude/compaction-background). It does not depend on Claude Code's own auto-compaction setting.
