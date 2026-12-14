// Public Pi installer + real npm, isolated from user settings/installs and the public registry.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";

const exec = promisify(execFile);
const root = path.resolve(import.meta.dirname, "..");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "vibes-rolling-"));
const owned = ["codex-computer-use-mcp", "@tmustier/pi-session-hud"];
const names = [...owned, "pinned-fixture", "transitive-fixture", "@earendil-works/pi-coding-agent", "@earendil-works/pi-ai"];
const versions = ["1.0.0", "1.0.1", "1.0.2"];
const tarballs = new Map();
let latest = versions[0];
let blockedPath, onBlocked, releaseDownload;
const registry = http.createServer((req, res) => {
	const name = decodeURIComponent(req.url.split("?")[0].slice(1));
	if (name === blockedPath) {
		releaseDownload = (fail) => { res.writeHead(fail ? 503 : 200); res.end(fail ? "fixture download timeout" : tarballs.get(name.slice(4))); };
		onBlocked();
		return;
	}
	if (name.startsWith("tar/")) {
		res.end(tarballs.get(name.slice(4)));
		return;
	}
	if (!names.includes(name)) { res.writeHead(404); res.end("not found"); return; }
	const entries = Object.fromEntries(versions.map((version) => {
		const key = `${name}/${version}`;
		return [version, { name, version, ...(name === "pinned-fixture" ? { dependencies: { "transitive-fixture": "^1.0.0" } } : {}), dist: {
			tarball: `${url}/tar/${encodeURIComponent(key)}`,
			shasum: createHash("sha1").update(tarballs.get(key)).digest("hex"),
		} }];
	}));
	res.setHeader("Content-Type", "application/json");
	res.end(JSON.stringify({ name, "dist-tags": { latest }, versions: entries,
		time: Object.fromEntries(versions.map((version, i) => [version, `2026-01-0${i + 1}T00:00:00.000Z`])) }));
});
await new Promise((resolve) => registry.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${registry.address().port}`;
const home = path.join(scratch, "home");
fs.mkdirSync(home);
const env = { ...process.env, HOME: home, PI_CODING_AGENT_DIR: path.join(home, ".pi", "agent"),
	npm_config_registry: url, npm_config_cache: path.join(scratch, "cache"), npm_config_audit: "false", npm_config_fund: "false", npm_config_fetch_retries: "0",
	GIT_CONFIG_GLOBAL: path.join(scratch, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1" };
const run = async (command, args, cwd = scratch) => {
	try { return await exec(command, args, { cwd, env, timeout: 60000 }); }
	catch (error) { throw new Error(`${command} ${args.join(" ")}\n${error.stdout}\n${error.stderr}`, { cause: error }); }
};
try {
	for (const name of names) for (const version of versions) {
		const dir = path.join(scratch, "pack", "package");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, version,
			...(name === "pinned-fixture" ? { dependencies: { "transitive-fixture": "^1.0.0" } } : {}) }));
		const tar = path.join(scratch, "pack.tgz");
		await run("tar", ["-czf", tar, "-C", path.dirname(dir), "package"]);
		tarballs.set(`${name}/${version}`, fs.readFileSync(tar));
	}
	const sourceRepo = path.join(scratch, "source");
	fs.mkdirSync(sourceRepo);
	const manifest = { name: "vibes-rolling-fixture", private: true, dependencies: {
		[owned[0]]: "latest", [owned[1]]: "latest", "pinned-fixture": "1.0.0", "local-fixture": "file:packages/local-fixture",
	}, devDependencies: { "@earendil-works/pi-coding-agent": "1.0.0", "@earendil-works/pi-ai": "1.0.0" } };
	fs.mkdirSync(path.join(sourceRepo, "packages/local-fixture"), { recursive: true });
	fs.writeFileSync(path.join(sourceRepo, "packages/local-fixture/package.json"), JSON.stringify({ name: "local-fixture", version: versions[0] }));
	fs.writeFileSync(path.join(sourceRepo, "package.json"), JSON.stringify(manifest));
	fs.writeFileSync(path.join(sourceRepo, "AGENTS.template.md"), "# Shared guidance\n");
	fs.writeFileSync(path.join(sourceRepo, ".npmrc"), "legacy-peer-deps=true\n");
	fs.writeFileSync(path.join(sourceRepo, ".gitignore"), "node_modules/\n");
	for (const file of ["lib/staged-package-update.mjs", "lib/vibes-sources.mjs", "scripts/swap-package-directories.py", "settings.template.json"]) {
		fs.mkdirSync(path.dirname(path.join(sourceRepo, file)), { recursive: true });
		fs.copyFileSync(path.join(root, file), path.join(sourceRepo, file));
	}
	await run("npm", ["install", "--package-lock-only"], sourceRepo);
	await run("git", ["init", "-q"], sourceRepo);
	await run("git", ["add", "."], sourceRepo);
	await run("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "fixture"], sourceRepo);
	await run("git", ["branch", "release/test"], sourceRepo);
	const source = "git:https://github.com/tmustier/vibes@release/test";
	await run("git", ["config", "--global", `url.file://${sourceRepo}.insteadOf`, "https://github.com/tmustier/vibes"]);
	latest = versions[1];
	// Pi installs production dependencies from the lock snapshot even with newer latest tags.
	const savedEnv = { ...process.env };
	Object.assign(process.env, env);
	const settingsManager = SettingsManager.create(home, env.PI_CODING_AGENT_DIR);
	const manager = new DefaultPackageManager({ cwd: home, agentDir: env.PI_CODING_AGENT_DIR, settingsManager });
	await manager.installAndPersist(source);
	const installed = manager.getInstalledPath(source, "user");
	const versionOf = (name) => JSON.parse(fs.readFileSync(path.join(installed, "node_modules", name, "package.json"))).version;
	for (const name of [...owned, "pinned-fixture", "transitive-fixture"]) assert.equal(versionOf(name), versions[0], `locked installer: ${name}`);
	const missingSource = "git:https://github.com/typesafe-ai/skills";
	await run("git", ["config", "--global", `url.file://${sourceRepo}/.insteadOf`, "https://github.com/typesafe-ai/skills"]);
	settingsManager.setPackages([{ source, extensions: ["!extensions/personal-opt-out.ts"] }, missingSource, "git:https://github.com/vibes-test/personal"]);
	await settingsManager.flush();
	const settingsBefore = fs.readFileSync(path.join(env.PI_CODING_AGENT_DIR, "settings.json"), "utf8");
	const packageBefore = fs.readFileSync(path.join(installed, "package.json"), "utf8");
	const lockBefore = fs.readFileSync(path.join(installed, "package-lock.json"), "utf8");
	await manager.update(source);
	for (const name of owned) assert.equal(versionOf(name), versions[0], "Pi alone does not refresh an unchanged Git checkout");
	// Execute the nightly continuation that the prior script hands over to, keeping its real npm
	// refresh. Other machine-wide operations are stubbed; nothing touches the user's setup.
	const previous = path.join(scratch, "previous");
	fs.mkdirSync(previous);
	await run("bash", ["-c", `
		source "$1/scripts/vibes"
		VIBES=$2 STATUS_FILE=$3/status.json NOTES_FILE=$3/notes LOG_FILE=$3/log PI_1_MARKER=$3/pi-1-verified.json
		printf '{"version":"1.0.0"}\n' >"$PI_1_MARKER"
		VIBES_UPDATE_LOCKED=1 VIBES_UPDATE_CONTINUED=1 VIBES_UPDATE_PREVIOUS=$4 VIBES_UPDATE_RESULTS=$'packages\\tok\\t'
		for f in load_nvm ensure_claude_code update_surf sync_settings update_terminal_browser install_pinned_pi update_models install_update_job install_hotfix_job install_refresh_job install_chatgpt_job update_repo cmd_check osascript; do eval "$f() { :; }"; done
		calls=$3/launchctl
		launchctl() { echo "$*" >>"$calls"; }
		mkdir -p "$VIBES/scripts"
		printf '#!/bin/bash\\nexit 0\\n' >"$VIBES/scripts/inventory"
		chmod +x "$VIBES/scripts/inventory"
		cp "$VIBES/scripts/inventory" "$VIBES/scripts/usage-telemetry"
		cp "$1/scripts/refresh" "$VIBES/scripts/refresh"
		cmd_update
	`, "_", root, installed, scratch, previous]);
	// HOME is scratch here, so a job loaded into the real launchd session would point at a deleted folder.
	assert.ok(!fs.existsSync(path.join(scratch, "launchctl")), "the update test never calls launchctl");
	for (const name of owned) assert.equal(versionOf(name), versions[1], `nightly latest refresh: ${name}`);
	for (const name of ["pinned-fixture", "transitive-fixture"]) assert.equal(versionOf(name), versions[0], `unrelated locked dependency: ${name}`);
	assert.equal(fs.readFileSync(path.join(installed, "package.json"), "utf8"), packageBefore);
	assert.equal(fs.readFileSync(path.join(installed, "package-lock.json"), "utf8"), lockBefore);
	assert.equal(fs.readFileSync(path.join(env.PI_CODING_AGENT_DIR, "settings.json"), "utf8"), settingsBefore, "no separate Pi entries or settings edits");
	assert.ok(JSON.parse(fs.readFileSync(path.join(scratch, "status.json"))).steps.some((step) => step.name === "rolling-packages" && step.ok));
	// Exercise the actual shell package stage, installed Pi SDK, real npm and atomic macOS swap.
	// Block a tarball after Pi has reset/cleaned the staging checkout: live sessions must still
	// be able to read the old source, dependencies and incomplete-update marker throughout.
	const pi = process.env.VIBES_TEST_PI ?? path.join(root, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js");
	const packageStage = ["-c", 'source "$1/scripts/vibes"; VIBES=$2 PI=$3; pi_bin() { echo "$PI"; }; update_vibes_packages', "_", root, installed, pi];
	const rollingStage = ["-c", 'source "$1/scripts/vibes"; VIBES=$2; refresh_rolling_packages', "_", root, installed];
	const head = async () => (await run("git", ["rev-parse", "HEAD"], installed)).stdout.trim();
	const marker = path.join(path.dirname(installed), `.${path.basename(installed)}.pi-update-incomplete`);
	const noStaging = () => assert.deepEqual(fs.readdirSync(path.dirname(installed)).filter((name) => name.startsWith(".vibes-package-stage-")), [], "staging and old trees cleaned");
	const snapshot = async () => ({ head: await head(), manifest: fs.readFileSync(path.join(installed, "package.json"), "utf8"),
		lock: fs.readFileSync(path.join(installed, "package-lock.json"), "utf8"), versions: [...owned, "pinned-fixture", "transitive-fixture"].map(versionOf),
		marker: fs.existsSync(marker) ? fs.readFileSync(marker, "utf8") : null });
	const failedDownload = async (args, tarball) => {
		const before = await snapshot();
		const blocked = new Promise((resolve) => { onBlocked = resolve; });
		blockedPath = `tar/${tarball}`;
		const pending = run("bash", args).then(() => null, (error) => error);
		await Promise.race([blocked, pending.then((error) => { throw new Error(`did not reach blocked download: ${error}`); })]);
		try { assert.deepEqual(await snapshot(), before, "live source/deps/marker unchanged while npm download is in progress"); }
		finally { releaseDownload(true); blockedPath = undefined; }
		assert.ok(await pending, "network install failure must fail the package stage");
		assert.deepEqual(await snapshot(), before, "failed install preserves the exact working tree and marker");
		noStaging();
	};
	manifest.dependencies["pinned-fixture"] = versions[1];
	fs.writeFileSync(path.join(sourceRepo, "package.json"), JSON.stringify(manifest));
	await run("npm", ["install", "--package-lock-only"], sourceRepo);
	await run("git", ["add", "."], sourceRepo);
	await run("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "new source and dependency"], sourceRepo);
	await run("git", ["branch", "-f", "release/test", "HEAD"], sourceRepo);
	const oldHead = await head();
	fs.writeFileSync(marker, "previous incomplete update\n");
	await failedDownload(packageStage, "pinned-fixture/1.0.1");
	await run("bash", packageStage);
	assert.notEqual(await head(), oldHead, "successful stage promotes the new checkout");
	assert.ok(manager.getInstalledPath(missingSource, "user"), "configured missing package installed through staging too");
	assert.equal(manager.getInstalledPath("git:https://github.com/vibes-test/personal", "user"), undefined, "user-owned package not installed/updated");
	assert.deepEqual(fs.readdirSync(env.PI_CODING_AGENT_DIR).filter((name) => name.startsWith(".vibes-package-stage-")), []);
	assert.equal(versionOf("pinned-fixture"), versions[1], "new source and dependencies promoted together");
	assert.ok(!fs.existsSync(marker), "successful repair clears incomplete marker");
	noStaging();
	latest = versions[2];
	await failedDownload(rollingStage, `${owned[0]}/1.0.2`);
	const beforeRolling = await snapshot();
	await run("bash", rollingStage);
	for (const name of owned) assert.equal(versionOf(name), versions[2], "successful rolling promotion");
	assert.equal(await head(), beforeRolling.head);
	assert.equal(fs.readFileSync(path.join(installed, "package-lock.json"), "utf8"), beforeRolling.lock);
	assert.equal(fs.readFileSync(path.join(env.PI_CODING_AGENT_DIR, "settings.json"), "utf8"), settingsBefore);
	noStaging();
	assert.equal(fs.realpathSync(path.join(installed, "node_modules/local-fixture")), fs.realpathSync(path.join(installed, "packages/local-fixture")), "relative file dependency links still resolve inside promoted install");
	// Neither side of a linked worktree owns its Git state exclusively.
	await run("git", ["worktree", "add", "--detach", path.join(scratch, "worktree")], installed);
	await assert.rejects(run("node", [path.join(root, "lib/staged-package-update.mjs"), "rolling", path.join(scratch, "worktree")]), /shared Git checkout/);
	await assert.rejects(run("bash", rollingStage), /shared Git checkout/);
	noStaging();
	assert.deepEqual(fs.readdirSync(scratch).filter((name) => name.startsWith(".vibes-package-stage-")), []);
	// Run the actual maintainer bump against the same registry: latest policy survives --save-exact.
	latest = versions[1];
	const bumpRepo = path.join(scratch, "bump");
	fs.mkdirSync(path.join(bumpRepo, "scripts"), { recursive: true });
	fs.copyFileSync(path.join(root, "scripts", "bump"), path.join(bumpRepo, "scripts", "bump"));
	fs.cpSync(path.join(sourceRepo, "packages"), path.join(bumpRepo, "packages"), { recursive: true });
	// A pinned fork must not silently become an unrelated registry package at @latest.
	const gitRepo = path.join(scratch, "pinned-git");
	fs.mkdirSync(gitRepo);
	fs.writeFileSync(path.join(gitRepo, "package.json"), JSON.stringify({ name: "pinned-git-fixture", version: "1.0.0" }));
	await run("git", ["init", "-q"], gitRepo);
	await run("git", ["add", "."], gitRepo);
	await run("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "pinned fork"], gitRepo);
	const gitCommit = (await run("git", ["rev-parse", "HEAD"], gitRepo)).stdout.trim();
	const gitSpec = `git+https://github.com/vibes-test/pinned.git#${gitCommit}`;
	await run("git", ["config", "--global", `url.file://${gitRepo}.insteadOf`, "https://github.com/vibes-test/pinned.git"]);
	fs.writeFileSync(path.join(bumpRepo, "package.json"), JSON.stringify({ ...manifest,
		dependencies: { ...manifest.dependencies, "pinned-git-fixture": gitSpec } }));
	fs.writeFileSync(path.join(bumpRepo, ".npmrc"), "legacy-peer-deps=true\nallow-git=root\n");
	await run("bash", ["scripts/bump"], bumpRepo);
	const bumped = JSON.parse(fs.readFileSync(path.join(bumpRepo, "package.json")));
	const bumpedLock = JSON.parse(fs.readFileSync(path.join(bumpRepo, "package-lock.json")));
	assert.ok(Number.isFinite(Date.parse(bumped.piDependencyCutoff)), "bump records the tested Pi dependency cutoff");
	assert.ok(Date.parse(bumped.piDependencyCutoff) <= Date.now());
	for (const name of owned) {
		assert.equal(bumped.dependencies[name], "latest");
		assert.equal(bumpedLock.packages[""].dependencies[name], "latest");
		assert.equal(bumpedLock.packages[`node_modules/${name}`].version, versions[1]);
	}
	assert.equal(bumped.dependencies["pinned-fixture"], versions[1], "ordinary bump still pins releases");
	assert.equal(bumped.dependencies["pinned-git-fixture"], gitSpec, "bump preserves the pinned fork source");
	assert.equal(bumpedLock.packages[""].dependencies["pinned-git-fixture"], gitSpec);
	assert.ok(bumpedLock.packages["node_modules/pinned-git-fixture"].resolved.endsWith(`#${gitCommit}`));
	for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
	Object.assign(process.env, savedEnv);
	console.log("ok: real Pi/npm, blocked Git and rolling downloads preserve live source/deps/marker, atomic promotion, cleanup, worktree rejection, unchanged settings/filters, nightly rolling refresh, locked dependencies, bump policy");
} finally {
	await new Promise((resolve) => registry.close(resolve));
	fs.rmSync(scratch, { recursive: true, force: true });
}
