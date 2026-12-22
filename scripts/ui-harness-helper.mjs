#!/usr/bin/env node
// Install browser-use/ui-harness (Go MCP binary + signed macOS helper app + skill) at the commit
// pinned in lib/ui-harness.ts: download the prebuilt copy pinned there, or compile it.
//
// On macOS, the helper app is signed with a local certificate kept in a dedicated keychain under
// ~/.pi/agent/vibes-ui-harness/signing/ (unless CODE_SIGN_IDENTITY is explicitly set). A dedicated
// keychain lets us set its key partition list headlessly so `codesign` never blocks on a GUI prompt
// during nightly updates, while keeping a stable identity so Accessibility and Screen Recording
// permissions survive rebuilds.
//
// Usage: ui-harness-helper.mjs install          (does nothing unless the ui-harness feature is on)
//        ui-harness-helper.mjs download         (the same, but fails rather than compiling)
//        ui-harness-helper.mjs package <file>   (compile the prebuilt copy, for the workflow)
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isFeatureEnabled, readFeatureConfig } from "../lib/features.ts";
import {
	binaryPath,
	helperAppPath,
	LOCAL_SIGNING_COMMON_NAME,
	PINNED_COMMIT,
	PREBUILT,
	REPOSITORY,
	rootDir,
	skillDir,
	sourceDir,
	statePath,
	uiHarnessBuilt,
} from "../lib/ui-harness.ts";

// agent-default (not a user rule): 2026-12-09. A first Go + macOS build takes ~1-2 minutes.
const LOCK_WAIT_MS = 10 * 60_000;
const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
const lockDir = join(rootDir(), "lock");

const buildEnv = () => ({
	...process.env,
	PATH: `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
});

const run = (command, args, options = {}) =>
	execFileSync(command, args, { env: buildEnv(), stdio: ["ignore", process.stderr, process.stderr], ...options });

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
			if (Date.now() > deadline) throw new Error(`Another ui-harness build still holds ${lockDir}`);
			await new Promise((resolve) => setTimeout(resolve, 1_000));
		}
	}
	try {
		return await work();
	} finally {
		rmSync(lockDir, { recursive: true, force: true });
	}
}

function findSigningIdentityInKeychain(keychain, commonName) {
	const result = spawnSync("/usr/bin/security", ["find-identity", "-p", "codesigning", keychain], { encoding: "utf8" });
	if (result.status !== 0) return undefined;
	for (const line of result.stdout.split("\n")) {
		const match = line.match(/^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"/i);
		if (match?.[2] === commonName) return match[1].toUpperCase();
	}
	return undefined;
}

/** Ensure a dedicated headless signing keychain under vibes-ui-harness/signing/ with a stable cert. */
function ensureDedicatedSigningKeychain() {
	const signingDir = join(rootDir(), "signing");
	const keychain = join(signingDir, "signing.keychain-db");
	const passwordFile = join(signingDir, "keychain-password");
	const shaFile = join(signingDir, "certificate-sha1");

	if (existsSync(keychain) && existsSync(passwordFile)) {
		const password = readFileSync(passwordFile, "utf8").trim();
		const unlock = spawnSync("/usr/bin/security", ["unlock-keychain", "-p", password, keychain], { stdio: "ignore" });
		const sha = existsSync(shaFile) ? readFileSync(shaFile, "utf8").trim() : findSigningIdentityInKeychain(keychain, LOCAL_SIGNING_COMMON_NAME);
		if (unlock.status === 0 && sha && findSigningIdentityInKeychain(keychain, LOCAL_SIGNING_COMMON_NAME) === sha) {
			return { keychain, password, identity: sha };
		}
	}

	if (spawnSync("which", ["openssl"], { stdio: "ignore" }).status !== 0) return undefined;
	mkdirSync(signingDir, { recursive: true, mode: 0o700 });
	rmSync(keychain, { force: true });
	const password = randomBytes(24).toString("hex");
	const temp = mkdtempSync(join(tmpdir(), "ui-harness-signing-"));
	try {
		const cnf = join(temp, "req.cnf");
		writeFileSync(cnf, [
			"[req]",
			"distinguished_name=dn",
			"x509_extensions=ext",
			"prompt=no",
			"[dn]",
			`CN=${LOCAL_SIGNING_COMMON_NAME}`,
			"[ext]",
			"basicConstraints=critical,CA:FALSE",
			"keyUsage=critical,digitalSignature",
			"extendedKeyUsage=critical,codeSigning",
			"",
		].join("\n"));
		const key = join(temp, "key.pem");
		const cert = join(temp, "cert.pem");
		const p12 = join(temp, "id.p12");
		execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-keyout", key, "-out", cert, "-days", "3650", "-nodes", "-config", cnf], { stdio: "ignore" });
		const legacy = spawnSync("openssl", ["pkcs12", "-export", "-legacy", "-inkey", key, "-in", cert, "-out", p12, "-passout", `pass:${password}`, "-name", LOCAL_SIGNING_COMMON_NAME], { stdio: "ignore" });
		if (legacy.status !== 0) {
			execFileSync("openssl", ["pkcs12", "-export", "-inkey", key, "-in", cert, "-out", p12, "-passout", `pass:${password}`, "-name", LOCAL_SIGNING_COMMON_NAME], { stdio: "ignore" });
		}
		execFileSync("/usr/bin/security", ["create-keychain", "-p", password, keychain], { stdio: "ignore" });
		execFileSync("/usr/bin/security", ["set-keychain-settings", keychain], { stdio: "ignore" });
		execFileSync("/usr/bin/security", ["unlock-keychain", "-p", password, keychain], { stdio: "ignore" });
		execFileSync("/usr/bin/security", ["import", p12, "-k", keychain, "-P", password, "-T", "/usr/bin/codesign"], { stdio: "ignore" });
		execFileSync("/usr/bin/security", ["set-key-partition-list", "-S", "apple-tool:,apple:,codesign:", "-s", "-k", password, keychain], { stdio: "ignore" });
		const identity = findSigningIdentityInKeychain(keychain, LOCAL_SIGNING_COMMON_NAME);
		if (!identity) throw new Error("Imported local signing certificate is not a valid code-signing identity.");
		writeFileSync(passwordFile, `${password}\n`, { mode: 0o600 });
		writeFileSync(shaFile, `${identity}\n`, { mode: 0o600 });
		return { keychain, password, identity };
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
}

function userKeychains() {
	const result = spawnSync("/usr/bin/security", ["list-keychains", "-d", "user"], { encoding: "utf8" });
	if (result.status !== 0) return [];
	return result.stdout.split("\n").map((line) => line.trim().replace(/^"|"$/g, "")).filter(Boolean);
}

function signHelperApp(app) {
	if (process.env.CODE_SIGN_IDENTITY) {
		run("/usr/bin/codesign", ["--force", "--sign", process.env.CODE_SIGN_IDENTITY, "--timestamp=none", app]);
		run("/usr/bin/codesign", ["--verify", "--strict", app]);
		return process.env.CODE_SIGN_IDENTITY;
	}
	const dedicated = ensureDedicatedSigningKeychain();
	if (!dedicated) {
		run("/usr/bin/codesign", ["--force", "--sign", "-", app]);
		run("/usr/bin/codesign", ["--verify", "--strict", app]);
		return "-";
	}
	const originalKeychains = userKeychains();
	const added = !originalKeychains.includes(dedicated.keychain);
	try {
		if (added) {
			execFileSync("/usr/bin/security", ["list-keychains", "-d", "user", "-s", ...originalKeychains, dedicated.keychain], { stdio: "ignore" });
		}
		execFileSync("/usr/bin/security", ["unlock-keychain", "-p", dedicated.password, dedicated.keychain], { stdio: "ignore" });
		run("/usr/bin/codesign", ["--force", "--sign", dedicated.identity, "--keychain", dedicated.keychain, "--timestamp=none", app]);
		run("/usr/bin/codesign", ["--verify", "--strict", app]);
		return dedicated.identity;
	} finally {
		if (added && originalKeychains.length > 0) {
			spawnSync("/usr/bin/security", ["list-keychains", "-d", "user", "-s", ...originalKeychains], { stdio: "ignore" });
		}
		spawnSync("/usr/bin/security", ["lock-keychain", dedicated.keychain], { stdio: "ignore" });
	}
}

/** Compile the pinned commit into `binary` and, on macOS, an ad-hoc signed `app`; copy its skill. */
function compile(source, { binary, app, skill }) {
	const env = buildEnv();
	// ui-harness is on by default, so many Macs meet Go here for the first time: install it with Homebrew.
	if (spawnSync("go", ["version"], { env, stdio: "ignore" }).status !== 0
		&& spawnSync("brew", ["--version"], { env, stdio: "ignore" }).status === 0) {
		run("brew", ["install", "--formula", "--quiet", "go"]);
	}
	if (spawnSync("go", ["version"], { env, stdio: "ignore" }).status !== 0) {
		throw new Error("Building UI Harness needs Go: run `brew install go`.");
	}
	if (app && spawnSync("xcrun", ["--find", "clang"], { env, stdio: "ignore" }).status !== 0) {
		throw new Error("Building UI Harness Mac Tools needs Apple's Command Line Tools: run `xcode-select --install`.");
	}
	if (!existsSync(join(source, ".git"))) {
		mkdirSync(source, { recursive: true });
		run("git", ["-C", source, "init", "--quiet"]);
		run("git", ["-C", source, "remote", "add", "origin", REPOSITORY]);
	}
	run("git", ["-C", source, "fetch", "--quiet", "--depth", "1", "origin", PINNED_COMMIT]);
	run("git", ["-C", source, "-c", "advice.detachedHead=false", "checkout", "--quiet", "--force", PINNED_COMMIT]);
	run("git", ["-C", source, "clean", "-fdxq"]);

	mkdirSync(dirname(binary), { recursive: true });
	run("go", ["-C", join(source, "go"), "build", "-trimpath", "-o", binary, "./cmd/ui-harness"]);
	mkdirSync(skill, { recursive: true });
	copyFileSync(join(source, "go", "internal", "assets", "SKILL.md"), join(skill, "SKILL.md"));
	if (app) {
		const macosDir = join(source, "desktop", "macos");
		run("/bin/sh", [join(macosDir, "build.sh")], { cwd: macosDir, env: { ...env, CODE_SIGN_IDENTITY: "-" } });
		rmSync(app, { recursive: true, force: true });
		run("/usr/bin/ditto", [join(macosDir, "UI Harness Mac Tools.app"), app]);
	}
}

/** Put the prebuilt copy in place. Throws, leaving any installed copy alone, unless it matches its checksum. */
async function download({ binary, app, skill }) {
	if (!PREBUILT || PREBUILT.commit !== PINNED_COMMIT || process.platform !== "darwin" || process.arch !== "arm64") {
		throw new Error("there is no prebuilt copy of this version for this machine");
	}
	const response = await fetch(PREBUILT.url);
	if (!response.ok) throw new Error(`${PREBUILT.url}: HTTP ${response.status}`);
	const archive = Buffer.from(await response.arrayBuffer());
	const sha256 = createHash("sha256").update(archive).digest("hex");
	if (sha256 !== PREBUILT.sha256) throw new Error(`${PREBUILT.url} doesn't match its checksum: got ${sha256}`);
	mkdirSync(rootDir(), { recursive: true });
	// Beside the destination, so that putting each part in place is a rename.
	const temp = mkdtempSync(join(rootDir(), ".download-"));
	try {
		writeFileSync(join(temp, "archive.tar.gz"), archive);
		run("/usr/bin/tar", ["-xzf", join(temp, "archive.tar.gz"), "-C", temp]);
		for (const [name, path] of [["ui-harness", binary], ["UI Harness Mac Tools.app", app], ["skill", skill]]) {
			mkdirSync(dirname(path), { recursive: true });
			rmSync(path, { recursive: true, force: true });
			renameSync(join(temp, name), path);
		}
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
}

async function install(allowCompile = true) {
	const features = readFeatureConfig(join(agentDir, "vibes.json"));
	if (!isFeatureEnabled("ui-harness", features)) return;
	await withLock(async () => {
		if (uiHarnessBuilt()) {
			console.error("UI Harness is current.");
			return;
		}
		const parts = { binary: binaryPath(), app: process.platform === "darwin" ? helperAppPath() : null, skill: skillDir() };
		let how = "Downloaded";
		try {
			await download(parts);
		} catch (error) {
			if (!allowCompile) throw error;
			console.error(`Compiling UI Harness: ${error instanceof Error ? error.message : error}.`);
			how = "Built";
			compile(sourceDir(), parts);
		}
		// Either way the app arrives ad-hoc signed; this Mac's own certificate keeps its permissions.
		const signingIdentity = parts.app ? signHelperApp(parts.app) : null;
		writeFileSync(statePath(), `${JSON.stringify({
			commit: PINNED_COMMIT,
			binary: parts.binary,
			app: parts.app,
			skillDir: parts.skill,
			signingIdentity,
			builtAt: new Date().toISOString(),
		}, null, 2)}\n`);
		console.error(`${how} UI Harness ${PINNED_COMMIT.slice(0, 7)}: ${parts.binary}${parts.app ? ` and ${parts.app}` : ""}.`);
	});
}

/** Compile the archive download() installs. */
function packageArchive(file) {
	const temp = mkdtempSync(join(tmpdir(), "ui-harness-package-"));
	try {
		// The helper app's own minimum; otherwise it would need the build machine's macOS.
		process.env.MACOSX_DEPLOYMENT_TARGET = "14.0";
		const out = join(temp, "out");
		compile(join(temp, "source"), { binary: join(out, "ui-harness"), app: join(out, "UI Harness Mac Tools.app"), skill: join(out, "skill") });
		copyFileSync(join(temp, "source", "LICENSE"), join(out, "LICENSE")); // MIT: goes with every copy
		run("/usr/bin/tar", ["-czf", file, "-C", out, "LICENSE", "ui-harness", "UI Harness Mac Tools.app", "skill"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
	} finally {
		// Go marks its downloaded modules read-only, but they live in its own cache, not here.
		rmSync(temp, { recursive: true, force: true });
	}
	console.log(createHash("sha256").update(readFileSync(file)).digest("hex"));
}

if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) {
	const [action, file] = process.argv.slice(2);
	const actions = {
		install: () => install(),
		download: () => install(false),
		package: async () => packageArchive(resolve(file)),
	};
	if (!Object.hasOwn(actions, action ?? "") || (action === "package") !== Boolean(file)) {
		console.error("usage: ui-harness-helper.mjs install | download | package <file.tar.gz>");
		process.exit(2);
	}
	actions[action]().catch((error) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	});
}
