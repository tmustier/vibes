import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { bundled } from "../lib/bundled.ts";
import { feature } from "../lib/feature.ts";

const loadVoice = bundled(import.meta.url, {
	package: "@howaboua/pi-live-voice",
	// Live Voice replaces GipPity Control, which registers the same shortcuts; running both would register them twice.
	includedIn: ["@howaboua/pi-gippity-control"],
});

// Live Voice's session types (src/providers/openai/message-types.ts), and GipPity's names for them in
// sessions that span the switch. On Codex Live it sends Pi only its task delegation model's rewrite,
// and saves the user's own words as entries the model never sees (docs/realtime-voice.md).
const DELEGATION = new Set(["codex-realtime-delegation", "gippity-realtime-delegation"]);
const USER_TRANSCRIPT = new Set(["codex-realtime-user-transcript", "gippity-realtime-user-transcript"]);
// GPT-Realtime handoffs already carry the conversation in this tag.
const TRANSCRIPT_DELTA = "<transcript_delta>";
const MAX_TRANSCRIPT_CHARS = 64 * 1024;

const escapeXml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The user's transcribed words on this branch since the previous handoff reached Pi. */
function wordsSinceLastHandoff(branch: SessionEntry[]): string[] {
	const words: string[] = [];
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i]!;
		if (entry.type === "custom_message" && DELEGATION.has(entry.customType)) break;
		if (entry.type !== "custom" || !USER_TRANSCRIPT.has(entry.customType)) continue;
		const transcript = (entry.data as { transcript?: unknown } | undefined)?.transcript;
		if (typeof transcript === "string" && transcript.trim()) words.unshift(transcript.trim());
	}
	return words;
}

export default feature(import.meta.url, async (pi) => {
	await loadVoice(pi);
	// Pi persists the delegation and gives it to the model after message_end, so the words go in here.
	pi.on("message_end", (event, ctx) => {
		const message = event.message;
		if (message.role !== "custom" || !DELEGATION.has(message.customType)) return;
		const text = typeof message.content === "string" ? message.content : message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
		if (text.includes(TRANSCRIPT_DELTA)) return;
		const words = wordsSinceLastHandoff(ctx.sessionManager.getBranch());
		if (!words.length) return;
		let spoken = words.join("\n");
		let omitted = "";
		if (spoken.length > MAX_TRANSCRIPT_CHARS) {
			spoken = spoken.slice(-MAX_TRANSCRIPT_CHARS);
			omitted = ` Earlier words are cut here; the full transcript is in the codex-realtime-user-transcript entries of ${ctx.sessionManager.getSessionFile() ?? "the session file"}.`;
		}
		const addition = `\n\n<user_voice_transcript>\nThe request above is the voice layer's rewrite. These are the user's own words since the previous voice handoff, as transcribed.${omitted} Use them for details the rewrite left out; do not redo work already done.\n${escapeXml(spoken)}\n</user_voice_transcript>`;
		const content = typeof message.content === "string"
			? message.content + addition
			: [...message.content, { type: "text" as const, text: addition }];
		return { message: { ...message, content } };
	});
});
