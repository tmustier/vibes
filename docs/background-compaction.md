# Background compaction

On by default from 18 December 2026. To turn it off, set `"background-compaction": false` under `features` in `~/.pi/agent/vibes.json`, then run `/reload`. This does not change Pi's automatic compaction settings.

Pi keeps working with the full conversation. When a turn finishes at or above 70% of the model's compaction threshold (agent default, not requested), Vibes starts a second Pi process with an in-memory copy of the current branch. The threshold is the context window minus `reserveTokens`, including any override for that model. The copy uses the same model. It can use quota even if you never reach the threshold.

At the usual threshold, Pi uses the prepared summary if it is ready, the original history still matches and the retained messages fit. Otherwise Pi compacts as usual. Manual `/compact` and overflow recovery always use the normal path. Switching models or branches discards the copy.

This works with `claude-code`, `anthropic` and `openai-codex`. The Codex provider normally uses a readable Pi summary. If you choose Codex V2, the provider replaces all messages before the compaction entry with its encrypted checkpoint and retained input. Vibes adds the intervening turns to that input so replay includes them too. It uses the pinned provider's serializer. If that serializer is unavailable or the new messages are not supported, Pi compacts normally.

## What it records

Every automatic compaction on a supported model leaves a `background-compaction` entry in the session with its
outcome:

- `used`: Pi used the prepared summary. The compaction entry's `details.backgroundCompaction` says how long
  preparing it took (`preparedMs`) and how many entries came after it (`laterEntries`).
- `unused`, with a `reason`: settings or model changed, history changed, later turns do not fit, the Codex V2 input
  could not be extended, or another extension wrote the summary.
- `not-ready`: the window reached the threshold before the summary was ready.
- `failed`: preparing it failed.
- `no-copy`: nothing was prepared, usually because one turn went from below 70% straight past the threshold.

A prepared summary Pi did not use was still paid for. Its usage is recorded with `pi.appendUsage` as
`background_compaction_unused`, so `/session` and the footer's cost include it. Usage telemetry counts compactions
that used a prepared summary as `background_compaction` and the unused ones as `background_compaction_unused`, so the
two can be compared across the team.

## Other compaction extensions

Pi keeps the last summary an extension returns. An extension that always writes its own summary at compaction time,
such as `@pinet/model-aware-compaction`, replaces the prepared one, and the session records `unused` with "another
extension wrote the summary". After that first time, Vibes prepares no more summaries in that Pi process. To avoid
even that one, turn background compaction off.

## Evidence for the default (18 December 2026)

- The live check below passed on Codex with Pi summaries, Codex V2 and Claude Code (Opus 5.5). Pi swapped in the
  prepared summary in 1 to 5 ms; preparing it took 3.5 to 7 seconds in the test, and real compactions take 10 to 30
  seconds, which is the wait it removes.
- In Thomas Mustier's sessions from 8 to 18 December, 9 of 92 context windows passed 70% of the threshold without
  reaching it, so about one prepared summary in ten would be unused. Team compactions cost about $125 a month at API
  prices in usage telemetry, so the extra is roughly a tenth of that, against subscription quota.
- On that Mac, `@pinet/model-aware-compaction` replaced every prepared summary, which is why the other-extension rule
  above exists. No one else's inventory showed a compaction extension.

To check it is earning its keep, compare `background_compaction` with `background_compaction_unused` and
`compaction` in usage telemetry: a high unused share, or many plain compactions on Claude and Codex, means it is
costing more than it saves.

## Live check

Run `node tests/background_compaction_acceptance.mjs pi`, then repeat with `v2` and `claude`. These tests use your subscriptions. Each lowers the threshold in a scratch session, asks the model to remember a random code, then has it read another code with `bash` after preparation starts. The test removes the file and checks that Pi applied the prepared result once and the model recalled both codes. It also checks the saved Codex V2 input.

This follows [T3 Code's Pi implementation](https://github.com/pingdotgg/t3code/pull/53064) and [Anthropic's guidance on preserving later turns](https://platform.claude.com/docs/en/build-with-claude/compaction-background). It does not depend on Claude Code's own auto-compaction setting.
