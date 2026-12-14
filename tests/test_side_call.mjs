import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { beginSideCall } from "../lib/side-call.ts";

const answer = {
	role: "assistant", provider: "test", model: "test-model", api: "test", timestamp: Date.now(), stopReason: "stop",
	content: [{ type: "text", text: "original reply" }],
	usage: { input: 11, output: 2, cacheRead: 7, cacheWrite: 1, totalTokens: 21,
		cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2, total: 3.3 } },
};

function api(session) {
	return {
		appendEntry: (type, data) => session.appendCustomEntry(type, data),
		appendUsage: ({ kind, provider, model, usage }) => session.appendUsage(kind, provider, model, usage),
	};
}

test("side calls stay on disk outside model context and link to the originating message even when results overlap", () => {
	const dir = mkdtempSync(join(tmpdir(), "side-call-"));
	try {
		const session = SessionManager.create(dir, dir);
		const pi = api(session);
		const turn = session.appendMessage(answer);
		pi.appendEntry("unrelated", {});
		const first = beginSideCall(pi, { sessionManager: session }, "composer_prediction");
		const second = beginSideCall(pi, { sessionManager: session }, "wut_manual");
		second.finish({ ...answer, content: [{ type: "text", text: "status" }] });
		first.finish({ ...answer, content: [{ type: "thinking", thinking: "not part of the reply" }, { type: "text", text: "suggestion" }] });
		pi.appendEntry("other", {});
		first.outcome("accepted");
		first.outcome("ignored");
		const saved = SessionManager.open(session.getSessionFile());
		const entries = saved.getBranch();
		assert.equal(entries.filter(e => e.type === "usage").length, 2);
		const calls = entries.filter(e => e.customType === "side-call");
		assert.deepEqual(calls.map(e => e.data.response), ["status", "suggestion"]);
		for (const call of calls) {
			const usage = saved.getEntry(call.parentId);
			assert.equal(usage.type, "usage");
			assert.equal(usage.kind, call.data.kind);
			assert.deepEqual(usage.usage, answer.usage);
			assert.equal(call.data.parentTurnId, turn);
			assert.ok(call.data.latencyMs >= 0);
		}
		assert.deepEqual(entries.filter(e => e.customType === "side-call-outcome").map(e => e.data),
			[{ sideCallId: calls[1].id, outcome: "accepted" }]);
		assert.deepEqual(saved.buildSessionProjection().messages, [answer]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a session switch drops late results and outcomes", () => {
	const session = SessionManager.inMemory();
	const start = () => beginSideCall(api(session), { sessionManager: session }, "composer_prediction");
	const pending = start();
	const visible = start();
	visible.finish(answer);
	session.newSession();
	pending.finish(answer);
	visible.outcome("ignored");
	assert.deepEqual(session.getEntries(), []);
});
