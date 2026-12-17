# Realtime voice

Vibes bundles [Live Voice](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/main/packages/pi-live-voice) for realtime voice (`extensions/realtime-voice.ts`). Ctrl+Alt+Space starts a call and `/live-voice` changes its settings, which live in `~/.pi/agent/pi-live-voice.json`. Until 12 December 2026 Vibes bundled GipPity Control, which the same author retired in favour of Live Voice; the history below was measured on GipPity and still applies, because Live Voice kept its Codex Live handoff design.

## How what you say reaches Pi

The default voice model is Codex Live (`codex-live-1.1`), through your `openai-codex` login. You talk to a separate voice model, not to Pi. It answers you itself and hands a task to Pi only when it decides there is one. Its handoff text is often just your last sentence, so Live Voice gives a task delegation model the conversation since the previous handoff and asks it to rewrite that into one self-contained request.

Live Voice sends Pi only that rewrite, as GipPity did. It stopped sending the raw transcript with Codex Live handoffs on 30 October 2026. Its author's reasons, from his Discord: a transcript dumped into Pi repeats things Pi already did while you were chatting, so it can redo work, and small talk in it can derail Pi. The GPT-Realtime voice models (API key) still send the transcript alongside the task.

Live Voice saves each thing you say in the session as a `codex-realtime-user-transcript` entry (GipPity used `gippity-realtime-user-transcript`), which the model never sees. On 19 November and 7 December 2026 the rewrite left out spoken answers and a long dictated note, and the agent asked the user to repeat them although they were in the session file (tmustier/vibes #1750, #1903). So `extensions/realtime-voice.ts` appends your own words since the previous handoff to each Codex Live handoff, in a `<user_voice_transcript>` block after the rewrite, and tells the agent not to redo work already done. It covers only your words, not the voice model's replies, which keeps the repetition the author worried about small. Handoffs that already carry a `<transcript_delta>` (GPT-Realtime) are left alone. Above 64 KB it keeps the latest words and points to the session file for the rest.

## Why Vibes uses a stronger task delegation model

GipPity's default task delegation model was `openai-codex/gpt-6-luna` at `low` reasoning; Live Voice's is `default` at `low`. On 19 November 2026 a call lost about two minutes of spoken background: the user answered interview questions, then said "can you just like interact with the agent for me", and Pi received only "Please interact with the agent for me."

We replayed that call through each package's own transcript tracker and rewrite function, using Pi's model registry and a real `openai-codex` login, and counted how often the background reached Pi:

| Package | Task delegation model | Background kept |
|---|---|---|
| Codex Conversion 5.0.1 (used on the day) | `gpt-6-luna` at `low` | 5 of 13 |
| GipPity 0.0.34 | `gpt-6-luna` at `low` | 10 of 13 |
| GipPity 0.0.34 | `gpt-6.1-sol` at `medium` | 13 of 13 |

Every failure dropped the background entirely; none kept part of it. Sol also kept more of the situation, such as that it was an interview and which questions were still unanswered. It takes about 4 to 8 seconds per handoff, a second or two more than Luna.

Thomas chose `openai-codex/gpt-6.1-sol` at `medium` on 25 November 2026. `pi-live-voice.template.json` sets it, and `vibes update` applies it (`scripts/sync-settings.mjs`). A different model or reasoning level you choose stays yours. `/live-voice` changes it; you can also edit `openai.taskDelegationModel` in `~/.pi/agent/pi-live-voice.json`. Vibes leaves it alone when you use API Live (`api-live-1.1`), which picks its own.

Revisit this choice, and the transcript appended above, if Live Voice changes how it rewrites handoffs, changes its default model, renames its session entry types, or adds an option to send the transcript with Codex Live handoffs.
