// scripts/bump-claude: one command moves the template and records the upgrade for existing settings.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "vibes-bump-claude-"));
const files = ["settings.template.json", "lib/model-successors.json"];
const read = (file) => readFileSync(join(root, file), "utf8");
const bump = (...args) => spawnSync(process.execPath, ["scripts/bump-claude", "--no-check", ...args], { encoding: "utf8", env: { ...process.env, VIBES_BUMP_ROOT: root } });
try {
	mkdirSync(join(root, "lib"));
	for (const file of files) cpSync(file, join(root, file));
	const before = read(files[0]);
	const old = /claude-opus-[\d-]+\d/.exec(before)[0];

	assert.equal(bump("claude-opus-98").status, 0);
	assert.equal(read(files[0]), before.replaceAll(old, "claude-opus-98"), "every reference moves, nothing else");
	assert.equal(JSON.parse(read(files[1]))[old], "claude-opus-98");

	// The next release chains; going back leaves no loop.
	assert.equal(bump("claude-opus-98-1").status, 0);
	assert.equal(JSON.parse(read(files[1]))["claude-opus-98"], "claude-opus-98-1");
	assert.equal(bump("claude-opus-98").status, 0);
	const successors = JSON.parse(read(files[1]));
	assert.equal(successors["claude-opus-98-1"], "claude-opus-98");
	assert.equal(successors["claude-opus-98"], undefined);

	for (const args of [[], ["opus"], ["claude-opus-98"], ["claude-unknown-1"]]) assert.notEqual(bump(...args).status, 0, args.join(" "));
	console.log("bump-claude: ok");
} finally {
	rmSync(root, { recursive: true, force: true });
}
