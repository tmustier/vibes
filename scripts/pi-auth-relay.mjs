#!/usr/bin/env node
// Lends the orb's Pi sign-in (the user secret PI_AUTH_JSON) to a macOS Satellite for the nightly
// update's Mac test (docs/nightly-update.md), without printing it or putting it in the repository.
//
//   node scripts/pi-auth-relay.mjs     on the orb, with the Mac started with forward_ports ["47231"]
//
// GET  /auth  the openai-codex sign-in, only while its access token has MIN_VALID_HOURS left
// POST /auth  the Mac's auth.json when the test ends
//
// OpenAI rotates the refresh token on every refresh, and code in an orb cannot write Amp secrets
// (`amp secrets set` is refused there). A refresh on the Mac would leave PI_AUTH_JSON, which the
// Garage demo shares, holding a spent refresh token. Pi refreshes only within five minutes of
// expiry, so the relay lends the sign-in only while it has hours left, and Pi never refreshes it.
// If a returned sign-in was refreshed anyway, the relay keeps it in ~/.cache/vibes-nightly/ on the
// orb (0600, outside the repository) and answers "rotated": the job owner then stores a fresh sign-in
// (docs/pi-sign-in.md).
//
// Listens on the orb's loopback only; the Mac reaches it through the port forward.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

const PORT = Number(process.env.PI_AUTH_RELAY_PORT || 47231); // agent-default (not a user rule): 2026-11-12
const MIN_VALID_HOURS = 3; // agent-default (not a user rule): 2026-11-12. Covers install, prompt and reruns.
const KEEP = join(homedir(), ".cache", "vibes-nightly", "rotated-pi-auth.json");
// Opt-in only: fresh production runs keep the legacy secret until the owner switches.
const GIT = process.env.VIBES_NIGHTLY_AUTH_MODE === "git";

const codex = (text) => {
	try {
		const login = JSON.parse(text)["openai-codex"];
		return login?.type === "oauth" && login.refresh && login.access && Number.isFinite(login.expires) ? login : null;
	} catch {
		return null;
	}
};
const hoursLeft = (login) => (login.expires - Date.now()) / 3_600_000;

let stored;
try {
	stored = codex(GIT ? readFileSync(join(homedir(), "vibes-nightly", "auth-loan.json"), "utf8") : process.env.PI_AUTH_JSON ?? "");
	if (GIT && stored?.refresh !== "orb-owned-do-not-refresh") throw new Error("not an access-only loan");
} catch {
	console.error("Nightly access loan unavailable. Run node scripts/pi-auth-git.mjs check and follow its result; never fall back to PI_AUTH_JSON.");
	process.exit(1);
}
if (!stored) {
	console.error("PI_AUTH_JSON is missing or has no openai-codex OAuth sign-in.");
	process.exit(1);
}
const expiry = `${new Date(stored.expires).toISOString()} (${hoursLeft(stored).toFixed(1)} hours from now)`;
console.log(`${GIT ? "Git access loan" : "PI_AUTH_JSON"} openai-codex access token expires at ${expiry}`);

createServer((req, res) => {
	const reply = (status, text) => res.writeHead(status, { "content-type": "text/plain" }).end(text + "\n");
	if (req.url !== "/auth") return reply(404, "not found");
	if (req.method === "GET") {
		if (hoursLeft(stored) < MIN_VALID_HOURS) {
			if (GIT) return reply(503, "Access loan too old; hold the night. The relay never refreshes credentials.");
			return reply(503, `PI_AUTH_JSON's access token expires at ${expiry}; Pi would refresh it on the Mac, and an orb cannot save the result. The person who owns the vibes-nightly job must store a fresh sign-in in PI_AUTH_JSON: see docs/pi-sign-in.md.`);
		}
		console.log(`${new Date().toISOString()} lent the sign-in`);
		return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ "openai-codex": stored }));
	}
	if (req.method !== "POST") return reply(405, "GET or POST");
	let body = "";
	req.on("data", (chunk) => (body += chunk));
	req.on("end", () => {
		const login = codex(body);
		if (!login) return reply(400, "no openai-codex OAuth sign-in in the body");
		if (GIT) {
			// The Mac has no real refresh token; never import a returned credential.
			return login.refresh === "orb-owned-do-not-refresh"
				? reply(200, "unchanged")
				: reply(409, "Unexpected Mac credential; Git login was not changed. Notify the job owner.");
		}
		if (login.refresh === stored.refresh) return reply(200, "unchanged");
		if (login.expires <= stored.expires) return reply(200, "older than PI_AUTH_JSON; discarded");
		mkdirSync(join(homedir(), ".cache", "vibes-nightly"), { recursive: true, mode: 0o700 });
		writeFileSync(KEEP, JSON.stringify({ "openai-codex": login }), { mode: 0o600 });
		chmodSync(KEEP, 0o600);
		console.error(`${new Date().toISOString()} Pi refreshed the sign-in on the Mac; kept in ${KEEP}. PI_AUTH_JSON now holds a spent refresh token.`);
		reply(200, `rotated: Pi refreshed the sign-in, so PI_AUTH_JSON's refresh token is spent. The new one is kept in ${KEEP} on the orb until the orb is deleted; the person who owns the vibes-nightly job must store a fresh sign-in in PI_AUTH_JSON: see docs/pi-sign-in.md.`);
	});
}).listen(PORT, "127.0.0.1", () => console.log(`Pi sign-in relay on 127.0.0.1:${PORT}`));
