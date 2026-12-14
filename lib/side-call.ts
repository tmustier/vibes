import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

/** Keep usage in Pi's accounting and the response in a local, non-context entry.
 * The side-call's parentId links to its usage. parentTurnId names the message
 * that was current when the request began, even if work continued meanwhile. */
export function beginSideCall(pi: ExtensionAPI, ctx: ExtensionContext, kind: string) {
	const session = ctx.sessionManager;
	const sessionId = session.getSessionId();
	const parentTurnId = session.getBranch().findLast(entry => entry.type === "message")?.id ?? null;
	const started = performance.now();
	let sideCallId: string | null = null;
	return {
		finish(answer: AssistantMessage) {
			if (session.getSessionId() !== sessionId) return;
			const { provider, model, usage, stopReason } = answer;
			const latencyMs = Math.round(performance.now() - started);
			const response = answer.content.filter(block => block.type === "text").map(block => block.text).join("");
			pi.appendUsage({ kind, provider, model, usage });
			pi.appendEntry("side-call", { kind, provider, model, parentTurnId, latencyMs, response, stopReason });
			sideCallId = session.getLeafId();
		},
		outcome(outcome: "accepted" | "dismissed" | "ignored") {
			if (!sideCallId || session.getSessionId() !== sessionId) return;
			pi.appendEntry("side-call-outcome", { sideCallId, outcome });
			sideCallId = null;
		},
	};
}
