#!/bin/bash
# vibes inventory must describe what Pi really loaded, including skills that bundled packages add
# at startup, with tools and commands credited to the package behind each Vibes wrapper.
# A filtered personal package does not hide the bundle, and two wrappers of one package can make
# different decisions. Needs tmux and `npm install --omit=dev`.
set -u
# Run through a symlink, as macOS /tmp is one: wrappers must still be credited to their packages.
scratch_home=$(mktemp -d)
ln -s "$(cd "$(dirname "$0")/.." && pwd -P)" "$scratch_home/vibes"
cd "$scratch_home/vibes"
export PI_CODING_AGENT_DIR=$(mktemp -d)
# Run apart from this Mac's own setup: skills in ~/.agents/skills collide with the bundle's, and a
# Pi started from a subagent inherits PI_SUBAGENT_CHILD, which stops pi-subagents registering tools.
trap 'rm -rf "$PI_CODING_AGENT_DIR" "$scratch_home"' EXIT
export HOME=$scratch_home
unset PI_SUBAGENT_CHILD PI_SUBAGENT_PARENT_SESSION PI_SUBAGENT_RUNNER_PID PI_ASYNC_NATIVE_RUNNER
cat >"$PI_CODING_AGENT_DIR/settings.json" <<JSON
{"packages": ["$PWD",
	{"source": "$PWD/node_modules/mitsupi", "extensions": [], "skills": [], "prompts": [], "themes": []},
	{"source": "$PWD/node_modules/pine-of-glass", "extensions": ["extensions/pi-traceline/index.ts"], "skills": [], "prompts": []}
]}
JSON
# Explicit collection must work even if users opt out of internal helper wrappers.
printf '%s\n' '{"features":{"inventory":false,"vibes-check":false}}' >"$PI_CODING_AGENT_DIR/vibes.json"
output=$(scripts/vibes inventory) || { echo "FAIL: vibes inventory exited non-zero:"; echo "$output"; exit 1; }
node -e '
	const assert = require("node:assert/strict");
	const inventory = JSON.parse(process.argv[1]);
	const tmux = inventory.skills.find((skill) => skill.name === "tmux");
	assert.ok(tmux?.inContext && tmux.from === "Vibes (mitsupi)", `tmux skill: ${JSON.stringify(tmux)}`);
	assert.equal(inventory.tools.find((tool) => tool.name === "subagent")?.from, "Vibes (pi-subagents)");
	assert.ok(inventory.tools.some((tool) => !tool.active), "no inactive tools reported");
	const sections = inventory.context.sections.map((section) => section.id);
	for (const id of ["system", "skills", "tools"]) assert.ok(sections.includes(id), `context section ${id} missing: ${sections}`);
	for (const [wrapper, steppedAside] of [["tmux", false], ["whimsical", false], ["contextimate", false], ["traceline", true]]) {
		const entry = inventory.extensions.find((item) => item.from === "Vibes" && item.path === `extensions/${wrapper}.ts`);
		assert.equal(entry?.bundles.steppedAside, steppedAside, wrapper);
	}
' "$output" || exit 1
echo ok
