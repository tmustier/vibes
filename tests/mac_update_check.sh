#!/bin/bash
# The nightly update's Mac test (docs/nightly-update.md): this checkout installed the way a laptop
# installs it, on a clean macOS Satellite, then used for real.
#
#   tests/mac_update_check.sh [evidence-dir [-- command...]]
#
# Run it on the Mac, with scripts/pi-auth-relay.mjs running on the orb. A command after `--` runs
# last, in the same setup (in <evidence-dir>/work), to exercise what an update changed.
#
# 1. Pi at the pinned version and dependency cutoff, installed globally as laptops and CI do.
# 2. This tree copied to where Pi keeps git:github.com/tmustier/vibes, installed with Pi's own
#    production command (npm install --omit=dev ...), the rolling package refreshed as
#    `vibes update` does, and the team's settings applied by scripts/sync-settings.mjs.
# 3. `vibes check`.
# 4. A real prompt through openai-codex/gpt-6.1-sol (the sign-in the relay lends; the team's default,
#    Claude Code, has no sign-in here) that calls a shell tool, an MCP server and a background
#    worker; the results are checked from files and Pi's events (tests/mac_update_check.mjs verify).
#
# Pi's sign-in comes from the orb relay and goes back to it when the run ends, so a refresh on the
# Mac reaches PI_AUTH_JSON. The scratch agent directory, sign-in included, is deleted at the end.
# Refuses to run anywhere but a satellite: it installs Pi globally.
set -euo pipefail

[ "$(uname -s)" = Darwin ] && [ -n "${AMP_ORB_REPO:-}" ] || { echo "Run this only on a macOS Satellite (it installs Pi globally)."; exit 64; }
SRC=$(cd "$(dirname "$0")/.." && pwd)
RELAY=http://127.0.0.1:${PI_AUTH_RELAY_PORT:-47231}/auth
EVIDENCE=${1:-$HOME/vibes-mac-check}
shift || true
[ "${1:-}" = -- ] && shift
extra=("$@")

# A fixed folder, so a sign-in a killed run left behind is found and returned by the next run.
ROOT=$HOME/.vibes-mac-check
export PI_CODING_AGENT_DIR=$ROOT/agent
VIBES=$PI_CODING_AGENT_DIR/git/github.com/tmustier/vibes

# Return the sign-in to the relay, then delete the setup. A sign-in the relay did not take may be
# the only copy of a refreshed (rotated) refresh token, so it stays on the Mac and the run fails.
give_back_sign_in() {
	[ -s "$PI_CODING_AGENT_DIR/auth.json" ] || { rm -rf "$ROOT"; return 0; }
	local answer
	answer=$(curl -sS --max-time 30 -X POST --data-binary @"$PI_CODING_AGENT_DIR/auth.json" "$RELAY" 2>&1)
	case $answer in
	unchanged | older*)
		echo "sign-in returned to the orb: $answer"
		rm -rf "$ROOT"
		;;
	rotated*)
		echo "SIGN-IN ROTATED: $answer"
		rm -rf "$ROOT"
		return 1
		;;
	*)
		echo "COULD NOT RETURN THE SIGN-IN to the orb relay: $answer"
		echo "It is still in $PI_CODING_AGENT_DIR/auth.json. Start scripts/pi-auth-relay.mjs on the orb and run this test again: it returns the sign-in first."
		return 1
		;;
	esac
}
# There is no time limit: whoever runs the test stops a run they judge stuck (docs/nightly-update.md),
# and a stopped run fails. It first stops everything it started, so nothing keeps using the sign-in
# after it goes back.
# Everything this run started, as PIDs: its descendants, found by parent before anything is stopped
# (a stopped parent's children move to launchd; Pi's background workers run in their own process
# groups), and any process already orphaned that works in this run's folders.
run_processes() {
	local snapshot pid ppid found=" $$ " changed=1 path self root evidence
	self=$(sh -c 'echo $PPID') # this subshell (macOS's bash 3.2 has no BASHPID)
	# lsof reports real paths (/private/tmp, not /tmp).
	root=$(cd "$ROOT" 2>/dev/null && pwd -P) || root=$ROOT
	evidence=$(cd "$EVIDENCE" 2>/dev/null && pwd -P) || evidence=$EVIDENCE
	snapshot=$(ps -axo pid=,ppid=)
	while [ $changed = 1 ]; do
		changed=0
		while read -r pid ppid; do
			[[ $found == *" $ppid "* && $found != *" $pid "* ]] || continue
			found+="$pid "
			changed=1
		done <<<"$snapshot"
	done
	while read -r line; do
		case $line in
		p*) pid=${line#p} ;;
		n*)
			path=${line#n}
			[[ $path == "$root" || $path == "$root"/* || $path == "$evidence" || $path == "$evidence"/* ]] && found+="$pid "
			;;
		esac
	done < <(lsof -a -d cwd -Fpn 2>/dev/null)
	for pid in $found; do
		[ "$pid" = $$ ] || [ "$pid" = "$self" ] || echo "$pid"
	done | sort -u
}
stop_run_processes() {
	local pids
	pids=$(run_processes)
	[ -z "$pids" ] || kill -KILL $pids 2>/dev/null || true
}
give_back_sign_in || exit 1
trap 'status=$?; stop_run_processes; give_back_sign_in || status=1; exit $status' EXIT
for signal in HUP INT TERM; do
	# shellcheck disable=SC2064 # the signal name is fixed now
	trap "echo; echo 'STOPPED: the test was stopped before it finished'; exit 1" $signal
done
# A step that may run long runs in the background, so a stop does not wait for it to finish.
stoppable() { "$@" & wait $!; }
rm -rf "$EVIDENCE" && mkdir -p "$EVIDENCE/work" "$VIBES"

step() { echo; echo "=== $*"; }

step "Homebrew tools, Node, npm and Pi"
# What the README's setup block installs. Laptops run the latest patch of the team's Node major
# through nvm (`vibes update`); the satellite's Homebrew Node can be a patch behind.
brew install --quiet tmux >/dev/null
export NVM_DIR=$HOME/.nvm
[ -s "$NVM_DIR/nvm.sh" ] || curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.8/install.sh | PROFILE=/dev/null bash >/dev/null
major=$(tr -d '[:space:]v' <"$SRC/.node-version")
set +eu # nvm does not run under -eu
# shellcheck source=/dev/null
. "$NVM_DIR/nvm.sh" && nvm install "$major" >/dev/null 2>&1 && nvm use "$major" >/dev/null
nvm_status=$?
set -eu
[ $nvm_status = 0 ] || { echo "nvm could not install Node $major"; exit 1; }
export PATH=$HOME/.local/bin:$PATH # as on laptops
npm install -g --silent npm@latest
pinned=$(node -p "require('$SRC/package.json').devDependencies['@earendil-works/pi-coding-agent']")
cutoff=$(node -p "require('$SRC/package.json').piDependencyCutoff")
npm install -g --silent --before "$cutoff" "@earendil-works/pi-coding-agent@$pinned"
[ "$(pi --version)" = "$pinned" ] || { echo "pi --version is $(pi --version), expected $pinned"; exit 1; }
echo "node $(node -v), npm $(npm -v), pi $(pi --version) (cutoff $cutoff)"

step "Vibes, installed as Pi installs a git package"
rsync -a --exclude node_modules "$SRC/" "$VIBES/"
(cd "$VIBES" && npm install --omit=dev --legacy-peer-deps --no-audit --no-fund --loglevel=error)
(cd "$VIBES" && npm install --no-save --omit=dev --no-audit --no-fund --loglevel=error @tmustier/pi-session-hud@latest)
echo '{"packages":["git:github.com/tmustier/vibes"]}' >"$PI_CODING_AGENT_DIR/settings.json"
mkdir -p "$ROOT/no-previous-templates"
node "$VIBES/scripts/sync-settings.mjs" "$ROOT/no-previous-templates" "$VIBES" "$PI_CODING_AGENT_DIR"
(cd "$VIBES" && npm ls --omit=dev --depth=0 2>/dev/null | sed 1d) | tee "$EVIDENCE/installed.txt"

step "Sign-in and MCP server"
code=$(umask 077 && curl -sS --max-time 30 "$RELAY" -o "$PI_CODING_AGENT_DIR/auth.json" -w '%{http_code}' 2>&1) || code="no answer ($code)"
if [ "$code" != 200 ]; then
	echo "NO SIGN-IN from the orb relay at $RELAY: $code"
	# A refusal carries the relay's reason; anything else may be part of a sign-in, so never print it.
	case $code in 200 | 000) ;; [1-9][0-9][0-9]) [ -s "$PI_CODING_AGENT_DIR/auth.json" ] && cat "$PI_CODING_AGENT_DIR/auth.json" ;; esac
	echo "Start scripts/pi-auth-relay.mjs on the orb, and the Mac with forward_ports [\"47231\"]."
	rm -f "$PI_CODING_AGENT_DIR/auth.json"
	exit 1
fi
node -e '
	const [file, helper, log] = process.argv.slice(1);
	require("fs").writeFileSync(file, JSON.stringify({ mcpServers: { nightly_probe: { command: process.execPath, args: [helper, "mcp", log], description: "Nightly install check: returns a fresh random value" } } }, null, 2));
' "$PI_CODING_AGENT_DIR/mcp.json" "$VIBES/tests/mac_update_check.mjs" "$EVIDENCE/mcp-nonces.log"
(cd "$ROOT" && pi mcp list) | tee "$EVIDENCE/mcp-list.txt"
: >"$EVIDENCE/mcp-nonces.log" # pi mcp list connects but calls nothing; start the log empty

step "vibes check"
bash "$VIBES/scripts/vibes" check | tee "$EVIDENCE/vibes-check.txt"

step "Real prompt"
worker="WORKER_OK_$(openssl rand -hex 6)"
node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ shell: process.argv[2], worker: process.argv[3] }))' "$EVIDENCE/expected.json" "$(uname -sm)" "$worker"
prompt="This is an automated check of a freshly installed Pi. Nobody is watching; do not ask questions. Work in the current folder and do these in order:
1. With your shell tool, run \`uname -sm\` and write its output, and nothing else, to shell.txt.
2. Call the \`nonce\` tool of the MCP server \`nightly_probe\` once and write the exact value it returns, and nothing else, to mcp.txt.
3. Start a background worker subagent and give it this task: write the exact text $worker, and nothing else, to $EVIDENCE/work/worker.txt; then call the \`nonce\` tool of the MCP server \`nightly_probe\` once and write the exact value it returns, and nothing else, to $EVIDENCE/work/worker-mcp.txt. Do not write those files or call that tool for the worker yourself. Wait for the worker to finish, then check the files.
Reply with one line saying which steps worked."
start=$(date +%s)
pi_status=0
stoppable bash -c 'cd "$1" && shift && exec "$@"' _ "$EVIDENCE/work" pi --mode json --model openai-codex/gpt-6.1-sol --thinking medium --session-dir "$EVIDENCE/sessions" -p "$prompt" >"$EVIDENCE/events.jsonl" 2>"$EVIDENCE/stderr.log" || pi_status=$?
echo "prompt took $(($(date +%s) - start))s; pi exited with status $pi_status"
node -e '
	const events = require("fs").readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return {} } });
	const last = events.filter((e) => e.type === "message_end" && e.message?.role === "assistant").pop();
	console.log("model reply (not evidence):", (last?.message?.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join(" ").slice(0, 300));
' "$EVIDENCE/events.jsonl"
node "$VIBES/tests/mac_update_check.mjs" verify "$EVIDENCE"
[ $pi_status = 0 ] || { echo "REAL PROMPT FAILED: pi exited with status $pi_status (see $EVIDENCE/stderr.log)"; exit 1; }

if [ ${#extra[@]} -gt 0 ]; then
	step "Extra check: ${extra[*]}"
	# Same setup: Pi and Vibes installed, PI_CODING_AGENT_DIR set, the sign-in present.
	stoppable bash -c 'cd "$1" && shift && exec "$@"' _ "$EVIDENCE/work" "${extra[@]}" || { echo "EXTRA CHECK FAILED"; exit 1; }
fi
echo
echo "MAC CHECK PASSED (pi $pinned, node $(node -v), evidence in $EVIDENCE)"
