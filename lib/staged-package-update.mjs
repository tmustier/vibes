// Vibes' updater owns the lock. Pi's Git updater and npm may delete dependencies before a
// download succeeds, so neither may operate on the directory Pi sessions are loading from.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const swapScript = fileURLToPath(new URL("../scripts/swap-package-directories.py", import.meta.url));

function run(command, args, cwd) {
	const result = spawnSync(command, args, { cwd, stdio: "inherit" });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`${command} failed (${result.signal ?? result.status})`);
}

function copyInstall(from, to) {
	// A worktree .git file (or shared object store) would let the staged updater mutate live Git
	// state. Managed Pi clones have their own .git directory; fail closed for other layouts.
	const git = join(from, ".git");
	if (lstatSync(git).isFile() || existsSync(join(git, "worktrees"))) {
		throw new Error(`Cannot stage a shared Git checkout: ${from}. Vibes cannot replace a checkout used by other worktrees. Run git worktree list there. ` +
			"Use a standalone clone for Vibes, or save your work and use git worktree remove <path> only for finished linked worktrees. " +
			"Retry vibes update from the main checkout once it has no linked worktrees.");
	}
	if (!lstatSync(from).isDirectory() || !lstatSync(git).isDirectory() ||
		lstatSync(join(from, ".git", "objects")).isSymbolicLink() ||
		lstatSync(join(from, "node_modules"), { throwIfNoEntry: false })?.isSymbolicLink() ||
		existsSync(join(git, "commondir")) ||
		existsSync(join(from, ".git", "objects", "info", "alternates"))) {
		throw new Error(`Cannot stage a shared Git checkout: ${from}. Use a standalone clone with its own Git data and node_modules, then retry vibes update.`);
	}
	cpSync(from, to, { recursive: true, verbatimSymlinks: true });
	const check = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: to, encoding: "utf8" });
	if (check.status !== 0 || realpathSync(check.stdout.trim()) !== realpathSync(to)) {
		throw new Error(`Staged Git checkout is not self-contained: ${from}`);
	}
}

function promote(staged, live) {
	mkdirSync(dirname(live), { recursive: true });
	if (existsSync(live)) {
		// One renamex_np(RENAME_SWAP): readers see either complete tree, never new source with old
		// dependencies or a missing installed path. The old tree is removed by staging cleanup.
		run("python3", [swapScript, staged, live]);
	} else {
		renameSync(staged, live);
	}
}

async function loadPi(piCommand) {
	let root = dirname(realpathSync(piCommand));
	const isPi = (dir) => existsSync(join(dir, "package.json")) && JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).name === "@earendil-works/pi-coding-agent";
	while (!isPi(root)) {
		if (dirname(root) === root) throw new Error(`no Pi package above ${piCommand}`);
		root = dirname(root);
	}
	return import(pathToFileURL(join(root, "dist", "index.js")).href);
}

export async function updateGitPackage(piCommand, source) {
	const { DefaultPackageManager, getAgentDir, SettingsManager } = await loadPi(piCommand);
	const agentDir = resolve(getAgentDir());
	const cwd = homedir();
	const settings = SettingsManager.create(cwd, agentDir);
	const manager = new DefaultPackageManager({ cwd, agentDir, settingsManager: settings });
	if (!manager.getPackageIdentity(source, "user").startsWith("git:")) {
		throw new Error(`Vibes staged updates require a Git package: ${source}`);
	}
	const live = manager.getInstalledPath(source, "user");
	mkdirSync(agentDir, { recursive: true });
	const scratch = mkdtempSync(join(live ? dirname(live) : agentDir, ".vibes-package-stage-"));
	try {
		// Only this source and the user's package-manager command enter memory. No settings or
		// credentials are copied or persisted in the isolated agent directory.
		const stagedManager = new DefaultPackageManager({ cwd, agentDir: scratch,
			settingsManager: SettingsManager.inMemory({ packages: [source], npmCommand: settings.getNpmCommand() }) });
		if (live) {
			const rel = relative(agentDir, live);
			if (!rel.startsWith(`git${sep}`) || isAbsolute(rel) || rel.split(sep).includes("..")) throw new Error(`Not a managed Git install: ${live}`);
			const staged = join(scratch, rel);
			copyInstall(live, staged);
			const marker = join(dirname(live), `.${basename(live)}.pi-update-incomplete`);
			if (existsSync(marker)) cpSync(marker, join(dirname(staged), basename(marker)));
		}
		await stagedManager.update(source);
		const staged = stagedManager.getInstalledPath(source, "user");
		if (!staged) throw new Error(`Package was not installed: ${source}`);
		const markerName = `.${basename(staged)}.pi-update-incomplete`;
		if (existsSync(join(dirname(staged), markerName))) throw new Error(`Package update is incomplete: ${source}`);
		const target = live ?? join(agentDir, relative(scratch, staged));
		promote(staged, target);
		rmSync(join(dirname(target), markerName), { force: true });
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

export function refreshRollingPackages(directory) {
	const live = realpathSync(directory);
	const scratch = mkdtempSync(join(dirname(live), ".vibes-package-stage-"));
	try {
		const staged = join(scratch, basename(live));
		copyInstall(live, staged);
		run("npm", ["install", "--no-save", "--omit=dev", "codex-computer-use-mcp@latest", "@tmustier/pi-session-hud@latest"], staged);
		promote(staged, live);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const [action, ...args] = process.argv.slice(2);
	if (action === "copy") {
		try { copyInstall(...args); }
		catch (error) {
			console.error(error.message);
			process.exitCode = 1;
		}
	} else if (action === "git") await updateGitPackage(...args);
	else if (action === "rolling") refreshRollingPackages(...args);
	else throw new Error(`Unknown staged package update: ${action}`);
}
