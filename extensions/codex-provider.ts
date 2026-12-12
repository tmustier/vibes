// codex-provider: opt-in Pi Codex Provider for the openai-codex models. It replaces Pi's Codex
// transport with Codex's own: persistent mode on GPT-6.3 Astra (/persistent), Codex V2 compaction,
// cached WebSocket turns, usage and quota (/codex-provider usage), and audio input. Vibes `/fast`
// stays the one speed control: lib/fast-mode.ts sets the tier on every request, which this transport
// sends unchanged. Turn on with "codex-provider": true in ~/.pi/agent/vibes.json (docs/codex-provider.md).
import { resolve } from "node:path";
import { type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { hasToolAudioHost, readLocalAudioDataUrl, withToolAudioDetails } from "@howaboua/pi-codex-wire/audio";
import { Type, type Static } from "typebox";
import { bundled } from "../lib/bundled.ts";
import { feature } from "../lib/feature.ts";

const loadProvider = bundled(import.meta.url, {
	package: "@howaboua/pi-codex-provider",
});

const READ_AUDIO = Type.Object({
	path: Type.String({ description: "Path to a WAV, MP3, M4A, WebM or Ogg file, up to 20 minutes" }),
});

/** Codex Conversion's read_audio, for setups without Conversion: the clip goes to the model as audio. */
export function registerReadAudio(pi: ExtensionAPI) {
	pi.registerTool({
		name: "read_audio",
		label: "Read audio",
		description: "Listen to a local audio file (WAV, MP3, M4A, WebM or Ogg, up to 20 minutes and 50 MiB). The model hears the recording itself, not a transcript. Needs a model that accepts audio, such as GPT-6.3 Astra.",
		promptSnippet: "Listen to a local audio file (GPT-6.3 Astra)",
		parameters: READ_AUDIO,
		async execute(_id, params: Static<typeof READ_AUDIO>, signal, _onUpdate, ctx) {
			if (!hasToolAudioHost(pi, ctx)) {
				throw new Error(`read_audio needs a model that accepts audio, such as openai-codex/gpt-6.3-astra; the current model is ${ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "none"}.`);
			}
			const path = resolve(ctx.cwd, params.path.replace(/^@/, ""));
			const audio = await readLocalAudioDataUrl(path);
			signal?.throwIfAborted();
			const seconds = audio.durationSeconds === undefined ? "" : `, ${audio.durationSeconds.toFixed(1)}s`;
			return {
				content: [{ type: "text" as const, text: `Audio: ${params.path} (${audio.mimeType}${seconds})` }],
				details: withToolAudioDetails({ path: params.path, mimeType: audio.mimeType, bytes: audio.bytes }, [{
					type: "input_audio",
					audio_url: audio.audioUrl,
					contentIndex: 1,
					...(audio.durationSeconds === undefined ? {} : { durationSeconds: audio.durationSeconds }),
					label: params.path,
				}]),
			};
		},
	});
}

type PersistentContext = Pick<ExtensionContext, "model" | "sessionManager">;

/** The provider's own test (persistent/state.js), which its package does not export. */
export function supportsPersistent(model: PersistentContext["model"]): boolean {
	return model?.id.split("/").at(-1)?.toLowerCase() === "gpt-6.3-astra"
		&& model.api === "openai-codex-responses"
		&& (model.compat as { supportsMidConvoEffort?: boolean } | undefined)?.supportsMidConvoEffort === true;
}

/** Whether `/persistent` is on, read from the session entry the provider writes when it changes. */
export function persistentSelected({ sessionManager }: PersistentContext): boolean {
	const entry = sessionManager.getBranch().findLast((item) => item.type === "custom" && item.customType === "codex-persistent");
	const data = entry?.type === "custom" ? entry.data as { protocol?: unknown; sessionId?: unknown; enabled?: unknown } | undefined : undefined;
	return data?.protocol === 1 && data.sessionId === sessionManager.getSessionId() && data.enabled === true;
}

/**
 * Persistent takes the place of the thinking level, so it sits in the session HUD's thinking
 * list on the model that supports it. Picking it or a level runs the provider's `/persistent`.
 */
export function registerPersistentMenu(pi: ExtensionAPI) {
	let latest: ExtensionContext | undefined;
	// The HUD asks on every frame; the answer only changes when the session or model does.
	let cached: { key: string; active: boolean } | undefined;
	// Without the provider's command, the text would reach the model as a message.
	const offered = (): boolean => latest !== undefined && supportsPersistent(latest.model)
		&& pi.getCommands().some(({ name, source }) => name === "persistent" && source === "extension");
	const active = (): boolean => {
		if (!latest || !offered()) return false;
		const key = `${latest.sessionManager.getSessionId()}:${latest.sessionManager.getLeafId()}`;
		if (cached?.key !== key) cached = { key, active: persistentSelected(latest) };
		return cached.active;
	};
	const run = async (state: "on" | "off") => {
		const ctx = latest;
		if (!ctx) return;
		if (!ctx.isIdle()) throw new Error("Stop the current turn before changing Persistent mode.");
		pi.sendUserMessage(`/persistent ${state}`, { expandPromptTemplates: true });
		// The command runs on a later tick. Wait for it, so a thinking level picked instead of
		// Persistent is applied after Persistent is off.
		for (let waited = 0; active() !== (state === "on"); waited += 10) {
			if (waited >= 2000) throw new Error(`Persistent did not turn ${state}.`);
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
	};
	const publish = () => pi.events.emit("pi-session-hud:chrome-menu:v1", {
		protocolVersion: 1,
		id: "codex-persistent",
		extend: "thinking",
		items: () => offered() ? [{ value: "persistent", label: "persistent", description: "Works until done (uses more quota)" }] : [],
		current: () => active() ? "persistent" : undefined,
		onSelect: () => run("on"),
		onDeselect: () => run("off"),
	});
	const remember = (_event: unknown, ctx: ExtensionContext) => {
		latest = ctx;
		publish();
	};
	pi.on("session_start", remember);
	pi.on("model_select", remember);
	pi.on("session_tree", remember);
	pi.events.on("pi-session-hud:chrome-menu-request:v1", publish);
}

export default feature(import.meta.url, async (pi) => {
	await loadProvider(pi);
	registerPersistentMenu(pi);
	pi.on("session_start", () => {
		if (!pi.getAllTools().some((tool) => tool.name === "read_audio")) registerReadAudio(pi);
	});
});
