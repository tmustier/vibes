# Transcript usage telemetry

`scripts/usage-telemetry` is a Python 3 standard-library collector. Nightly refresh
and catch-up scheduling call it separately from setup inventory; this script does
not install anything, schedule jobs, or launch Pi.

```sh
scripts/usage-telemetry collect
scripts/usage-telemetry send
scripts/usage-telemetry collect --inventory /path/to/raw-inventory.json
scripts/usage-report /path/to/telemetry --from 2026-10-01 --to 2026-10-14
```

The agent directory is `PI_CODING_AGENT_DIR`, otherwise `~/.pi/agent`. Both collector
commands use `<agent>/vibes-inventory.json` by default when present. `--inventory`
overrides it. Only the resource mapping is cached in local state, not inventory
text. Missing inventory is safe: built-in tools remain recognizable, known skills
under the agent and this bundle can be recognized, and unattributed extensions
are `unknown`. A new mapping reparses available history once to improve attribution.
The mapping is a current startup observation, **not proof of historical ownership**.

`collect` updates local state and prints `{"enabled":true,"periods":{...}}` JSON.
It does not query GitHub or upload. `send` collects first and uploads each dirty
month through the configured [telemetry destination](telemetry-destinations.md).
GitHub destinations use the current login unless an identity is configured. HTTP
destinations use an explicit identity and need no GitHub account. A null destination
keeps collection local. Output from `send` is human-readable connector
status, not JSON. Exit status is nonzero if authentication or any upload fails.
No telemetry-repository writes occur except when `send` is explicitly run.

`vibes-update.json` uses `ok` for installation success; individual `telemetry` and
`usage-telemetry` steps retain upload outcomes. Nightly updates and hourly refresh
can therefore record `ok: true` while returning nonzero for pending uploads.
Pi and `vibes status` also recognize older `ok: false` records with only upload
failures as **“Update succeeded; telemetry upload pending”**, not an installation
failure requiring automatic repair. The existing hourly job retries, or run
`vibes refresh` now. Retries preserve the full update's timestamp and notes;
stale-update warnings and genuine core-failure repairs remain active.

## What is stored and uploaded

Daily UTC buckets are an **agent-default, not a user rule**. The entry timestamp
sets the UTC date (message timestamp is a fallback). The upload destination is:

```text
usage/<identity>/<installation-id>/<YYYY-MM>.json
```

Each schema-1 document has `githubLogin` when using the GitHub login, or `sender`
when using an explicit identity, a random local `installationId`,
`bucket: "daily-UTC"`, and `days` keyed by `YYYY-MM-DD`. A day's fields are:

- `models`: rows grouped by `kind`, `provider`, requested `model`, `responseModel`,
  requested `thinkingLevel`, and `providerThinkingLevel`. Missing dimensions are
  explicitly `unknown`. Assistant-local metadata wins; missing model/thinking
  fields use ancestor metadata in the persisted branch (chronological metadata
  for old entries without parent links). All branches count, not just the active
  branch. Provider thinking is never inferred from requested thinking. Summaries
  and tool usage do not inherit the conversation model: it may be a different model.
- Each model row preserves recorded `input`, `output`, `cacheRead`, `cacheWrite`,
  `cacheWrite1h`, `reasoning`, `totalTokens`, cost components and `records`.
  Reasoning is already part of output; cacheWrite1h is already part of cacheWrite.
  They are **not added again**. Missing numeric fields contribute zero; these are
  recorded totals, not estimates of missing usage. Costs retain Pi's recorded
  estimates, not a recomputation with current prices or a billing statement.
- `cacheHitPercent` = sum(cacheRead) / sum(input + cacheRead + cacheWrite) × 100;
  null when that denominator is zero. Never average percentages across records.
- `tools`: attempts, results, errors, unfinished, grouped by tool/extension and
  whether the call is nested. Results/errors are assigned to the attempt's UTC
  day, even if the result arrives later. Errors are a subset of results.
- `nestedCoverage`: counts of result records with `complete`, `incomplete`, or
  `unrecorded` nested-call metadata. Only explicit `complete: false` is incomplete;
  absent metadata (including normal successful tool results) is unrecorded, not
  evidence of zero nested calls or failed instrumentation.
  `nestedCalls.calls` supplies nested names/statuses; arbitrary exec/bash strings
  are never scraped for inferred tool invocations.
- `skills`: successful recognized `read` calls to known `SKILL.md` paths, including
  structured nested reads. This means **file loaded**, not “skill followed”. A
  read attempt without a successful result does not count as a skill load.
- `extensions`: attributed tool-attempt counts. `loadedResources` separately counts
  enabled extension resources observed in each distinct inventory snapshot;
  repeated processing of the same snapshot does not add another observation.
  Resource observations are not invocation counts, and snapshots are not every
  Pi startup. Passive hooks and commands are not counted as invocations.

Uploads contain **no prompts, messages, summaries, arguments, outputs, paths,
session IDs, run IDs, or project paths**. Structured identity fields preserve bounded
readable names: letters, digits, underscores, dots, colons and hyphens, up to 128
characters, with no traversal segments. For example `web_enable`, `fetch_content`,
`mcp__linear__list_issues`, `unslop`, and `claude-fable-5-1` remain readable.
Model IDs may have one provider namespace (`anthropic/claude-fable-5-1`). Extension
sources normalize to package names (`pi-subagents`, `@scope/package`) or repository
identifiers (`github:owner/repo`), never URLs, credentials, refs, or installed paths.
Unsafe identity strings become stable bounded
`other-<hash>` labels; absent identities are `unknown`. These hashes allow grouping,
not anonymization against someone who can guess a name. The raw inventory's text
and paths are never copied into a usage upload. The configured sender identity
intentionally identifies the user. Setup inventory has its own broader data contract.

## Offline operation and duplicate accounting

State lives in `<agent>/usage-telemetry/state.sqlite3` (directory 0700, database
0600). It includes a stable installation ID, local file offsets/hashes, branch
metadata, sanitized accounting records, local resource paths/references, durable
monthly aggregates, and acknowledged upload hashes keyed by destination and identity.
Changing destination resends the available snapshots to the new receiver; it does
not delete copies at the previous receiver. SQLite transactions serialize
collectors/senders. Do not copy this state to another Mac: each installation
needs its own ID. Keep state across upgrades; deleting it loses the upload ledger
and generates a new installation ID, which can duplicate historical totals.

Collection reuses unchanged monthly aggregates. It reads child-session references
from a local index, so discovering children does not decode every historical event.
New or changed events rebuild their own months. Late tool results also rebuild the
months containing their attempts, and repeated child receipts update earlier summary
months. A change in scanned child-file presence rebuilds only the affected summary
months, including changes in whether a derived child directory has one file or several.

The first run builds the indexes from existing local accounting records. It keeps
the installation ID and upload acknowledgements, and needs no transcript reparse.
The first run can take longer than later runs. Database triggers record writes by
older collectors after a rollback. The next current collector rebuilds the indexes
before scanning. Index changes, monthly aggregates and file offsets share the
collection transaction, so an interrupted run can retry without losing work.

Discovery visits only `<agent>/sessions/` and the Vibes Pi migration roots
`<agent>/vibes-pi-1-*/sessions/`, including their nested forks. It does not discover
sessions inside installed `git`, `npm`, `extensions`, or `node_modules` trees.
The sessions root may be a symlink, and linked files are deduplicated normally;
nested directory symlinks are not recursively followed. Custom session directories outside those known roots
require explicit child `sessionFile` references. Those referenced files are read
directly; their surrounding package/project directories are not recursively scanned.
It never recursively searches projects or HOME outside the agent directory. Only
files with a Pi session header are accepted; subagent `recordType` debug mirrors
are excluded. Literal session copies and forks are deduplicated using original
entry IDs plus timestamps/type/response identity, not the new session ID or
rewritten parent link. Id-less legacy entries use content fingerprints locally;
modified id-less copies cannot always be recognized.

Unchanged files are skipped; appended complete lines are parsed incrementally.
Changed files' already-consumed prefixes are hashed before trusting the offset,
so truncation and same-size replacement trigger a reparse. Partial trailing lines
wait for a newline; malformed complete lines and entries without usable timestamps
are skipped, never interpreted as text. Previously observed usage survives file
deletion/truncation. There is no retention cap or lookback cutoff. Parsing is
incremental, but aggregate rebuilding currently visits all local accounting records.
Parser version 3 forces available in-scope transcripts to reparse for readable
names even if inventory mappings have not changed. Previously collected deleted
history remains durable. Pre-acceptance state produced by the old broad scanner
can retain fixture totals; use a fresh disposable agent directory for acceptance,
not a production-state reset (which would create a new installation ID).

Assistant, standalone `usage` (including cache warming), compaction, branch-summary
and tool-result usage remain distinct kinds. `tokensBefore` is not billed usage.
Subagent `details.results` and `details.completions[].results` summaries are counted
once per run/reference only when the referenced child session has not been read.
When that session appears, the child entries replace the summary contribution,
including inherited-history deduplication. Summary-only usage has unknown model
dimensions and belongs to the parent result's date, not inferred child dates.
Repeated receipts for the same run/result use the latest recorded summary.
Relative child references resolve against the parent transcript directory. A
`runId` can also identify `<parent-stem>/<runId>/run-<index>/session.jsonl`, or the
single scanned session in that directory. Resolution evidence is unioned across
copies of the same parent event so stale copied paths do not reintroduce usage.

Every unacknowledged/changed month is retried, however old. Successful months are
acknowledged independently; a failed month does not prevent later months being
attempted. Uploads replace a complete monthly snapshot rather than incrementing
remote counters. A crash after upload but before acknowledgement can resend the
same snapshot safely. Late tool results or newly discovered child sessions can
correct old months. The inventory connector provides its existing network retries.

### Side calls

Composer predictions, Wut, You Should Know and Traceline summaries record
their model calls in the session that started them. Pi counts each call once
through a standard `usage` entry. Its `kind` identifies the extension and task.
The provider reports input, output and cache tokens. The cost may be an
estimate rather than a charge to your account.

The next entry is a local `side-call` record. Its `parentId` links to the usage
entry. Its data includes the latest message ID when the call started
(`parentTurnId`), the model and provider, elapsed milliseconds, response text
and stop reason. The session timestamps each entry. These records do not
add messages to the main conversation. Usage telemetry counts the tokens
and costs, not the response text or the prediction outcomes.

A `side-call-outcome` entry links to the prediction by `sideCallId`. Tab means
accepted as a draft, not sent. Moving on without using a visible suggestion
means ignored. Older sessions may also record dismissed, from when Escape
dismissed a suggestion. A missing outcome does not mean
the user ignored the suggestion: the model may have returned no suggestion
or it may never have appeared.

## Cross-check against the bundled usage extension

Checked the published `pi-extensions@0.1.67` usage-extension `data.ts` and
[CHANGELOG](https://github.com/tmustier/pi-extensions/blob/4a63a2ebd3683d86597e226c7ff778ea4837dd73/usage-extension/CHANGELOG.md).
Its 0.9.5/cache-v6 parser uses **scanned child-file presence**. Exact contiguous
token/cost matching and residual subtraction belonged to 0.9.3 and were removed
in 0.9.4. This collector shares v6's header requirement, recursive child discovery,
relative/run-derived references, copied-parent resolution evidence, and preference
for scanned children (including v6's truncated-child undercount limitation).

Intentional differences:

- Deduplication uses original event identity, not v6's assistant timestamp + summed
  token fingerprint. Distinct events with equal timestamps/token sums still count.
- For recognized subagent results with child usage, only unscanned children's
  summaries count alongside scanned child work. V6 instead adds the entire canonical
  parent aggregate when *any* child is missing: children costing 1 and 2 with only
  the first scanned yield cost 4 in v6, versus 3 here. No token-vector matching of
  unrelated sessions is attempted. Parent aggregate overhead beyond the listed
  children is not recovered; canonical totals with incomplete child breakdowns
  remain a coverage gap rather than speculative residual arithmetic. Generic
  top-level tool usage without child accounting is retained normally.
- Assistant-local model/effort fields and ancestral branch metadata outrank
  chronological global metadata. Legacy entries without parent links still replay
  chronological metadata. Provider thinking and responseModel remain separate.
- Standalone native usage and auxiliary kinds remain distinct, with recorded model
  attribution where present and `unknown` otherwise, not synthetic Tools/summaries.
- Stored token fields are not v6's dashboard “Tokens” (input + output + cacheWrite).
  Recorded totalTokens and cacheRead stay available independently.

Regression fixtures cover copied history and stale parent paths, equal-token
identity collisions, nested/run-derived sessions, partial/missing/truncated
children, generic tool usage, branch effort, and cache weighting. These tests
check our stated policy rather than claiming byte-for-byte dashboard parity.

## Period queries and limits

`usage-report` reads a local telemetry checkout only. `--from` and `--to` are
inclusive UTC dates. Its JSON `users` map sums all installations and months for
each GitHub login, preserving model/effort/kind dimensions and recomputing weighted
cache rates. It sums tool/skill/extension/resource counts too. It does not fetch,
push, install, or mutate files. Unknown schemas or duplicate installation/day
documents fail rather than silently doubling totals. Empty periods return an
empty users map. Cross-installation copied transcript history cannot be deduplicated
from aggregate-only uploads; avoid copying sessions between installations used for
reporting. Weeks/months are queries over daily buckets, not separate uploads.

Historical gaps are unavoidable:

- Slash commands are not all persisted. No slash-command totals are invented.
- Old transcripts may lack usage, effort, nested metadata, skill paths or child
  references. Opaque exec content is not evidence of a tool/skill invocation.
- Async subagent artifact-only usage and custom slash-result envelopes without
  standard tool-result references are not reconstructed. An available but incomplete
  child session is preferred over its summary; unpersisted child usage is missing.
  Summaries without a usable run/reference identity cannot be reliably reconciled
  with independently discovered child files.
- Missing original history, rewritten IDs, and legacy timestamp-free records limit
  deduplication and coverage. Unmatched result-only records provide nested coverage
  but cannot invent an attempt or its date.
- Current inventory attribution can differ from the extension that owned the tool
  historically. Unknown is preferable to assigning usage from current active-branch
  state or inventing a model for summaries.

Set `"vibesTelemetry": false` in `<agent>/settings.json` to stop **both collection
and uploads** before inventory/transcript reads or state creation. Commands print
`{"enabled":false,"periods":{}}` and exit successfully. Existing local state and
already-uploaded aggregates are not deleted. Re-enabling catches up available
history, including the disabled interval; this is an opt-out from running the
collector, not a timestamp-based exclusion policy.

## Validation

Run `python3 tests/test_usage_telemetry.py` and `python3 tests/test_refresh.py`.
Fixtures follow Pi 1.2.0 session v3 and pi-subagents 0.78.0 result shapes.

### Incremental collection validation

On 14 December 2026, the accounting benchmark used a frozen copy of a local database
with about 1.54 million events. It compared the original collector at `3215590`
with the indexed monthly implementation. Each result matched the original JSON
exactly after canonical serialization.

| Accounting work | Original | Incremental |
| --- | ---: | ---: |
| Unchanged records | 28.87 seconds | 0.088 seconds |
| One addition to the current month | 22.44 seconds | 1.672 seconds |
| One addition to a new month | 21.91 seconds | 0.097 seconds |

The timings exclude transcript discovery, file reads and uploads. They are local
measurements, not a speed guarantee for the whole refresh or model responses. The
first migration and full rebuild cost extra time before later runs reuse aggregates.
No benchmark data was uploaded and the live database was opened read-only.

The collector suite has 26 tests. Regression checks verify that historical event
payloads stay undecoded during unrelated updates and that SQLite uses the month
index. Each check was also run against its preceding implementation and failed.
Fixtures cover cross-month results and receipts, child-file presence and directory
ambiguity, legacy database migration and writes, and rollback after aggregation.
The refresh and destination suites also pass.

Model acceptance used Pi 1.10.0 and `openai-codex/gpt-6.1-sol` with medium thinking
in an isolated agent directory. The prompt asked it to write and read a proof file,
run the actual local `collect` CLI twice, and assert identical enabled aggregates
containing a read attempt. Independent host checks verified the proof file,
observed tool executions, matching read counts and stable completed-session scans.
They also checked that scratch paths and proof text were absent from the output.
Live uploads and concurrent full updates were not part of acceptance.

### Earlier acceptance

Local acceptance on 14 October 2026 tested runtime revision `eb10b75` with the
managed templates in an isolated agent directory. The provider/model was
`openai-codex/gpt-6.1-sol`, with medium thinking. The prompt asked the model to
read `skills/unslop/SKILL.md` through the structured reader, write a scratch proof
file, and run the collector's actual `collect` CLI. It made 3 read calls and one
bash call. Host assertions verified the proof file, one `unslop` load, built-in
tool attribution, 5 assistant requests and exactly 43,163 recorded tokens
(10,141 fresh input, 32,768 cache read, 254 output). They also verified the cache
formula, effort labels, unchanged counters on a repeated scan and absence of test
prompt/output/path content from the aggregates. The exact prompt and event/session
records are in the local `vibes-usage-model-aqyx9lwv` scratch evidence directory.

A separate real macOS launchd check seeded 30-day-old update state. RunAtLoad
triggered one update, then a periodic tick retried a failed upload without another
update. The installer, lock and scheduler were real; installation and upload
commands used scratch fixtures. The test job was removed and its absence checked.
The collector/report suite (19 tests), scheduler suite (8 tests), type checking,
isolated Pi startup, feature startup, existing Node suites and updater integration
tests passed locally.

Live GitHub uploads, other providers, every legacy transcript shape and every
passive extension/command are not acceptance claims. Upload integration tests use
the existing inventory connector with a fake `gh`; no test usage was uploaded.
A separate local review-agent launch was unavailable because the installed older
subagents package required Chord, which Pi 1.2 does not ship. Direct code review
and runtime verification were completed without changing that installed setup.

## Work-shape telemetry

`scripts/work-shape-telemetry` uploads the daily figures behind the Agent work patterns
page: prompts, measured agent time, time with two or more agents running, run-time
histograms, switches, follow-ups, worker groups, pacing counts and token counts by model.
It runs nightly only: `vibes update` runs it after `usage-telemetry`, as the
`work-shape-telemetry` upload step, so a failure is “telemetry upload pending”, never a
failed installation. When the hourly refresh catches up a missed nightly update (the Mac
slept through the night), the step runs as part of that update. The hourly refresh never
runs it on its own, so a failed upload waits for the next night. `"vibesTelemetry": false`
stops it before any log is read or any state is created. The timing rules are the study compiler's (14 Dec 2026), ported unchanged into
`lib/work_shape/` (`reader.py`, `turns.py`, `clock.py`, `report.py`); its regression tests
are in `tests/work_shape/`.

```sh
scripts/work-shape-telemetry collect            # update local state, print the month documents
scripts/work-shape-telemetry send               # collect, upload changed months
scripts/work-shape-telemetry figures --from 2026-11-16 --to 2026-12-07
scripts/work-shape-telemetry replay  --from 2026-11-16 --to 2026-12-07   # also a one-pass reading
scripts/work-shape-report /path/to/telemetry --from 2026-11-16 --to 2026-12-07
```

### Leaving out personal work

To keep personal work out of the uploads, list it in `~/.pi/agent/work-shape-exclude.json`.
That file stays on your Mac and is never uploaded. Amp threads are matched by repository
(scheme, `.git` and letter case are ignored, and `*` works), by Amp project ID, or by thread ID
under `"threads"`. Local Pi, Claude Code and Codex logs are matched by path glob, with the same
syntax as `--select`. Workers, subagents and Amp threads started by excluded work are dropped
too. Months already sent are recomputed and sent again without that work. A file that does not
parse stops collection and upload until you fix it.

```json
{"amp": {"repositories": ["github.com/tmustier/pangram-bounty", "github.com/tmustier/how-i-ai",
                          "github.com/tmustier/pi-durable-host", "github.com/tmustier/pi-for-excel",
                          "ampcode.com/@acme/ctf-practice"],
         "projects": ["d999c4cf-40cb-45b7-9bb9-801e5f852452", "9462b2cd-4fc4-48b7-bd66-442bb2b0c568"]},
 "logs": ["*/--Users-me-personal--/*"]}
```

The local Amp cache keeps each thread's project and repository URLs for this. A cache written
before 16 Dec 2026 lacks them. When the list names repositories or projects, those threads are
exported once more, newest first, with 25 extra minutes per nightly run (agent-default). Until a
thread is exported again it counts as excluded, and Amp coverage says `partial`.

### Replay selection

`figures` and `replay` take `--select FILE`, a local JSON file that chooses which logs they
read, for example to compare with a study that left some sessions out. It is read only by
those two commands: it is never uploaded and never changes local state or what `send`
uploads. With a selection, `daily` is a fresh in-memory daily reading of just the selected
logs (stored records cover every log), and `replay` also gives its one-pass reading of them.

```json
{
  "include": ["/Users/me/.pi/agent/sessions/*"],
  "exclude": ["*/--Users-me-personal--/*", "amp:T-0123abcd-*"],
  "startLine": {"*/2026-11-20T09-00-00-000Z_*.jsonl": 412}
}
```

All three keys are optional. Globs match a log's full path with `fnmatch` (`*` also
matches `/`; `~` is expanded); an Amp thread matches as `amp:<thread ID>`. With `include`,
only matching logs are read; `exclude` then drops logs, and a dropped Pi log is not read as
launch evidence either. `startLine` reads a `.jsonl` log from line N (counting from 1),
keeping line 1 when it is the session header (`session` in Pi, `session_meta` in Codex), so
session IDs and worker links stay the same. The output's `selection` block counts excluded
and trimmed logs and lists patterns that matched nothing.

### Sources and history

| Source | Read from | Coverage when absent |
| --- | --- | --- |
| Pi | `<agent>/sessions/`, `<agent>/vibes-pi-1-*/sessions/` | `missing` |
| Claude Code | `$CLAUDE_CONFIG_DIR` or `~/.claude`, `projects/` | `missing` |
| Codex | `$CODEX_HOME` or `~/.codex`, `sessions/` and `archived_sessions/` (`.zst` needs Python 3.14) | `missing` |
| Amp | the signed-in `amp` CLI: the person's own threads, cloud orb threads included | `missing` |

Local logs are backfilled as far as they go. Amp is read from 15 Sep 2026 (agent-default);
earlier days say `notCollected` for Amp. Amp threads are discovered with `amp threads list
--include-archived` at two page sizes, plus day-by-day `author:me` searches. The second page
size is skipped when the first finds the same number of threads as last time and none
changed. Searches run once per UTC day, newest day first, covering the days since two before
the last completed round. Search can wait a long time for capacity: on 15 Dec one query took
15 s to 45 s and some failed with 429. So a run searches for at most 5 minutes
(agent-default), and an unfinished round continues on the next run, always searching the last
three days again. A first round covers every day since 15 Sep, so it can take several nights.
Amp says `partial` until the round finishes. Search found 5 of 285 threads that list missed. The owner is the creator of the first exported thread found by
`author:me`; threads with another creator are skipped. A root thread whose opening has no
launch, plugin, schedule or other-user metadata counts as the person's own conversation;
workers, jobs and Pi-launched threads are decided by the study's rules first. Whatever days
are computed, the Pi logs active on the day an Amp thread began (or the day before) are read
as launch evidence for it, so a thread Pi started weeks earlier stays Pi's worker. Exports are
slimmed before they are cached (`<agent>/usage-telemetry/work-shape/amp/`): roles, times,
launch metadata, tool ids and names, and word-count placeholders, no text. Only threads whose
`updated` time changed are exported again, newest first. The time compared is `threads list`'s
`updated` whenever the thread is listed: `threads search` reports a later `updatedAt` for the
same thread, and after the first run it only covers recent days, so mixing the two made every
older thread look changed on the next run. A run spends at most 5 minutes
exporting (agent-default), so a nightly run stays light while a first backfill catches up;
the rest waits for the next night and those days say `partial` meanwhile. A thread whose
export fails is retried the next UTC day, not every run. The timings report `ampListSeconds`,
`ampListPasses`, `ampSearchSeconds`, `ampExports`, `ampFailed`, `ampPending` (threads still to
export), `excludedAmp` and `excludedLogs`.

Missing is not zero: a day with `"amp": "missing"` has no Amp figures, not zero Amp work.

### Incremental recomputation

State is `<agent>/usage-telemetry/work-shape/state.sqlite3` (0700/0600). Like
`usage-telemetry`, it keeps file stamps, consumed offsets and a prefix hash, so an unchanged
log is skipped and an appended one is read from its offset. Each file records the UTC days
its lines mention. New lines mark their days dirty, plus the day before (a turn can cross
midnight). Only dirty days are recomputed, by reading every log that touches them (and one
day either side) in runs of up to 31 days. A change to any file in `lib/work_shape/` changes
`compilerVersion` and recomputes every day once.

Measures that look back across days (“a chat used on an earlier day”) are stored by the
number of days since the thread was last active, so any range can resolve them. When a
thread's active days change, the next two days that thread was used are recomputed too.
Local thread keys are one-way digests kept only in state.

A deleted log (Claude Code removes transcripts after 30 days by default) keeps the days it
already contributed: those days are frozen, even across compiler changes. The exclude list
overrides this: a frozen day that excluded work touched is recomputed, and loses what deleted
logs gave it. Do not delete the
state: that loses the frozen days and creates a new installation ID.

### Upload format

One document per installation and UTC month, `shape/<identity>/<installation-id>/<YYYY-MM>.json`,
through the same [telemetry destination](telemetry-destinations.md) as usage. It is a sibling
of `usage/` so neither collector's dirty-month and acknowledgement logic changes. Every month
from the first collected day to today is sent, including empty days (they carry coverage).

```json
{"schema": "work-shape/1", "compilerVersion": "3f2a…", "installationId": "…", "bucket": "daily-UTC",
 "githubLogin": "someone",
 "bins": {"seconds": [0, 1.0, 1.122, …], "words": [0, 1, …], "reportSeconds": [0, 5, …], "reportWords": [0, 5, …]},
 "days": {"2026-11-16": { … day record … }}}
```

Histograms are objects from a bin index (as a string) to a count. `bins.seconds` has
[0, 1) then 20 log-spaced bins per decade from 1 s to 10⁶ s (agent-default); `bins.words`
counts every integer to 8, then four bins per doubling. Bin *i* holds values in
[edge *i*, edge *i*+1). `reportSeconds`/`reportWords` are the study's own bands used by the
table fields. Seconds are rounded to milliseconds. A **gap** key is the number of UTC days
since the thread's previous active day, `"0"` for the same day, or `"-"` for never.

A day record holds:

- `coverage`: `{pi, claude, codex, amp}`, each `read`, `partial` (unreadable files or Amp
  exports pending), `missing` or `notCollected`.
- `sources`: per source and `all`: `prompts`, `timed`, `seconds` (main-agent seconds of
  timed prompts), `requestTimed`, `requestSeconds` (with linked workers), `duration` and
  `request` histograms, `linked` (workers linked to requests), `links`/`linksKnown`,
  `tools`/`toolsKnown`, `busy` (another main agent running at the prompt), `otherBusy`
  (any other agent), `threadDays` (`"g:g2"` → threads first used that day, by their last
  two gaps), `returns` (gap → prompts), `words` (gap → word histogram).
- `clocks`: views `default` (all agents), `main` (main agents), `automation` and
  `automationMain` (adding known automations: wake-ups, worker notifications, scheduled
  jobs), and each with `WithoutAmp`. `default` and `automation` also break down by source.
  Each clock is a sum over the day: `total` (seconds with at least one agent; each instant
  once), `work` (agent-seconds), `agents[5]` (seconds with 1, 2, 3, 4, 5+ agents),
  `threads[5]`, `busiest[5]`, `within`, `across`, `both`, `split` (`"2"`, `"3"`, `"5"` →
  study split) and `peak` (a maximum). Intervals are cut at UTC midnight, so days add up.
- `models`: per source and model label: `n`, `timed`, `seconds`, `duration`, `tools`,
  `observed`, `busy`; `modelEmpty`, `modelMissing`.
- `shapes`: `attributed`, `triples`, `switches` (`today`, `earlier` by gap, `live`,
  `liveReturn`, `untimed`), `background`, `forks`, `delays` and `forkSeconds` histograms,
  `overlap` (`"0"|"60"|"300"|"600"` → `[pairs, seconds, cleanPairs, cleanSeconds]`),
  `overlapBands` (study bands), `windows`, `moves`, `movesEarlier` (by gap), `size` (gap →
  `"wordBand,secondsBand"` → count), `forkBands`, `followUps` (`n`, `gap` and `delay`
  histograms for follow-ups within the day). A pair of overlapping requests belongs to the
  day of its first shared second.
- `workers` (timed worker streams by kind), `ampTimed`, `automationTimed`, `automationAmpTimed`,
  counted on the day each stream starts.
- `ampUnresolved`: the person's own Amp threads active that day that the study's rules could
  not place as a main conversation, worker or job, so they add no prompts or time. Most are
  threads a plugin started (for example Pi's `create_thread`) whose launching log is on
  another Mac. A count of thread-days, never IDs.
- `usage`: Claude Code, Codex and Amp tokens by source and model: `records`, `input`,
  `output`, `cacheRead`, `cacheWrite`, `reasoning`, `totalTokens`. Claude Code's repeated
  content blocks count once per message ID; Codex's repeated `token_count` notices once per
  running total. Pi tokens and costs stay in `usage/`.

### Privacy

Only counts, seconds and histograms per UTC day leave the Mac. Model labels are bounded
readable names (other values become `other`). No message text, titles, session or thread
IDs, user IDs, paths or per-prompt timelines are uploaded. `tests/test_work_shape_telemetry.py`
plants a private canary in every source (text, IDs, paths, titles, the Amp owner) and fails if
it appears in the uploads or in the local Amp cache. It also checks that excluded work, and
everything it started, leaves the uploads exactly as if it had never existed, and that neither
the exclude list nor what it names appears in them. `tests/test_inventory.py` checks that the
setup inventory does not read the exclude list.

### Period report

`scripts/work-shape-report` reads `shape/` from a local checkout only and prints
`{"schema": "work-shape-report/1", "from", "to", "bucket", "users": {login: summary}}`. It
fails on unknown schemas or a repeated installation/day. Each summary follows the study's
`summarize()` shape (`sources`, `counts`, `distributions`, `shapes`, `timing`, `models`) plus:

- `figures`: `measuredHours`, `overlapShare` (percent of measured time with 2+ agents),
  `withoutAmpShare`, `withoutAmpHours`, `automationHours`, `automationShare`, `mainShare`,
  `bySource` hours and shares, and `ampUnresolvedThreadDays`.
- `coverage`: source → state → the dates in that state.
- `installations`, `compilerVersions`, `notes`.

Several installations add up day by day. Amp is cloud history that each signed-in Mac sees,
so on a day where more than one installation has Amp, only the one with the most Amp is kept
and the others lose Amp and their `shapes` that day (note `ampFromOneInstallation`). Agent
time on two Macs at once adds in `total` and is not counted as overlap.

Daily records cannot rebuild everything a one-pass reading does. These fields are `null`:
`counts.single`, `topThree`, `delegated`, `observableThreads`, `distributions.depth`,
`worker`, `thread`, `timing.workers.*[1]`, and the pace and journey tables (`pace`,
`requestPace`, `checks`, `journeys`). Percentiles come from the log bins, so they are within
one bin (about 12%) of the exact value. Forward looks (next prompt in a thread, returns after
a fork) stay within the UTC day.

### Measured run times

Measured on 15 Dec 2026 in an Amp orb (Linux, Python 3.13) against the owner's real Amp
account, which has 3,633 of their threads updated since 15 Sep 2026. That orb had no Pi,
Claude Code or Codex logs, so these numbers are Amp only.

| Run | Time |
| --- | ---: |
| First backfill: discovery, 3,137 exports (the budget was then 15 minutes), 85 days computed | 15 min 33 s |
| Second run: the remaining 495 exports, every day recomputed after a compiler change | 1 min 4 s |
| Nightly or hourly run with nothing new (list, search, 2 changed threads) | 19 s to 29 s |
| Full recompute of every day, no exports | 42 s |

Before the overlap step was rewritten, a full recompute took 149 s. It had rescanned every
pair of active requests in every timeline segment. Each Amp export is slimmed before it is
cached, so the cache held 205 MB for 3,633 threads (the largest was 3.7 MB with 11,453
messages), and `state.sqlite3` held 94 MB. The daily records gave exactly the same headline
figures as `replay`'s one-pass reading on that account: 71.34 h measured, 54.92% with two or
more agents, and 95.10 h and 48.64% with automations.

### Artifact database

The page cannot read GitHub, so `send` also writes each month into the artifact's shared
database as the person, through Claude Code's `ArtifactData` tool (`claude mcp serve` with
`CLAUDE_CODE_ARTIFACT=1`, using their claude.ai login). Controlled by `workShapeArtifact`:
personal `settings.json` first, then `settings.template.json` (`null` in this distribution, so
nothing is written until a personal setting names a page).

```json
"workShapeArtifact": {"url": "https://claude.ai/artifact/<artifact id>", "collection": "shapes"}
```

With a `{self}` prefix collection like `shapes`, `send` resolves the caller's claude.ai user ID
via `data/users/me`, writes each installation and month to
`shapes/<uid>/months/shape-<YYYY-MM>-<installation-id>` (`{schema, month, installationId, login,
compilerVersion, bodyEncoding: "gzip+base64", body}` — compressed so large months stay well
under the 256 KiB per-document cap, refused above 220 KiB), and updates the index document at
`shapes/<uid>` (`{schema, login, months, updatedAt}`) so the page discovers every contributor.
Changed documents are rewritten pinned to the version they read. Without Claude Code or a
claude.ai login the write is skipped and recorded (`artifactStatus: noClaudeLogin`), not retried
as a failure. The page combines a person's installations the way `work-shape-report` does.
