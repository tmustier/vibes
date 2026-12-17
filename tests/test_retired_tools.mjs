// scripts/retired-tools.mjs removes only what Vibes recorded installing for the removed browser and
// desktop tools and the ChatGPT update job, and the previous night's scripts still find what they call.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const home = realpathSync(mkdtempSync(join(tmpdir(), "vibes-retired-tools-")));
const agent = join(home, ".pi/agent");
// ~/.local/bin, because `vibes chatgpt-update` puts it first on its own PATH.
const bin = join(home, ".local/bin");
// pgrep reports a running Pi, so the test never stops a real helper on this Mac.
mkdirSync(bin, { recursive: true });
writeFileSync(join(bin, "pgrep"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
writeFileSync(join(bin, "pkill"), `#!/bin/sh\ntouch ${JSON.stringify(join(home, "pkill-called"))}\n`, { mode: 0o755 });
writeFileSync(join(bin, "launchctl"), `#!/bin/sh\necho "$*" >>${JSON.stringify(join(home, "launchctl-calls"))}\n`, { mode: 0o755 });
const env = { ...process.env, HOME: home, PI_CODING_AGENT_DIR: agent, PATH: `${bin}:/usr/bin:/bin` };
const node = (...args) => execFileSync(process.execPath, args, { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const retire = () => node(join(root, "scripts/retired-tools.mjs"), "remove");

/** What scripts/pi-computer-use-helper.mjs left after a build. */
function piComputerUseBuild(app) {
	mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
	writeFileSync(join(app, "Contents/MacOS/bridge"), "");
	mkdirSync(join(agent, "vibes-computer-use/source/.git"), { recursive: true });
	writeFileSync(join(agent, "vibes-computer-use.json"), JSON.stringify({ commit: "0".repeat(40), app }));
}

try {
	assert.match(retire(), /Nothing left/, "a Mac that never had them");

	const app = join(home, "Applications/pi-computer-use.app");
	// Things Vibes never recorded making stay.
	const kept = [join(agent, "browser/chrome-for-testing-profile"), join(agent, "background-computer-use"), join(home, ".local/lib/node_modules/surf-cli")];
	for (const dir of kept) mkdirSync(dir, { recursive: true });
	piComputerUseBuild(app);
	assert.match(retire(), /Removed what Vibes installed/);
	for (const path of [app, join(agent, "vibes-computer-use"), join(agent, "vibes-computer-use.json")]) assert.ok(!existsSync(path), path);
	for (const dir of kept) assert.ok(existsSync(dir), dir);
	assert.ok(!existsSync(join(home, "pkill-called")), "a running Pi keeps its helper process");
	assert.match(retire(), /Nothing left/, "runs once");

	// The user's own pi-computer-use package uses the same app: it stays theirs.
	piComputerUseBuild(app);
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ packages: ["git:github.com/injaneity/pi-computer-use"] }));
	assert.match(retire(), /Left .*pi-computer-use\.app/);
	assert.ok(existsSync(app) && !existsSync(join(agent, "vibes-computer-use.json")) && !existsSync(join(agent, "vibes-computer-use")));
	rmSync(join(agent, "settings.json"));

	// A recorded path that isn't the helper app is never removed.
	const other = join(home, "Applications/Other.app");
	piComputerUseBuild(other);
	retire();
	assert.ok(existsSync(other));

	// The ChatGPT update job Vibes wrote, its state and its Sparkle build go; the app is never touched.
	const plist = join(home, "Library/LaunchAgents/ai.vibes.chatgpt-update.plist");
	const chatgptState = [join(agent, "vibes-chatgpt-update.json"), join(agent, "chatgpt-updater/0123/sparkle.app")];
	const writeJob = () => {
		mkdirSync(join(home, "Library/LaunchAgents"), { recursive: true });
		writeFileSync(plist, execFileSync("python3", ["-c", 'import plistlib,sys; sys.stdout.write(plistlib.dumps({"Label": "ai.vibes.chatgpt-update", "ProgramArguments": [sys.argv[1], "chatgpt-update"]}).decode())', join(home, ".local/bin/vibes")]));
	};
	writeJob();
	writeFileSync(chatgptState[0], "{}");
	mkdirSync(chatgptState[1], { recursive: true });
	retire();
	for (const path of [plist, ...chatgptState]) assert.ok(!existsSync(path), path);
	assert.equal(readFileSync(join(home, "launchctl-calls"), "utf8"), `bootout gui/${process.getuid()}/ai.vibes.chatgpt-update\n`);
	// A job of the same name that runs something else is not Vibes'.
	writeFileSync(plist, "<plist><string>my-own-updater</string></plist>");
	retire();
	assert.ok(existsSync(plist));
	assert.equal(readFileSync(join(home, "launchctl-calls"), "utf8").split("\n").length, 2, "no second bootout");
	rmSync(plist);

	// The previous night's `vibes hotfix-check` runs these against the new checkout and must succeed.
	node(join(root, "scripts/surf-runtime.mjs"), "update");
	node(join(root, "scripts/surf-runtime.mjs"), "check");
	node(join(root, "scripts/pi-computer-use-helper.mjs"), "install");
	// A ChatGPT job still loaded runs `vibes chatgpt-update` on the new script: it removes the job.
	writeJob();
	execFileSync("bash", [join(root, "scripts/vibes"), "chatgpt-update"], { env: { ...env, VIBES_UPDATE_LOCKED: "1" }, stdio: "ignore" });
	assert.ok(!existsSync(plist), "the old job's own run takes it away");
	assert.equal(readFileSync(join(home, "launchctl-calls"), "utf8").match(/bootout/g).length, 2, "through the stub, never this Mac's launchd");
	console.log("ok: retired tools cleanup, ChatGPT job removal and the old scripts' entry points");
} finally {
	rmSync(home, { recursive: true, force: true });
}
