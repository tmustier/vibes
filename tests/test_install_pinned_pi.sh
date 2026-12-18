#!/bin/bash
# Exercise the real installer without touching any user/global install.
set -euo pipefail
cd "$(dirname "$0")/.."
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
node_dir=$(dirname "$(command -v node)")
export HOME=$scratch/home
export PI_CODING_AGENT_DIR=$HOME/.pi/agent
mkdir -p "$HOME/.pi/agent"
source scripts/vibes
VIBES=$scratch/vibes
mkdir -p "$VIBES" "$scratch/prefix/bin"
cutoff=2026-10-13T17:28:06Z
printf '{"devDependencies":{"@earendil-works/pi-coding-agent":"1.2.0"},"piDependencyCutoff":"%s"}\n' "$cutoff" >"$VIBES/package.json"
fake_bin=$scratch/prefix/bin/pi
printf '#!/bin/bash\necho 1.1.0\n' >"$fake_bin"
chmod +x "$fake_bin"
pi_bins() { [ ! -e "$fake_bin" ] || echo "$fake_bin"; [ ! -e "${second_bin:-}" ] || echo "$second_bin"; }
pi_bin() { local bin; bin=$(pi_bins | head -1); [ -n "$bin" ] && echo "$bin"; }
npm() {
	printf '%s\n' "$@" >"$scratch/npm-args"
	local prefix=$scratch/prefix
	[ "$3" != --prefix ] || prefix=$4
	printf '#!/bin/bash\necho 1.2.0\n' >"$prefix/bin/pi"
	chmod +x "$prefix/bin/pi"
}
expect() {
	printf '%s\n' "$@" >"$scratch/expected"
	cmp "$scratch/expected" "$scratch/npm-args"
}
install_pinned_pi
expect install -g --prefix "$scratch/prefix" --before "$cutoff" @earendil-works/pi-coding-agent@1.2.0
rm "$scratch/npm-args"
install_pinned_pi
[ ! -e "$scratch/npm-args" ] # Already-installed Pi is left alone.
rm "$fake_bin"
install_pinned_pi
expect install -g --before "$cutoff" @earendil-works/pi-coding-agent@1.2.0

# A second copy on PATH (a user's ~/.local/bin ahead of nvm) is brought to the pin, not left behind.
mkdir -p "$scratch/local/bin"
second_bin=$scratch/local/bin/pi
printf '#!/bin/bash\necho 1.0.3\n' >"$second_bin"
chmod +x "$second_bin"
install_pinned_pi
expect install -g --prefix "$scratch/local" --before "$cutoff" @earendil-works/pi-coding-agent@1.2.0
[ "$("$second_bin" --version)" = 1.2.0 ]
rm "$second_bin"
unset second_bin

# An npm-linked Pi moves by switching its link to a version installed beside it, so a session
# started on the old version keeps its files. The old version goes once no session predates the move.
mkdir -p "$scratch/linked/bin" "$scratch/linked/lib/node_modules/@earendil-works/pi-coding-agent"
printf '#!/bin/bash\necho 1.1.0\n' >"$scratch/linked/lib/node_modules/@earendil-works/pi-coding-agent/cli.js"
chmod +x "$scratch/linked/lib/node_modules/@earendil-works/pi-coding-agent/cli.js"
ln -s ../lib/node_modules/@earendil-works/pi-coding-agent/cli.js "$scratch/linked/bin/pi"
linked_npm() {
	printf '%s\n' "$@" >"$scratch/npm-args"
	local version=${!#} pkg=$4/lib/node_modules/@earendil-works/pi-coding-agent
	mkdir -p "$pkg" "$4/bin"
	printf '#!/bin/bash\necho %s\n' "${version##*@}" >"$pkg/cli.js"
	chmod +x "$pkg/cli.js"
	ln -sfn ../lib/node_modules/@earendil-works/pi-coding-agent/cli.js "$4/bin/pi"
}
npm() { linked_npm "$@"; }
pi_bins() { echo "$scratch/linked/bin/pi"; }
session_started=""
pgrep() { [ -z "$session_started" ] || echo 4242; }
ps() { LC_ALL=C date -r "$session_started" '+%a %b %e %T %Y'; }
store=$scratch/linked/lib/vibes-pi
install_pinned_pi
expect install -g --prefix "$store/1.2.0" --before "$cutoff" @earendil-works/pi-coding-agent@1.2.0
[ "$("$scratch/linked/bin/pi" --version)" = 1.2.0 ]
[ "$(cat "$scratch/linked/lib/node_modules/@earendil-works/pi-coding-agent/cli.js")" = $'#!/bin/bash\necho 1.1.0' ] # never replaced in place
printf '{"devDependencies":{"@earendil-works/pi-coding-agent":"1.3.0"},"piDependencyCutoff":"%s"}\n' "$cutoff" >"$VIBES/package.json"
session_started=$(($(date +%s) - 60))
install_pinned_pi
[ "$("$scratch/linked/bin/pi" --version)" = 1.3.0 ]
[ -x "$store/1.2.0/bin/pi" ] # a session started on 1.2.0 is still open, so 1.2.0 stays
session_started=$(($(date +%s) + 60))
install_pinned_pi
[ ! -e "$store/1.2.0" ] && [ -x "$store/1.3.0/bin/pi" ] # every session predating the move closed
session_started=""
unset -f pgrep ps
printf '{"devDependencies":{"@earendil-works/pi-coding-agent":"1.2.0"},"piDependencyCutoff":"%s"}\n' "$cutoff" >"$VIBES/package.json"
pi_bins() { [ ! -e "$fake_bin" ] || echo "$fake_bin"; }
npm() {
	printf '%s\n' "$@" >"$scratch/npm-args"
	local prefix=$scratch/prefix
	[ "$3" != --prefix ] || prefix=$4
	printf '#!/bin/bash\necho 1.2.0\n' >"$prefix/bin/pi"
	chmod +x "$prefix/bin/pi"
}

# Pi's own installer copy (install/current-version) moves to the pin from Pi's locked release files.
managed=$PI_CODING_AGENT_DIR/install
mkdir -p "$managed/releases/1.1.0/node_modules/.bin"
echo '{"kind":"pi-managed-install"}' >"$managed/managed-install.json"
echo 1.1.0 >"$managed/current-version"
printf '#!/bin/bash\necho 1.2.0\n' >"$fake_bin"
curl() { local out; while [ $# -gt 0 ]; do [ "$1" != -o ] || out=$2; shift; done; echo '{}' >"$out"; echo "${out##*/}" >>"$scratch/curl"; }
npm() {
	[ "$1" = ci ] || return 1
	mkdir -p node_modules/.bin && printf '#!/bin/bash\necho 1.2.0\n' >node_modules/.bin/pi && chmod +x node_modules/.bin/pi
}
install_pinned_pi
[ "$(cat "$managed/current-version")" = 1.2.0 ]
[ "$("$managed/releases/1.2.0/node_modules/.bin/pi" --version)" = 1.2.0 ]
[ -d "$managed/releases/1.1.0" ] # sessions started on 1.1.0 keep their files
[ "$(sort "$scratch/curl" | tr '\n' ' ')" = 'metadata.json package-lock.json package.json ' ]
[ -z "$(ls "$managed/staging")" ]
rm "$scratch/curl"
install_pinned_pi
[ ! -e "$scratch/curl" ] # already on the pin
rm -rf "$managed"
unset -f curl
npm() {
	printf '%s\n' "$@" >"$scratch/npm-args"
	local prefix=$scratch/prefix
	[ "$3" != --prefix ] || prefix=$4
	printf '#!/bin/bash\necho 1.2.0\n' >"$prefix/bin/pi"
	chmod +x "$prefix/bin/pi"
}

# A previous night's script hands over to cmd_update with these exact variables.
# Keep its real Pi installation, stubbing only unrelated machine-wide operations.
printf '#!/bin/bash\necho 1.1.0\n' >"$fake_bin"
mkdir -p "$VIBES/scripts" "$scratch/previous"
printf 'test guidance\n' >"$VIBES/AGENTS.template.md"
for file in settings subagent-config web-search; do echo '{}' >"$VIBES/$file.template.json"; done
printf '#!/bin/bash\nexit 0\n' >"$VIBES/scripts/inventory"
chmod +x "$VIBES/scripts/inventory"
cp "$VIBES/scripts/inventory" "$VIBES/scripts/usage-telemetry"
cp "$VIBES/scripts/inventory" "$VIBES/scripts/work-shape-telemetry"
cp scripts/refresh "$VIBES/scripts/refresh"
STATUS_FILE=$scratch/status NOTES_FILE=$scratch/notes LOG_FILE=$scratch/log
VIBES_UPDATE_LOCKED=1 VIBES_UPDATE_CONTINUED=1 VIBES_UPDATE_PREVIOUS=$scratch/previous VIBES_UPDATE_RESULTS=$'packages\tok\t'
for f in load_nvm ensure_claude_code ensure_amp refresh_rolling_packages sync_settings update_helpers update_terminal_browser update_workspace update_ui_harness update_agent_skills remove_retired_tools install_update_job install_hotfix_job install_refresh_job update_repo cmd_check osascript sync_mcp_broker; do eval "$f() { :; }"; done
# HOME is scratch here, so a job loaded into the real launchd session would point at a deleted folder.
launchctl() { echo "$*" >>"$scratch/launchctl"; }
cmd_update >/dev/null
[ ! -e "$scratch/launchctl" ]
expect install -g --prefix "$scratch/prefix" --before "$cutoff" @earendil-works/pi-coding-agent@1.2.0

# The hotfix path also reaches the same real installer with the cutoff in the downloaded package.
printf '#!/bin/bash\necho 1.1.0\n' >"$fake_bin"
HOTFIX_FILE=$scratch/hotfix
latest_hotfix() { echo hotfix-test; }
pi_running() { return 1; }
update_vibes_packages() { :; }
git() {
	case "$*" in
		*' show '*) cat "$VIBES/package.json" ;;
		*' tag '*) echo 'Test cutoff' ;;
	esac
}
load_nvm() { export PATH="$node_dir:$PATH"; }
log_output() { :; }
cmd_hotfix_check >/dev/null
expect install -g --prefix "$scratch/prefix" --before "$cutoff" @earendil-works/pi-coding-agent@1.2.0
[ "$(cat "$HOTFIX_FILE")" = hotfix-test ]
[ ! -e "$scratch/launchctl" ]

echo 'ok: cutoff, existing prefix, no Pi wrapper, already-installed Pi, fresh install, second copy, linked install beside open sessions, Pi installer copy, nightly handover and hotfix'
