#!/usr/bin/env node
// Build pi-computer-use's macOS helper app from the commit package.json pins, sign it with this
// Mac's local certificate, and install it where the extension looks for it. See lib/pi-computer-use.ts.
//
// The published package leaves out Swift files the helper needs (upstream issue #117), so the
// source comes from GitHub. Upstream's prebuilt binaries are deleted before building, then
// upstream's setup script installs the build, creating the local certificate the first time.
//
// Usage: pi-computer-use-helper.mjs install   (does nothing unless the feature is on, on a Mac)
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isFeatureEnabled, readFeatureConfig } from "../lib/features.ts";
import { helperAppPath, helperBuilt, pinnedCommit, REPOSITORY, sourceDir, statePath } from "../lib/pi-computer-use.ts";

// agent-default (not a user rule): 2026-12-02. A first build takes about a minute on Apple silicon.
const LOCK_WAIT_MS = 10 * 60_000;
const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
const lockDir = join(agentDir, "vibes-computer-use", "lock");

const run = (command, args, options = {}) => execFileSync(command, args, { stdio: ["ignore", process.stderr, process.stderr], ...options });

/** One build at a time: Pi sessions and updates can ask together. A dead holder's lock is taken over. */
async function withLock(work) {
	mkdirSync(dirname(lockDir), { recursive: true });
	const deadline = Date.now() + LOCK_WAIT_MS;
	for (;;) {
		try {
			mkdirSync(lockDir);
			writeFileSync(join(lockDir, "pid"), String(process.pid));
			break;
		} catch (error) {
			if (error.code !== "EEXIST") throw error;
			let holder = 0;
			try { holder = Number(readFileSync(join(lockDir, "pid"), "utf8")); } catch {}
			let alive = false;
			try { process.kill(holder, 0); alive = holder > 0; } catch {}
			if (!alive && Date.now() - statSync(lockDir).mtimeMs > 5_000) {
				rmSync(lockDir, { recursive: true, force: true });
				continue;
			}
			if (Date.now() > deadline) throw new Error(`Another pi-computer-use helper build still holds ${lockDir}`);
			await new Promise((resolve) => setTimeout(resolve, 1_000));
		}
	}
	try {
		return await work();
	} finally {
		rmSync(lockDir, { recursive: true, force: true });
	}
}

async function install() {
	if (process.platform !== "darwin") return;
	const features = readFeatureConfig(join(agentDir, "vibes.json"));
	if (!isFeatureEnabled("pi-computer-use", features)) return;
	await withLock(async () => {
		if (await helperBuilt()) {
			console.error("The pi-computer-use helper is current.");
			return;
		}
		if (spawnSync("xcrun", ["--find", "swiftc"], { stdio: "ignore" }).status !== 0) {
			throw new Error("Building the pi-computer-use helper needs Apple's Command Line Tools: run `xcode-select --install`.");
		}
		const commit = pinnedCommit();
		const app = await helperAppPath();
		const source = sourceDir();
		if (!existsSync(join(source, ".git"))) {
			mkdirSync(source, { recursive: true });
			run("git", ["-C", source, "init", "--quiet"]);
			run("git", ["-C", source, "remote", "add", "origin", REPOSITORY]);
		}
		run("git", ["-C", source, "fetch", "--quiet", "--depth", "1", "origin", commit]);
		run("git", ["-C", source, "-c", "advice.detachedHead=false", "checkout", "--quiet", "--force", commit]);
		run("git", ["-C", source, "clean", "-fdxq"]);
		// Upstream's setup installs whatever is in prebuilt/ before it would build, so only our build may be there.
		rmSync(join(source, "prebuilt"), { recursive: true, force: true });
		const arch = process.arch === "arm64" ? "arm64" : "x64";
		run(process.execPath, [join(source, "scripts", "build-native.mjs"), "--arch", arch], { cwd: source });
		run(process.execPath, [join(source, "scripts", "setup-helper.mjs")], { cwd: source });
		const signature = spawnSync("codesign", ["-dvv", app], { encoding: "utf8" }).stderr;
		if (!/Authority=pi-computer-use Local Signing/.test(signature)) {
			throw new Error(`${app} isn't signed with this Mac's pi-computer-use certificate, so macOS would ask for permissions again after every rebuild.`);
		}
		writeFileSync(statePath(), `${JSON.stringify({ commit, app, builtAt: new Date().toISOString() }, null, 2)}\n`);
		console.error(`Built the pi-computer-use helper from ${commit.slice(0, 7)} at ${app}.`);
		// A running helper keeps its old code until it restarts, and the extension relaunches it on its
		// next call. Stop it only when no Pi session could be in the middle of using it.
		if (spawnSync("pgrep", ["-x", "pi"], { stdio: "ignore" }).status !== 0) {
			spawnSync("pkill", ["-f", `${join(app, "Contents", "MacOS", "bridge")} serve`], { stdio: "ignore" });
		}
	});
}

if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) {
	if (process.argv[2] !== "install") {
		console.error("usage: pi-computer-use-helper.mjs install");
		process.exit(2);
	}
	install().catch((error) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	});
}
