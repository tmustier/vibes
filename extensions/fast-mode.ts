import { feature } from "../lib/feature.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { streamSimple } from "@earendil-works/pi-ai/compat";
import type { Api, Model, Provider, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { DEFAULT_COMPACTION_MODE, FAST_MODES, faster, fastOption, fastOptionUpTo, fastOptions, type FastMode, type FastOption } from "../lib/fast-mode.ts";

const menuEvent = "pi-session-hud:chrome-menu:v1";
const isMode = (value: unknown): value is FastMode => value === "off" || value === "fast" || value === "ultrafast";
const speedLabel = "vibes.speed";
const WRAPPED = Symbol.for("vibes.fastMode.codexProviderStream");
const isCodexCompaction = (payload: object) => "input" in payload && Array.isArray(payload.input)
	&& payload.input.some((item: unknown) => !!item && typeof item === "object" && "type" in item && item.type === "compaction_trigger");
type SimpleStream = (model: Model<Api>, context: never, options?: SimpleStreamOptions) => ReturnType<typeof streamSimple>;
type SentSpeed = { provider: string; model: string; speed: "standard" | "fast" | "ultrafast" };
const describe = (option: FastOption | undefined) => option?.patch ? Object.entries(option.patch).map(([key, value]) => `${key}=${value}`).join("; ") : "inactive";

export function fastMode(pi: ExtensionAPI, stream = streamSimple) {
	let mode: FastMode = "off";
	let compaction: FastMode | undefined; // Unset means `DEFAULT_COMPACTION_MODE`.
	let compacting: { sent?: SentSpeed } | undefined;
	let active = true;
	let lastTurn: SentSpeed | undefined;
	// Compaction never runs slower than the turns: a faster `/fast` raises it, and a model
	// without the requested speed gets the fastest one it has.
	const compactionSpeed = (model: { api: string; id: string } | undefined) => fastOptionUpTo(model, faster(compaction ?? DEFAULT_COMPACTION_MODE, mode));
	const speed = (model: { api: string; id: string } | undefined) => (compacting ? compactionSpeed(model) : fastOption(model, mode));
	/**
	 * Every request through `next` gets the speed for its model, after every payload hook. `strip` also
	 * removes a tier someone else set, for Pi Codex Provider, which sets one from its own setting.
	 */
	const withSpeed = <F extends SimpleStream>(next: F, strip = false): F => ((model, context, options) => {
		const option = active ? speed(model) : undefined;
		const sent: SentSpeed | undefined = active && fastOptions(model).length
			? { provider: model.provider, model: model.id, speed: option?.patch ? option.value : "standard" }
			: undefined;
		if (compacting) compacting.sent = sent;
		else lastTurn = sent;
		if (!option?.patch && !(strip && sent)) return next(model, context, options);
		return next(model, context, { ...options, onPayload: async (body, requestModel) => {
			const payload = await options?.onPayload?.(body, requestModel) ?? body;
			assert(payload && typeof payload === "object", "Expected a provider request object");
			// Codex V2 compaction runs inside the Codex provider's session_before_compact handler, before
			// ours opens the compaction window; its request ends with a compaction_trigger item.
			const patch = (strip && active && isCodexCompaction(payload) ? compactionSpeed(model) : option)?.patch;
			if (patch) return { ...payload, ...patch };
			const { service_tier: _, ...rest } = payload as Record<string, unknown>;
			return rest;
		} });
	}) as F;
	const layer = (provider: "openai-codex" | "openai" | "anthropic", api: "openai-codex-responses" | "openai-responses" | "anthropic-messages") => {
		pi.registerProvider(provider, { api, streamSimple: withSpeed(stream) });
	};
	layer("openai", "openai-responses");
	layer("anthropic", "anthropic-messages");
	// Pi Codex Provider (extensions/codex-provider.ts) registers its own openai-codex transport. A layer
	// registered over it would replace it, and it checks that its provider object is still the one
	// registered, so its stream is wrapped in place instead; that covers turns and both kinds of
	// compaction. Its cache prewarm requests skip the stream and take their tier from PI_CODEX_FAST,
	// which it reads when a session starts, the model changes or /codex-provider settings are saved.
	const wrapCodexProvider = (provider: Provider) => {
		const wrapped = provider as Provider & { [WRAPPED]?: Provider["streamSimple"] };
		const original = wrapped[WRAPPED] ?? provider.streamSimple;
		wrapped[WRAPPED] = original;
		provider.streamSimple = withSpeed(original, true);
	};
	// Its status line and its cache prewarm requests use this; the prewarm's tier should match the turns'.
	const tellCodexProvider = (selected = mode) => {
		process.env.PI_CODEX_FAST = selected === "off" ? "false" : selected === "fast" ? "true" : "ultrafast";
	};
	const configPath = () => join(getAgentDir(), "fast-mode.json");
	const load = (): { mode: FastMode; compaction?: FastMode } => {
		if (!existsSync(configPath())) return { mode: "off" };
		const config: unknown = JSON.parse(readFileSync(configPath(), "utf8"));
		assert(config && typeof config === "object" && !Array.isArray(config), "Expected a fast-mode configuration object");
		let savedMode = "mode" in config ? config.mode : undefined;
		if (savedMode === undefined) savedMode = "enabled" in config && config.enabled === true ? "fast" : "off";
		const savedCompaction = "compaction" in config ? config.compaction : undefined;
		assert(isMode(savedMode), "Unknown fast-mode setting");
		assert(savedCompaction === undefined || isMode(savedCompaction), "Unknown fast-mode compaction setting");
		return { mode: savedMode, compaction: savedCompaction };
	};
	// The Codex provider reads PI_CODEX_FAST in its own session_start, which can run before ours.
	try { tellCodexProvider(load().mode); } catch { /* session_start reports it */ }
	pi.on("before_provider_headers", (event, ctx) => {
		const beta = active ? speed(ctx.model)?.beta : undefined;
		if (!beta) return;
		const existing = (event.headers["anthropic-beta"] ?? "").split(",").map((item) => item.trim()).filter(Boolean);
		event.headers["anthropic-beta"] = [...new Set([...existing, beta])].join(",");
	});
	// `/reload` keeps the provider layer registered; the replacement instance registers over it.
	pi.on("session_shutdown", () => { active = false; });

	pi.on("session_start", (_event, ctx) => {
		active = true;
		const codexProvider = ctx.modelRegistry.getRegisteredNativeProvider("openai-codex");
		if (codexProvider) wrapCodexProvider(codexProvider);
		else layer("openai-codex", "openai-codex-responses");
		if (pi.getCommands().some(({ name, source }) => name === "fast" && source === "extension")) {
			delete process.env.PI_CODEX_FAST;
			ctx.ui.notify("Your existing /fast command still owns fast mode. Remove that extension and reload to use Vibes fast mode, including /fast ultrafast.", "warning");
			return;
		}

		let reportedTier: string | undefined;
		try {
			({ mode, compaction } = load());
		} catch (error) {
			ctx.ui.notify(`Could not read fast-mode.json; fast mode is off. ${error}`, "warning");
		}

		const refresh = (): void => {
			const options = fastOptions(ctx.model);
			const current = fastOption(ctx.model, mode)?.patch;
			const suffix = !current ? " n/a" : reportedTier ? ` (reported: ${reportedTier})` : "";
			ctx.ui.setStatus("fast-mode", mode === "off" ? undefined
				: ctx.ui.theme.fg(current && (!reportedTier || current.service_tier === reportedTier) ? "accent" : "warning", "⚡")
					+ ctx.ui.theme.fg("dim", ` ${mode}${suffix}`));
			if (!options.length) {
				pi.events.emit(menuEvent, { protocolVersion: 1, id: "fast-mode", remove: true });
				return;
			}
			pi.events.emit(menuEvent, {
				protocolVersion: 1,
				id: "fast-mode",
				label: mode === "off" ? "standard" : current ? `↯ ${mode}` : `${mode} n/a`,
				title: "Speed",
				current: mode,
				items: options,
				onClick: () => {
					const choices = fastOptions(ctx.model);
					if (choices.length) save({ mode: choices[(choices.findIndex(({ value }) => value === mode) + 1) % choices.length]!.value });
				},
				onSelect: (value: string) => {
					const choice = fastOptions(ctx.model).find((option) => option.value === value);
					if (!choice) ctx.ui.notify(`${value} is not supported by ${ctx.model?.id ?? "the current model"}.`, "warning");
					else if (choice.value !== mode) save({ mode: choice.value });
				},
			});
		};
		const save = (next: { mode: FastMode; compaction?: never } | { compaction: FastMode | undefined; mode?: never }): void => {
			if (next.mode !== undefined) { mode = next.mode; reportedTier = undefined; }
			else compaction = next.compaction;
			mkdirSync(dirname(configPath()), { recursive: true });
			tellCodexProvider();
			writeFileSync(configPath(), JSON.stringify({ mode, enabled: mode !== "off", compaction }, null, 2) + "\n");
			refresh();
		};
		refresh();
		const unsubscribe = pi.events.on("pi-session-hud:chrome-menu-request:v1", refresh);
		pi.on("message_end", ({ message }) => {
			if (message.role !== "assistant" || lastTurn?.provider !== message.provider || lastTurn.model !== message.model) return;
			const { speed } = lastTurn;
			lastTurn = undefined;
			return { message: { ...message, diagnostics: [...(message.diagnostics ?? []), { type: speedLabel, timestamp: Date.now(), details: { speed } }] } };
		});
		pi.on("session_before_compact", () => { compacting = {}; });
		pi.on("session_compact", ({ compactionEntry }) => {
			if (compacting?.sent) pi.appendEntry(speedLabel, { targetId: compactionEntry.id, ...compacting.sent });
			compacting = undefined;
		});
		pi.on("session_compact_failed", () => { compacting = undefined; });
		pi.on("session_shutdown", () => {
			unsubscribe();
			pi.events.emit(menuEvent, { protocolVersion: 1, id: "fast-mode", remove: true });
		});
		pi.on("model_select", () => {
			reportedTier = undefined;
			refresh();
		});
		pi.on("provider_stream_event", (event) => {
			// A reply still streaming after /new, /resume, /fork or /reload belongs to a closed session whose ctx throws.
			if (!active) return;
			if (event.provider !== ctx.model?.provider || event.model !== ctx.model.id || !fastOption(ctx.model, mode)?.patch?.service_tier) return;
			const data = event.data;
			assert(data && typeof data === "object", "Expected an OpenAI stream event object");
			if (!("type" in data) || data.type !== "response.completed") return;
			assert("response" in data && data.response && typeof data.response === "object", "Expected a completed response");
			if (!("service_tier" in data.response) || typeof data.response.service_tier !== "string") return;
			reportedTier = data.response.service_tier;
			refresh();
		});
		pi.registerCommand("fast", {
			description: "Toggle fast mode, or select on|off|ultrafast|status|compaction <off|fast|ultrafast|default>",
			getArgumentCompletions: (prefix) => {
				const words = prefix.trimStart().toLowerCase().split(/\s+/);
				const choices = words.length > 1 ? (words[0] === "compaction" ? [...FAST_MODES, "default"] : []) : ["on", "off", "ultrafast", "status", "compaction"];
				const matches = choices.filter((arg) => arg.startsWith(words.at(-1)!)).map((value) => ({ value: words.length > 1 ? `compaction ${value}` : value, label: value }));
				return matches.length ? matches : null;
			},
			handler: async (args) => {
				const [command = "", argument, ...rest] = args.trim().toLowerCase().split(/\s+/);
				if (rest.length || (command === "compaction"
					? argument !== "default" && !isMode(argument)
					: argument || !["", "on", "status", ...FAST_MODES].includes(command))) {
					ctx.ui.notify("Usage: /fast [on|off|ultrafast|status|compaction <off|fast|ultrafast|default>]", "warning");
					return;
				}
				if (command === "") save({ mode: mode === "off" ? "fast" : "off" });
				else if (command === "on") save({ mode: "fast" });
				else if (isMode(command)) save({ mode: command });
				else if (command === "compaction" && argument === "default") save({ compaction: undefined });
				else if (command === "compaction" && isMode(argument)) save({ compaction: argument });
				const current = fastOption(ctx.model, mode);
				const compactionSetting = compaction ?? DEFAULT_COMPACTION_MODE;
				const raised = faster(compactionSetting, mode) !== compactionSetting;
				ctx.ui.notify([
					`Fast mode: ${mode}.`,
					`Compaction: ${compactionSetting}${compaction ? "" : " (default)"}${raised ? `, raised to ${mode} by fast mode` : ""}.`,
					`Current model: ${ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "none"}`,
					`Request patch: ${describe(current)}`,
					`Compaction patch: ${describe(compactionSpeed(ctx.model))}`,
					`Last reported service tier: ${reportedTier ?? "not yet reported"}`,
					...(faster(compactionSetting, mode) === "ultrafast" ? ["Ultrafast requires an eligible subscription or API access. The reported service tier may remain default even at Ultrafast speeds. Pi's cost estimate does not include Ultrafast pricing."] : []),
				].join("\n"), mode !== "off" && !current ? "warning" : "info");
			},
		});
	});
}

export default feature(import.meta.url, (pi) => fastMode(pi));
