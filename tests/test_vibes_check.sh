#!/bin/bash
# vibes check must report what Pi shows at startup: a skill conflict (Pi starts), a tool
# conflict (Pi exits), and failures that arrive after a quiet screen. Needs tmux and `npm install --omit=dev`.
set -u
cd "$(dirname "$0")/.."
export PI_CODING_AGENT_DIR=$(mktemp -d)
# A scratch home: Pi also loads ~/.agents/skills, where Vibes links the installed copy's skills.
real_home=$HOME
export HOME=$(mktemp -d)
export PATH="$real_home/.local/bin:$PATH"
trap 'rm -rf "$PI_CODING_AGENT_DIR" "$HOME"' EXIT
printf '{"packages":["%s"]}\n' "$PWD" >"$PI_CODING_AGENT_DIR/settings.json"

[ "$(scripts/vibes check --help)" = 'usage: vibes check [dir]' ] || { echo 'FAIL check --help'; exit 1; }

# The gog warning reads configuration only and never changes credentials or fails the check.
source scripts/vibes
(
	uname() { echo Darwin; }
	gog() {
		[ "$*" = 'auth keyring --plain --no-input' ] || { echo 'unexpected gog command' >&2; exit 1; }
		printf 'keyring_backend\t%s\n' "$gog_backend"
	}
	for gog_backend in auto keychain; do
		output=$(check_gog_keyring) || exit 1
		grep -q 'WARNING: gog uses macOS Keychain' <<<"$output" &&
			grep -q 'docs/gog-credentials.md' <<<"$output" || { echo "FAIL gog $gog_backend warning"; exit 1; }
	done
	gog_backend=file
	[ -z "$(check_gog_keyring)" ] || { echo 'FAIL gog file backend warning'; exit 1; }
	uname() { echo Linux; }
	gog_backend=auto
	[ -z "$(check_gog_keyring)" ] || { echo 'FAIL gog warning outside macOS'; exit 1; }
) || exit 1

# expect_problem <name> <pattern>...
expect_problem() {
	local name=$1 pattern output
	shift
	if output=$(scripts/vibes check); then echo "FAIL $name: reported a clean start"; exit 1; fi
	for pattern in "$@"; do
		grep -q "$pattern" <<<"$output" || { echo "FAIL $name: missing $pattern in:"; echo "$output"; exit 1; }
	done
}

mkdir -p "$PI_CODING_AGENT_DIR/skills" && cp -R skills/visual-verify "$PI_CODING_AGENT_DIR/skills/"
expect_problem "skill conflict" '"visual-verify" collision'
rm -rf "$PI_CODING_AGENT_DIR/skills"

mkdir -p "$PI_CODING_AGENT_DIR/extensions" "$PI_CODING_AGENT_DIR/lib"
cp extensions/papercut.ts "$PI_CODING_AGENT_DIR/extensions/"
cp lib/feature.ts lib/features.ts lib/fleet-settings.ts lib/ui-harness.ts "$PI_CODING_AGENT_DIR/lib/"
expect_problem "tool conflict" 'Pi exited while starting' 'Tool "papercut" conflicts'
rm -rf "$PI_CODING_AGENT_DIR/extensions" "$PI_CODING_AGENT_DIR/lib"

# A named opt-out of the internal readiness wrapper must not hang the check.
printf '{"features":{"vibes-check":false}}\n' >"$PI_CODING_AGENT_DIR/vibes.json"
scripts/vibes check || { echo 'FAIL readiness feature opt-out'; exit 1; }
rm "$PI_CODING_AGENT_DIR/vibes.json"

# Failures that arrive late must not be missed: a slow extension, then a slow session_start handler.
# Each delay keeps the screen quiet for more than twice as long as the check waits for a quiet screen (2 seconds).
mkdir -p "$PI_CODING_AGENT_DIR/extensions"
cat >"$PI_CODING_AGENT_DIR/extensions/late.ts" <<'TS'
export default async function () {
	await new Promise((resolve) => setTimeout(resolve, 5000));
	throw new Error("late extension failure");
}
TS
expect_problem "slow extension" 'late extension failure'
cat >"$PI_CODING_AGENT_DIR/extensions/late.ts" <<'TS'
export default function (pi) {
	pi.on("session_start", async (_event, ctx) => {
		await new Promise((resolve) => setTimeout(resolve, 5000));
		ctx.ui.notify("late session_start failure", "error");
	});
}
TS
expect_problem "slow session_start" 'late session_start failure'

# The check must not start a live Slack broker. The stub decides as slack-bridge's runtime-mode.ts does.
mv "$PI_CODING_AGENT_DIR/extensions/late.ts" "$PI_CODING_AGENT_DIR/late.ts"
cat >"$PI_CODING_AGENT_DIR/extensions/bridge.ts" <<'TS'
import { existsSync } from "node:fs";
export default function (pi) {
	pi.on("session_start", (_event, ctx) => {
		const { PINET_BROKER_MANAGED: managed, PINET_SOCKET_PATH: socket } = process.env;
		if (managed !== "1" || !socket || existsSync(socket)) ctx.ui.notify("slack-bridge went live", "error");
	});
}
TS
scripts/vibes check || { echo 'FAIL the check started slack-bridge'; exit 1; }
rm "$PI_CODING_AGENT_DIR/extensions/bridge.ts"
mv "$PI_CODING_AGENT_DIR/late.ts" "$PI_CODING_AGENT_DIR/extensions/late.ts"

# The first start after a Pi upgrade (an old lastChangelogVersion) prints every newer changelog entry,
# hundreds of lines that quote errors Pi fixed. In fullscreen, the template's mode, the check saw only
# the last screen: an error printed before the notes scrolled away, and changelog lines were reported.
printf '{"packages":["%s"],"lastChangelogVersion":"1.0.0","tuiMode":"fullscreen"}\n' "$PWD" >"$PI_CODING_AGENT_DIR/settings.json"
expect_problem "error before a long changelog" 'late session_start failure'
rm -rf "$PI_CODING_AGENT_DIR/extensions"
printf '{"packages":["%s"],"lastChangelogVersion":"1.0.0","tuiMode":"fullscreen"}\n' "$PWD" >"$PI_CODING_AGENT_DIR/settings.json"
output=$(scripts/vibes check) || { echo 'FAIL changelog after an upgrade reported as a problem:'; echo "$output"; exit 1; }
printf '{"packages":["%s"]}\n' "$PWD" >"$PI_CODING_AGENT_DIR/settings.json"

# In a checkout of a package the user also installs (a workspace repository), Pi uses the checkout's
# copy of each skill: not a problem. The same skill at another path in the package still is, and so
# is the same path in another package. The screens are as Pi prints them: the kept path resolved,
# the skipped ones as configured.
source scripts/vibes
work=$PI_CODING_AGENT_DIR/work
mkdir -p "$work/checkout" "$work/package" "$work/other"
echo '{"name":"probe-package"}' | tee "$work/checkout/package.json" >"$work/package/package.json"
echo '{"name":"other-package"}' >"$work/other/package.json"
checkout=$(cd "$work/checkout" && pwd -P)
skill=.agents/skills/probe-skill/SKILL.md
# expect_collision <name> <reported: yes or no> <skipped path>...
expect_collision() {
	local name=$1 want=$2 output
	shift 2
	output=$({
		printf '[Skill conflicts]\n  "probe-skill" collision:\n    ✓ auto (project) %s\n' "$checkout/$skill"
		printf '    ✗ %s (skipped)\n' "$@"
		echo
	} | startup_problems "$checkout")
	[ "$([ -n "$output" ] && echo yes || echo no)" = "$want" ] || { echo "FAIL $name: expected reported=$want, got:"; echo "$output"; exit 1; }
}
expect_collision "checkout of an installed package" no "$work/package/$skill"
expect_collision "same skill at another path" yes "$work/package/.claude/skills/probe-skill/SKILL.md"
expect_collision "same path in another package" yes "$work/other/$skill"
expect_collision "two skipped copies, one foreign" yes "$work/package/$skill" "$work/other/$skill"

# How the screen around a changelog is read: errors before and after it count, its own lines and an
# Extension Updates block do not, and the blank lines Pi prints before an error don't hide it.
rule=$(printf '─%.0s' $(seq 1 40))
changelog_screen=$(printf '%s\n' '' '' ' Error: before the notes' '' "$rule" " What's New" '' ' [1.8.0] - 2026-12-03' \
	' - Fixed codemode scripts failing with SyntaxError: invalid redefinition of parameter name' '' \
	' Extension Updates' ' - Fixed a Failed to load message' "$rule" '' ' Error: after the notes')
output=$(startup_problems "$checkout" <<<"$changelog_screen")
[ "$output" = "$(printf ' Error: before the notes\n Error: after the notes')" ] || { echo 'FAIL reading a screen with a changelog:'; echo "$output"; exit 1; }

# Configured MCP servers with 0 loaded tools produce a non-fatal warning in vibes check and never fail it.
printf '{"mcpServers":{"dead-mcp":{"url":"http://127.0.0.1:1/mcp","timeout":2},"off-mcp":{"url":"http://127.0.0.1:1/mcp","enabled":false}}}\n' >"$PI_CODING_AGENT_DIR/mcp.json"
output=$(scripts/vibes check) || { echo "FAIL dead MCP server must not fail vibes check:"; echo "$output"; exit 1; }
grep -q 'WARNING: MCP servers configured with 0 loaded tools.*dead-mcp' <<<"$output" || { echo "FAIL missing dead MCP warning in:"; echo "$output"; exit 1; }
grep -q 'off-mcp' <<<"$output" && { echo "FAIL disabled MCP server warned in:"; echo "$output"; exit 1; }
rm -f "$PI_CODING_AGENT_DIR/mcp.json"
echo ok
