# Background compaction

On by default from 18 December 2026. To turn it off, set `"background-compaction": false` under `features` in `~/.pi/agent/vibes.json`, then run `/reload`. This does not change Pi's automatic compaction settings.

Pi keeps working with the full conversation. When a turn finishes at or above 85% of the model's compaction threshold, the point where Claude Code starts its own background summary (see [Start point](#start-point)), Vibes starts a second Pi process with an in-memory copy of the part of the current branch still in use: the last compaction, the messages it kept and everything since. The threshold is the context window minus `reserveTokens`, including any override for that model. The copy uses the same model. It can use quota even if you never reach the threshold.

You keep working while it is prepared; messages sent after the copy was taken are kept after the summary. At the usual threshold, and on a `/compact` without instructions (as Claude Code does), Pi uses the prepared summary if the original history still matches and the later messages fit. If the summary is still being prepared, Pi waits for it: it started earlier, so this is never slower than compacting afresh, and cancelling the compaction stops it. Otherwise Pi compacts as usual. `/compact` with instructions and overflow recovery always use the normal path. Switching models or branches discards the copy, and so does editing the conversation, except when Pi removes something added after the copy, as it does with a failed reply before retrying.

Pi itself only compacts at the threshold once a run has finished, before the next message is sent, so the wait this removes is felt when you reply, or a queued message, wake-up or subagent result starts the next run, before an ordinary compaction would finish. In Thomas Mustier's sessions from 1 to 18 December, ordinary compactions took a median of 25 seconds, and for about one compaction in eight (20 of 151) the next message was sent within 3 seconds of it ending, which suggests it was waiting. Most of those compactions were triggered by `@pinet/model-aware-compaction`, which compacts at the same point as Pi.

This works with `claude-code`, `anthropic` and `openai-codex`. The Codex provider normally uses a readable Pi summary. If you choose Codex V2, the provider replaces all messages before the compaction entry with its encrypted checkpoint and retained input. Vibes adds the intervening turns to that input so replay includes them too. It uses the pinned provider's serializer. If that serializer is unavailable or the new messages are not supported, Pi compacts normally.

## What it records

Every automatic compaction on a supported model, and every `/compact` while a summary was prepared or being prepared,
leaves a `background-compaction` entry in the session with its outcome (`trigger: "manual"` for `/compact`):

- `used`: Pi used the prepared summary. The compaction entry's `details.backgroundCompaction` says how long
  preparing it took (`preparedMs`) and how many entries came after it (`laterEntries`).
- `unused`, with a `reason`: settings or model changed, history changed, later turns do not fit, the Codex V2 input
  could not be extended, the compaction had its own instructions, or another extension wrote the summary.
- `not-ready`: the compaction was cancelled while it waited for the summary.
- `failed`: preparing it failed; `reason` has the error.
- `no-copy`: nothing was prepared, usually because one turn went from below 85% straight past the threshold.

A prepared summary Pi did not use was still paid for. Its usage is recorded with `pi.appendUsage` as
`background_compaction_unused`, with the reason as its `note`, including when a model or branch change, overflow
recovery or a failed compaction discards it, so `/session` and the footer's cost include it. Usage telemetry counts compactions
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
- In Thomas Mustier's sessions from 8 to 18 December, 4 of the 73 context windows that passed 85% of the threshold
  never compacted (9 of 83 at the earlier 70% start), so about one prepared summary in twenty would be unused. Team
  compactions cost about $125 a month at API prices in usage telemetry, so the extra is roughly a twentieth of that,
  against subscription quota.
- On that Mac, `@pinet/model-aware-compaction` replaced every prepared summary, which is why the other-extension rule
  above exists. No one else's inventory showed a compaction extension.

To check it is earning its keep, compare `background_compaction` with `background_compaction_unused` and
`compaction` in usage telemetry: a high unused share, or many plain compactions on Claude and Codex, means it is
costing more than it saves.

## Start point

Vibes starts at 85% of Pi's threshold because Claude Code does. On 18 December 2026 Claude Code 2.1.352 (Opus 5.5,
default settings, interactive) logged `precomputed compact: started` at 323,899 tokens with its usual 380,000-token
compaction point (a 400,000 window less 20,000), having not started at 318,916. With `autoCompactWindow` set to
300,000 (compaction at 280,000) it started at 238,886, having not started at 233,904. Both are 85% of the compaction
point. Its binary names the setting `precomputeBufferFraction` and can take it from remote configuration, so a later
version may move it. Claude Code also checks during a turn; Pi's `turn_end` fires after each model response, which is
about as often. Print mode (`claude -p`) never started one. Its summaries were ready in about 8 seconds.

To measure it again, run Claude Code interactively with `--debug-file`, `--setting-sources project` (so personal
compaction settings do not apply), grow the conversation by reading large files, and note the token count in the
`precomputed compact: started` line.

## Live check

Run `node tests/background_compaction_acceptance.mjs pi`, then repeat with `v2` and `claude`. These tests use your subscriptions. Each lowers the threshold in a scratch session, asks the model to remember a random code, then has it read another code with `bash` after preparation starts. The test removes the file and checks that Pi applied the prepared result once and the model recalled both codes. It also checks the saved Codex V2 input.

This follows [T3 Code's Pi implementation](https://github.com/pingdotgg/t3code/pull/53064) and [Anthropic's guidance on preserving later turns](https://platform.claude.com/docs/en/build-with-claude/compaction-background). It does not depend on Claude Code's own auto-compaction setting.
