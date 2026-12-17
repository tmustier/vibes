// Run with `npx --no-install jiti tests/test_realtime_voice_transcript.mjs`.
// A real Pi session loads the realtime-voice wrapper. Live Voice's own session-message code then records
// the user's words and hands Pi a Codex Live rewrite, as a call does; the model must see both.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
// Live Voice exports no path to this module, so the test loads its file.
import { CodexVoiceSessionMessages } from "../node_modules/@howaboua/pi-live-voice/src/providers/openai/session-messages.js";

const agentDir = mkdtempSync(join(tmpdir(), "vibes-voice-transcript-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
const { default: realtimeVoice } = await import("../extensions/realtime-voice.ts");

const text = (message) => typeof message.content === "string" ? message.content : message.content.map((part) => part.text ?? "").join("");

try {
	const faux = fauxProvider();
	const sent = [];
	const reply = (context) => { sent.push(context.messages.map(text).join("\n---\n")); return fauxAssistantMessage("ok"); };
	faux.setResponses([reply, reply, reply, reply]);
	const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false });
	modelRuntime.registerNativeProvider(faux.provider);
	const settingsManager = SettingsManager.inMemory();
	let voice;
	let append;
	const resourceLoader = new DefaultResourceLoader({
		cwd: agentDir, agentDir, settingsManager, noExtensions: true, noContextFiles: true,
		extensionFactories: [realtimeVoice, (pi) => {
			voice = new CodexVoiceSessionMessages(pi, { canDelegate: () => true, onDelegation: () => {}, onDelegationFailed: () => {}, onDeliveryUnavailable: () => {}, onWorking: () => {} });
			append = (customType, data) => pi.appendEntry(customType, data);
			pi.on("session_start", (_event, ctx) => voice.setContext(ctx));
		}],
	});
	await resourceLoader.reload();
	assert.deepEqual(resourceLoader.getExtensions().errors, [], "realtime voice must load");
	const { session } = await createAgentSession({ cwd: agentDir, agentDir, modelRuntime, model: faux.getModel(), resourceLoader, sessionManager: SessionManager.inMemory(agentDir), settingsManager });
	await session.bindExtensions({});
	const settle = () => new Promise((resolve) => { const stop = session.subscribe((event) => { if (event.type === "agent_end") { stop(); resolve(); } }); });

	// First handoff: two spoken answers, then a rewrite that dropped them.
	voice.userTranscript("I grew up in London, New York and Istanbul.");
	voice.userTranscript("My people are Masha & my school friends <the old crew>.");
	let done = settle();
	voice.voiceTurn({ input: "Please interact with the agent for me.", delegationId: "d1" }, true);
	await done;
	assert.match(sent[0], /Please interact with the agent for me\./);
	assert.match(sent[0], /<user_voice_transcript>/);
	assert.match(sent[0], /I grew up in London, New York and Istanbul\.\nMy people are Masha &amp; my school friends &lt;the old crew&gt;\./);

	// Second handoff: only the words since the first one.
	voice.userTranscript("The deck's third slide needs the revenue chart moved up.");
	done = settle();
	voice.voiceTurn({ input: "Fix the deck.", delegationId: "d2" }, true);
	await done;
	const second = sent[1].slice(sent[1].lastIndexOf("Fix the deck."));
	assert.match(second, /third slide needs the revenue chart moved up/);
	assert.doesNotMatch(second, /Istanbul/, "Words from an earlier handoff are repeated");

	// GPT-Realtime handoffs already carry <transcript_delta>; leave them alone.
	voice.userTranscript("Spoken on GPT-Realtime.");
	done = settle();
	voice.voiceTurn({ input: "Check the build.", transcriptDelta: "user: Spoken on GPT-Realtime.", delegationId: "d3" }, true);
	await done;
	assert.doesNotMatch(sent[2].slice(sent[2].lastIndexOf("Check the build.")), /user_voice_transcript/);

	// The transcript is kept in the saved delegation, so it survives a resume.
	const saved = session.sessionManager.getEntries().filter((entry) => entry.type === "custom_message" && entry.customType === "codex-realtime-delegation");
	assert.equal(saved.length, 3);
	assert.match(text(saved[0]), /Istanbul/);

	// A session that spans the switch from GipPity Control: its words, saved under GipPity's entry
	// type after its last handoff, still reach the next Live Voice handoff.
	append("gippity-realtime-user-transcript", { transcript: "Said before the update." });
	voice.userTranscript("Said after it.");
	done = settle();
	voice.voiceTurn({ input: "Carry on.", delegationId: "d4" }, true);
	await done;
	assert.match(sent[3].slice(sent[3].lastIndexOf("Carry on.")), /Said before the update\.\nSaid after it\./);
	console.log("Realtime voice user transcript reaches the agent: ok");
} finally { rmSync(agentDir, { recursive: true, force: true }); }
