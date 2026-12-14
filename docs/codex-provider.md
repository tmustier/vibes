# Codex provider

[Pi Codex Provider](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/main/packages/pi-codex-provider) (`@howaboua/pi-codex-provider`) replaces Pi's `openai-codex` transport with Codex's own. Vibes bundles it as the opt-in `codex-provider` feature (`extensions/codex-provider.ts`). Turn on **Pi Codex Provider** in **Models** in the Mac app, or add this to `~/.pi/agent/vibes.json`. Then run `/reload`:

```json
{ "features": { "codex-provider": true } }
```

It only changes `openai-codex` models. Pi keeps its own tools and prompts. Persistent mode stays off until you turn it on. In the Mac app, move Astra’s thinking slider past Max to start a persistent session without changing your saved level.

## What it adds

- **Persistent mode on GPT-6.3 Astra.** `/persistent` turns it on or off; `/persistent <task>` turns it on and starts the task. Astra gets a rolling 24-hour working budget and a `sleep` tool that waits for up to 12 hours. It sends reasoning effort `disabled` in place of your thinking level, which comes back when you turn it off. It can use much more quota. Keep Pi running, and stop the turn before switching it off. Persistent pauses on other models. With the session HUD, `persistent` is also a row in the thinking list on GPT-6.3 Astra: picking it runs `/persistent on`, it replaces the thinking level on the input border, and picking a level runs `/persistent off` first. This needs a session HUD release with `onDeselect`; on an older one the row only turns Persistent on.
- **Audio input on GPT-6.3 Astra.** Vibes adds a `read_audio` tool (Codex Conversion's, when that is installed): the agent sends a WAV, MP3, M4A, WebM or Ogg file of up to 20 minutes and 50 MiB, and Astra hears the recording itself, not a transcript. On other models the tool says it needs Astra.
- **Codex V2 compaction** (`/codex-provider context`): an encrypted OpenAI checkpoint plus recent user messages, instead of or as well as Pi's readable summary. Choose **Both** before switching a session to another provider; an encrypted-only checkpoint cannot be read elsewhere.
- **Cached WebSocket turns**, **usage and quota** (`/codex-provider usage`), verbosity and cache diagnostics (`/codex-provider openai`).

## Speed

Vibes `/fast` stays the one speed control. With the provider on, it wraps the provider's stream in place, so turns, Pi compaction and Codex V2 compaction carry the `/fast` tier, and it sets `PI_CODEX_FAST` for the provider's cache prewarm requests. Leave the provider's own Fast Mode setting alone: `/fast` replaces it. See [fast-mode.md](fast-mode.md).

## Video

GPT-6.3 Astra understands video, but nothing here sends it OpenAI's `video_read` tool. The ChatGPT Codex endpoint that Pi and Codex both use rejects it (`400 Unsupported tool type: video_read`), with Pi's sign-in and with Codex CLI 0.177.3's, which also has the `api.connectors.*` scopes; it is an OpenAI API (API key) feature. Codex itself has no `video_read`: its Video Understanding plugin is an ordinary tool that returns frames and the soundtrack. Do the same in Pi: extract frames and audio with `ffmpeg`, view the frames, and `read_audio` the soundtrack. Checked 12 December 2026.

## Live check

`tests/codex_provider_acceptance.mjs <evidence dir> [pi|v2]` runs GPT-6.3 Astra at medium thinking through the provider and Vibes fast mode with your `openai-codex` login, and checks the request bodies and saved session. It uses quota, so it is not part of CI.

On 12 December 2026 (Pi 1.10.0, Pi Codex Provider 0.1.1) it passed with both compaction methods:

- `/fast` on: every turn request (WebSocket) carried `service_tier: "priority"`, and the model ran `bash`; `/fast off` sent no tier.
- `read_audio` on a clip of macOS `say` speaking "The purple elephant sings at midnight": the request carried `input_audio`, and Astra replied with that sentence.
- `/persistent on`: the next request switched effort to `disabled` with a `configuration_update` item, the rest of the turn continued that response, and the model ran `bash` and `cat`.
- `/compact` with Pi summary and with Codex V2: the compaction request carried `priority`, Fast being the default compaction speed.

`tests/fast_mode_acceptance.mjs` passed on GPT-6.1 Sol without the provider.

Not tested live: a persistent run longer than a few minutes, `sleep`, the API-key `openai` provider, and the provider alongside Codex Conversion.
