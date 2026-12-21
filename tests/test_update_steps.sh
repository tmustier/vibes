#!/bin/bash
# The update lock, Node checks and log of `vibes update`.
set -u
cd "$(dirname "$0")/.."
source scripts/vibes
scratch=$(mktemp -d)
export PI_CODING_AGENT_DIR=$scratch/agent
export VIBES_APP_PATH="$scratch/Applications/Vibes.app"
mkdir -p "$PI_CODING_AGENT_DIR"
trap 'pkill -f "$scratch/" 2>/dev/null; rm -rf "$scratch"' EXIT
failures=0
check() { if eval "$2"; then :; else echo "FAIL: $1"; failures=$((failures + 1)); fi; }
LOCK_FILE=$scratch/lock
# Test processes are scripts in $scratch, so matching their path finds only this test's processes.
printf '#!/bin/bash\nsleep "$1"\n' >"$scratch/leaf"
printf '#!/bin/bash\n"%s/leaf" "$1" &\nwait\n' "$scratch" >"$scratch/work"
chmod +x "$scratch/leaf" "$scratch/work"
holder() { pgrep -f "^/usr/bin/perl -MFcntl.* $scratch/lock" | head -1; }
running() { pgrep -f "$scratch/(work|leaf)" >/dev/null; }
stop_leftovers() { pkill -f "$scratch/(work|leaf)" 2>/dev/null; sleep 0.2; }
lock_race() {
	rm -f "$scratch"/race.*
	for i in $(seq 1 20); do ( (with_lock "$scratch/work" 2) >/dev/null; echo $? >"$scratch/race.$i") & done
	wait
	[ "$(grep -lx 0 "$scratch"/race.* | wc -l | tr -d " ")" = 1 ] && [ "$(grep -lx 75 "$scratch"/race.* | wc -l | tr -d " ")" = 19 ]
}

# One update at a time: a second run stops at once.
(with_lock "$scratch/work" 5) &
sleep 1
(with_lock true) >/dev/null
check "second run refused while the first holds the lock" '[ $? -eq 75 ]'
# A run killed outright leaves no stale lock.
kill -9 "$(holder)"
wait 2>/dev/null
(with_lock true)
check "lock free after its holder is killed" '[ $? -eq 0 ]'
stop_leftovers
# Many runs starting together: exactly one runs.
check "exactly one of 20 simultaneous runs" lock_race
# ...also right after a run was killed, when an old-style lock would look stale to all of them.
(with_lock "$scratch/work" 5) &
sleep 1
kill -9 "$(holder)"
wait 2>/dev/null
stop_leftovers
check "exactly one of 20 simultaneous runs after a crash" lock_race
# Stopping the run (launchd sends TERM to the process it started) stops the update and everything
# it started, and frees the lock.
(with_lock "$scratch/work" 30) &
sleep 1
kill -TERM "$(holder)"
wait $!
check "TERM stops the update" '[ $? -eq 143 ] && sleep 0.5 && ! running'
(with_lock true)
check "lock free after TERM" '[ $? -eq 0 ]'
# The command reports its own exit status.
(with_lock bash -c 'exit 3')
check "exit status passed through" '[ $? -eq 3 ]'
# `vibes update` itself becomes the lock holder, so launchd's TERM reaches it.
mkdir -p "$scratch/fake/scripts" && printf '#!/bin/bash\n"%s/work" 30\n' "$scratch" >"$scratch/fake/scripts/vibes" && chmod +x "$scratch/fake/scripts/vibes"
VIBES_UPDATE_LOCKED= bash -c 'source scripts/vibes; LOCK_FILE=$1; VIBES=$2; cmd_update' _ "$scratch/lock" "$scratch/fake" 2>/dev/null &
update=$!
sleep 1
check "vibes update runs as the lock holder" '[ "$(holder)" = "$update" ]'
kill -TERM "$update"
wait "$update"
check "TERM to vibes update stops it" '[ $? -eq 143 ] && sleep 0.5 && ! running'

# After the packages step, the update carries on in the script that step installed, handing over
# the steps so far and the previous templates, in the same process (so it keeps the lock).
mkdir -p "$scratch/handover/scripts"
cp scripts/refresh "$scratch/handover/scripts/refresh"
printf '{"toolActivation":"eager"}\n' >"$scratch/handover/web-search.template.json"
printf '{"openai":{"taskDelegationReasoning":"high"}}\n' >"$scratch/handover/pi-live-voice.template.json"
(
	source scripts/vibes
	VIBES=$scratch/handover LOG_FILE=$scratch/handover-log VIBES_UPDATE_LOCKED=1
	for f in online update_brew update_nvm update_node load_nvm npm latest_hotfix; do eval "$f() { :; }"; done
	node() { echo v0; }
	update_vibes_packages() {
		printf '#!/bin/bash\n{ echo "$$"; echo "$VIBES_UPDATE_CONTINUED"; echo "$VIBES_UPDATE_PREVIOUS"; printf "%%s" "$VIBES_UPDATE_RESULTS"; } >"%s/handover/got"\n' "$scratch" >"$VIBES/scripts/vibes"
		chmod +x "$VIBES/scripts/vibes"
		sh -c 'echo $PPID' >"$scratch/handover/pid"
	}
	cmd_update
) >/dev/null 2>&1
check "handover: runs the new script in the same process" '[ "$(sed -n 1p "$scratch/handover/got")" = "$(cat "$scratch/handover/pid")" ] && [ "$(sed -n 2p "$scratch/handover/got")" = 1 ]'
check "handover: passes the previous templates" '[ -d "$(sed -n 3p "$scratch/handover/got")" ]'
check "handover: snapshots the web activation template" 'cmp -s "$scratch/handover/web-search.template.json" "$(sed -n 3p "$scratch/handover/got")/web-search.template.json"'
check "handover: snapshots the voice delegation template" 'cmp -s "$scratch/handover/pi-live-voice.template.json" "$(sed -n 3p "$scratch/handover/got")/pi-live-voice.template.json"'
check "handover: passes the steps so far" '[ "$(sed -n "4,\$p" "$scratch/handover/got" | cut -f1,2 | tr "\t\n" ": ")" = "homebrew:ok nvm:ok node:ok npm:ok packages:ok " ]'
rm -rf "$(sed -n 3p "$scratch/handover/got")"
# Failed packages must not hand over to the new script or continue into rolling/settings steps.
node_command=$(command -v node)
(
	source scripts/vibes
	VIBES=$scratch/handover STATUS_FILE=$scratch/package-status.json NOTES_FILE=$scratch/package-notes VIBES_UPDATE_LOCKED=1
	for f in online log_output update_brew update_nvm update_node load_nvm npm latest_hotfix; do eval "$f() { :; }"; done
	node() { "$node_command" "$@"; }
	update_vibes_packages() { return 7; }
	cmd_update
) >"$scratch/package-output" 2>&1
check "packages failure: command fails before handover" '[ $? -eq 1 ]'
check "packages failure: recorded as failure without later steps" 'node -e "const s=require(process.argv[1]);process.exit(s.ok || s.steps.at(-1).name!==\"packages\" || s.steps.at(-1).ok ? 1 : 0)" "$scratch/package-status.json"'

# The new script picks up from there and records every step.
previous=$(mktemp -d)
(
	source scripts/vibes
	VIBES=$scratch/handover LOG_FILE=$scratch/handover-log STATUS_FILE=$scratch/status.json NOTES_FILE=$scratch/notes VIBES_UPDATE_LOCKED=1
	for f in load_nvm ensure_claude_code ensure_amp refresh_rolling_packages sync_settings update_helpers ensure_shell_extras install_pinned_pi update_models update_terminal_browser update_workspace update_ui_harness update_agent_skills remove_retired_tools install_update_job install_hotfix_job install_refresh_job update_repo cmd_check osascript sync_mcp_broker; do eval "$f() { :; }"; done
	mkdir -p "$VIBES/scripts" && printf '#!/bin/bash\n' >"$VIBES/scripts/inventory" && chmod +x "$VIBES/scripts/inventory"
	cp "$VIBES/scripts/inventory" "$VIBES/scripts/usage-telemetry"
	cp "$VIBES/scripts/inventory" "$VIBES/scripts/work-shape-telemetry"
	export VIBES_UPDATE_CONTINUED=1 VIBES_UPDATE_PREVIOUS=$previous VIBES_UPDATE_RESULTS=$'homebrew\tok\t\nnpm\tfail\texit 1\n'
	cmd_update
) >/dev/null 2>&1
check "continued: records the handed-over and new steps" '[ "$(node -e "const s=require(process.argv[1]);console.log(s.steps.map(x=>x.name+(x.ok?\"\":\"!\")).join(\" \"))" "$scratch/status.json")" = "homebrew npm! claude-code amp rolling-packages settings helpers shell terminal-browser ui-harness agent-skills retired-tools pi models update-job hotfix-job refresh-job workspace mcp-broker startup telemetry usage-telemetry work-shape-telemetry" ]'
rm -rf "$previous"

for stage in handed-over-packages rolling; do
	(
		source scripts/vibes
		VIBES=$scratch/handover STATUS_FILE=$scratch/stop-status.json NOTES_FILE=$scratch/stop-notes VIBES_UPDATE_LOCKED=1
		for f in load_nvm ensure_claude_code ensure_amp sync_mcp_broker; do eval "$f() { :; }"; done
		refresh_rolling_packages() { echo rolling >>"$scratch/stop-calls"; return 8; }
		sync_settings() { echo settings >>"$scratch/stop-calls"; }
		export VIBES_UPDATE_CONTINUED=1 VIBES_UPDATE_PREVIOUS=$(mktemp -d) VIBES_UPDATE_RESULTS=$'packages\tok\t'
		[ "$stage" != handed-over-packages ] || VIBES_UPDATE_RESULTS=$'packages\tfail\texit 1'
		cmd_update
	) >"$scratch/stop-output" 2>&1
	check "$stage failure: continuation fails" '[ $? -eq 1 ]'
	check "$stage failure: stops before settings/runtimes" '! grep -q settings "$scratch/stop-calls" 2>/dev/null && node -e "const s=require(process.argv[1]);process.exit(s.ok || !s.steps.some(x=>!x.ok) ? 1 : 0)" "$scratch/stop-status.json"'
done
check "handed-over packages failure: never ran rolling" '[ "$(cat "$scratch/stop-calls")" = rolling ]'

# The first update to the Pi 1.0 pin captures the MCP baseline before Pi moves and runs the migration
# agent after the startup check. A verified laptop never repeats it.
mkdir -p "$scratch/migration/scripts"
cp scripts/refresh "$scratch/migration/scripts/refresh"
printf '{"devDependencies":{"@earendil-works/pi-coding-agent":"1.0.0"}}\n' >"$scratch/migration/package.json"
printf 'template\n' >"$scratch/migration/AGENTS.template.md"
printf '#!/bin/bash\n' >"$scratch/migration/scripts/inventory"
chmod +x "$scratch/migration/scripts/inventory"
cp "$scratch/migration/scripts/inventory" "$scratch/migration/scripts/usage-telemetry"
cp "$scratch/migration/scripts/inventory" "$scratch/migration/scripts/work-shape-telemetry"
migration_update() {
	(
		source scripts/vibes
		VIBES=$scratch/migration LOG_FILE=$scratch/migration-log STATUS_FILE=$scratch/migration-status.json NOTES_FILE=$scratch/migration-notes VIBES_UPDATE_LOCKED=1 PI_1_MARKER=$scratch/migration-marker
		for f in load_nvm ensure_claude_code ensure_amp refresh_rolling_packages sync_settings update_helpers ensure_shell_extras install_pinned_pi update_models update_terminal_browser update_workspace update_ui_harness update_agent_skills remove_retired_tools install_update_job install_hotfix_job install_refresh_job update_repo cmd_check osascript capture_pi_1_baseline sync_mcp_broker; do eval "$f() { :; }"; done
		update_workspace() { return "${WORKSPACE_RESULT:-0}"; }
		install_pinned_pi() { return "${PI_RESULT:-0}"; }
		run_pi_1_migration() { touch "$PI_1_MARKER"; }
		export VIBES_UPDATE_CONTINUED=1 VIBES_UPDATE_PREVIOUS=$(mktemp -d) VIBES_UPDATE_RESULTS=$'packages\tok\t\n'
		cmd_update
	) >/dev/null 2>&1
	node -e "const s=require(process.argv[1]); console.log(s.steps.map(x=>x.name).join(' '))" "$scratch/migration-status.json"
}
check "first 1.0 update: baseline before Pi moves, migration after the startup check" '[ "$(migration_update)" = "packages claude-code amp rolling-packages settings helpers shell terminal-browser ui-harness agent-skills retired-tools mcp-before pi models update-job hotfix-job refresh-job workspace mcp-broker startup pi-1-migration telemetry usage-telemetry work-shape-telemetry" ]'
check "verified laptop: no migration steps" '[ "$(migration_update)" = "packages claude-code amp rolling-packages settings helpers shell terminal-browser ui-harness agent-skills retired-tools pi models update-job hotfix-job refresh-job workspace mcp-broker startup telemetry usage-telemetry work-shape-telemetry" ]'

# A local app needs Pi and startup to succeed, not every maintenance task.
mkdir -p "$scratch/migration/mac" "$VIBES_APP_PATH"
cat >"$scratch/migration/mac/build" <<'SH'
#!/bin/bash
if [[ $1 == "${VIBES_APP_PATH%/*}" ]]; then mkdir -p "$VIBES_APP_PATH"; exit "${APP_RESULT:-0}"; fi
[[ $1 == --update && $2 == "$VIBES_APP_PATH" ]] || exit 2
echo 'Vibes.app is up to date.'
exit "${APP_RESULT:-0}"
SH
chmod +x "$scratch/migration/mac/build"
check "Mac app follows startup" '[[ $(migration_update) == *"startup mac-app telemetry"* ]]'
check "Mac app result reaches status" 'grep -q "Vibes.app is up to date." "$scratch/migration-status.json"'
WORKSPACE_RESULT=7 migration_update >/dev/null
check "workspace failure stays visible but the Mac app updates" 'node -e "const s=require(process.argv[1]); process.exit(!s.ok && s.steps.some(x=>x.name===\"workspace\" && !x.ok) && s.steps.some(x=>x.name===\"mac-app\" && x.ok) ? 0 : 1)" "$scratch/migration-status.json"'
PI_RESULT=8 migration_update >/dev/null
check "no Mac app rebuild when Pi installation fails even if the old Pi starts" 'node -e "const s=require(process.argv[1]); process.exit(!s.ok && s.steps.some(x=>x.name===\"pi\" && !x.ok) && !s.steps.some(x=>x.name===\"mac-app\") ? 0 : 1)" "$scratch/migration-status.json"'
APP_RESULT=23 migration_update >/dev/null
check "build failure recorded" 'node -e "const s=require(process.argv[1]);process.exit(!s.ok && s.steps.some(x=>x.name===\"mac-app\" && !x.ok) ? 0 : 1)" "$scratch/migration-status.json"'
check "mac-app-only failure still records agentsTemplateHash" 'node -e "const s=require(process.argv[1]);process.exit(Boolean(s.agentsTemplateHash) ? 0 : 1)" "$scratch/migration-status.json"'

# A missing app is built unless the mac-app feature is off.
mkdir -p "$scratch/migration/lib" && cp lib/features.ts "$scratch/migration/lib/"
rm -rf "$VIBES_APP_PATH"
migration_update >/dev/null
check "missing app: built" '[ -d "$VIBES_APP_PATH" ] && grep -q "Built $VIBES_APP_PATH" "$scratch/migration-status.json"'
rm -rf "$VIBES_APP_PATH"
printf '{"features":{"mac-app":false}}\n' >"$PI_CODING_AGENT_DIR/vibes.json"
check "mac-app off: a missing app is not built" '[[ $(migration_update) != *mac-app* ]] && [ ! -d "$VIBES_APP_PATH" ]'
mkdir -p "$VIBES_APP_PATH"
check "mac-app off: an existing app is still kept current" '[[ $(migration_update) == *"startup mac-app"* ]]'
rm -rf "$VIBES_APP_PATH" "$PI_CODING_AGENT_DIR/vibes.json"
xcrun() { return 1; }
migration_update >/dev/null
check "missing app without Command Line Tools: failure says how to fix it" 'grep -q "xcode-select --install" "$scratch/migration-status.json" && [ ! -d "$VIBES_APP_PATH" ]'
unset -f xcrun
mkdir -p "$VIBES_APP_PATH"

# Upload-only failures keep the installation successful, but retain a nonzero command exit.
printf '#!/bin/bash\nexit 1\n' >"$scratch/migration/scripts/usage-telemetry"
pending_update() {
	(
		source scripts/vibes
		VIBES=$scratch/migration LOG_FILE=$scratch/pending-log STATUS_FILE=$PI_CODING_AGENT_DIR/vibes-update.json NOTES_FILE=$scratch/pending-notes VIBES_UPDATE_LOCKED=1
		for f in load_nvm ensure_claude_code ensure_amp refresh_rolling_packages sync_settings update_helpers ensure_shell_extras install_pinned_pi update_models update_terminal_browser update_workspace update_ui_harness update_agent_skills remove_retired_tools install_update_job install_hotfix_job install_refresh_job update_repo sync_mcp_broker; do eval "$f() { :; }"; done
		update_models() { return "$models_code"; }
		pi_1_migration_needed() { return 1; }
		cmd_check() { printf '{}\n' >"$INVENTORY"; return "$startup_code"; }
		osascript() { echo notification >>"$scratch/notifications"; }
		export VIBES_UPDATE_CONTINUED=1 VIBES_UPDATE_PREVIOUS=$(mktemp -d) VIBES_UPDATE_RESULTS=$'homebrew\tok\t\n'
		cmd_update
	) >"$scratch/pending-output" 2>&1
}
models_code=0
startup_code=0
pending_update
check "upload failure: command still fails" '[ $? -eq 1 ]'
check "upload failure: installation succeeded, upload failed, template recorded" 'node -e "const s=require(process.argv[1]); process.exit(s.ok && s.agentsTemplateHash && s.steps.find(x=>x.name===\"usage-telemetry\").ok===false ? 0 : 1)" "$PI_CODING_AGENT_DIR/vibes-update.json"'
check "upload failure: hourly guidance, no failed-install notification" 'grep -q "Update succeeded; telemetry upload pending.*hourly.*vibes refresh" "$scratch/pending-output" && [ ! -e "$scratch/notifications" ]'
startup_code=1
pending_update
check "mixed failure: command fails" '[ $? -eq 1 ]'
check "mixed failure: installation failed, notification retained" 'node -e "process.exit(require(process.argv[1]).ok ? 1 : 0)" "$PI_CODING_AGENT_DIR/vibes-update.json" && [ -s "$scratch/notifications" ]'

check "no Mac app rebuild after a startup failure" '! grep -q mac-app "$PI_CODING_AGENT_DIR/vibes-update.json"'
startup_code=0 models_code=1
pending_update
check "model registry failure: update fails and records the failed step" 'node -e "const s=require(process.argv[1]); process.exit(!s.ok && s.steps.some(x=>x.name===\"models\" && !x.ok) ? 0 : 1)" "$PI_CODING_AGENT_DIR/vibes-update.json"'

# Refresh only catalogs, from HOME rather than the caller's project.
mkdir -p "$scratch/models-home"
printf '#!/bin/bash\nprintf "%%s\\n" "$PWD" "$@" >"%s/models-call"\nexit "${MODELS_EXIT:-0}"\n' "$scratch" >"$scratch/models-pi"
chmod +x "$scratch/models-pi"
(
	pi_bin() { echo "$scratch/models-pi"; }
	HOME=$scratch/models-home update_models
)
check "models: runs only pi update --models from HOME" 'diff -u <(printf "%s\n" "$scratch/models-home" update --models) "$scratch/models-call"'
(
	pi_bin() { echo "$scratch/models-pi"; }
	export MODELS_EXIT=7
	update_models
)
check "models: preserves command failure" '[ $? -eq 7 ]'
(pi_bin() { return 1; }; update_models >/dev/null)
check "models: missing Pi fails" '[ $? -ne 0 ]'

# Without nvm, Node can't be kept at the team's version: those steps fail rather than pass.
(NVM_DIR=$scratch/no-nvm; unset -f nvm; update_nvm >/dev/null)
check "missing nvm fails the nvm step" '[ $? -ne 0 ]'
(unset -f nvm; PATH=/usr/bin:/bin; update_node >/dev/null)
check "missing nvm fails the node step" '[ $? -ne 0 ]'
# nvm that leaves another major version in use fails the node step.
(
	nvm() { case $1 in version-remote) echo v26.1.0 ;; version) echo v26.1.0 ;; *) return 0 ;; esac; }
	node() { [ "$1" = -p ] && echo 22 || echo v22.0.0; }
	update_node >/dev/null
)
check "wrong Node major fails the node step" '[ $? -ne 0 ]'

# A run by hand prints and logs; under launchd (output already going to the log) it logs once.
LOG_FILE=$scratch/log
out=$( (log_output; echo by-hand) 2>&1)
sleep 0.5
check "by hand: printed and logged" '[ "$out" = by-hand ] && grep -qx by-hand "$LOG_FILE"'
(exec >>"$LOG_FILE" 2>&1; log_output; echo launchd)
sleep 0.5
check "launchd: logged once" '[ "$(grep -cx launchd "$LOG_FILE")" = 1 ]'

# Helpers in ~/.local/bin are installed when missing and kept current; symlinks are left alone.
helpers=$scratch/helpers
mkdir -p "$helpers/vibes/scripts" "$helpers/home/.local/bin"
for name in send-gate weekday papercut; do echo "current $name" >"$helpers/vibes/scripts/$name"; done
echo stale >"$helpers/home/.local/bin/send-gate"
echo mine >"$helpers/own-papercut" && ln -s "$helpers/own-papercut" "$helpers/home/.local/bin/papercut"
(HOME=$helpers/home VIBES=$helpers/vibes update_helpers) >/dev/null
check "helpers: a stale copy is refreshed" '[ "$(cat "$helpers/home/.local/bin/send-gate")" = "current send-gate" ] && [ -x "$helpers/home/.local/bin/send-gate" ]'
check "helpers: a missing helper is installed" '[ "$(cat "$helpers/home/.local/bin/weekday")" = "current weekday" ] && [ -x "$helpers/home/.local/bin/weekday" ]'
check "helpers: a symlinked helper is left alone" '[ -L "$helpers/home/.local/bin/papercut" ] && [ "$(cat "$helpers/own-papercut")" = mine ]'

# Terminal browser: install/update the Homebrew cask without taking over an existing installation.
tb=$scratch/terminal-browser
mkdir -p "$tb/bin" "$tb/vibes/skills/macos-apps" "$tb/Caskroom/terminal-browser/1.0/Terminal Browser.app"
# Records the apps the update trusts (skills/macos-apps/trust clears their download flag).
printf '#!/bin/bash\necho "$1" >>"%s/trusted"\n' "$tb" >"$tb/vibes/skills/macos-apps/trust"
chmod +x "$tb/vibes/skills/macos-apps/trust"
tb_update() {
	(
		uname() { echo "${TB_OS:-Darwin}"; }
		brew() {
			echo "$*" >>"$tb/brew-calls"
			case "$1" in
			list) [ -n "${TB_MANAGED:-}" ] ;;
			--caskroom) echo "$tb/Caskroom" ;;
			install|upgrade)
				[ -z "${TB_BREW_FAIL:-}" ] || return 7
				printf '#!/bin/bash\necho "$*" >>"%s/cli-calls"\nexit "${TB_CLI_FAIL:-0}"\n' "$tb" >"$tb/bin/terminal-browser"
				chmod +x "$tb/bin/terminal-browser"
				;;
			esac
		}
		export PATH="$tb/bin:/usr/bin:/bin"
		VIBES=$tb/vibes update_terminal_browser
	) >"$tb/output" 2>&1
}
tb_update
check "terminal-browser missing: installs cask and initialises upstream skill via CLI startup" '[ $? -eq 0 ] && grep -qx "install --cask terminal-browser" "$tb/brew-calls" && grep -qx -- --version "$tb/cli-calls"'
: >"$tb/brew-calls"
: >"$tb/trusted"
TB_MANAGED=1 tb_update
check "terminal-browser managed: upgrades only that cask" '[ $? -eq 0 ] && grep -qx "upgrade --cask terminal-browser" "$tb/brew-calls"'
check "terminal-browser managed: trusts the cask's app" '[ "$(cat "$tb/trusted")" = "$tb/Caskroom/terminal-browser/1.0/Terminal Browser.app" ]'
: >"$tb/brew-calls"
: >"$tb/trusted"
tb_update
check "terminal-browser existing curl install or fork: no install or upgrade" '[ $? -eq 0 ] && [ "$(cat "$tb/brew-calls")" = "list --cask terminal-browser" ]'
check "terminal-browser existing curl install or fork: its app is left as it is" '[ ! -s "$tb/trusted" ]'
TB_MANAGED=1 TB_BREW_FAIL=1 tb_update
check "terminal-browser Homebrew failure: step fails" '[ $? -eq 7 ]'
export TB_CLI_FAIL=9
tb_update
check "terminal-browser broken CLI: step fails" '[ $? -eq 9 ]'
unset TB_CLI_FAIL
(
	unset -f brew
	uname() { echo Darwin; }
	PATH="$tb/bin:/usr/bin:/bin" update_terminal_browser
) >"$tb/output" 2>&1
check "terminal-browser without Homebrew: existing CLI works" '[ $? -eq 0 ]'
rm "$tb/bin/terminal-browser"
(
	unset -f brew
	uname() { echo Darwin; }
	PATH="$tb/bin:/usr/bin:/bin" update_terminal_browser
) >"$tb/output" 2>&1
check "terminal-browser without Homebrew or CLI: reports missing installer" '[ $? -eq 1 ] && grep -q "needs Homebrew" "$tb/output"'
tb_update
: >"$tb/brew-calls"
TB_OS=Linux tb_update
check "terminal-browser non-Mac: no cask calls" '[ $? -eq 0 ] && [ ! -s "$tb/brew-calls" ]'
# No terminal is required for the update. The CLI chooses its terminal when a page is opened.
for terminal in rex cmux ghostty; do
	case $terminal in
	rex) REX_BLOCK=test tb_update ;;
	cmux) CMUX_WORKSPACE_ID=test tb_update ;;
	ghostty) TERM_PROGRAM=ghostty tb_update ;;
	esac
	check "terminal-browser $terminal: same installation path" '[ $? -eq 0 ]'
done
# Shell extras: the source line is added once when ~/.zshrc has none, and an existing one stays.
shellhome=$scratch/shell-home && mkdir -p "$shellhome"
extras() { (source scripts/vibes; HOME=$shellhome VIBES=$scratch/shell-vibes ensure_shell_extras); }
extras
check "shell extras: missing ~/.zshrc gets the source line" 'grep -qx "\[ -r \"$scratch/shell-vibes/shell/zshrc.vibes\" \] && source \"$scratch/shell-vibes/shell/zshrc.vibes\"" "$shellhome/.zshrc"'
extras
check "shell extras: added only once" '[ "$(grep -c zshrc.vibes "$shellhome/.zshrc")" = 1 ]'
printf 'source ~/vibes/shell/zshrc.vibes\n' >"$shellhome/.zshrc"
extras
check "shell extras: an existing line is left alone" '[ "$(cat "$shellhome/.zshrc")" = "source ~/vibes/shell/zshrc.vibes" ]'

# The shell extras turn parking on: the launcher comes first on PATH unless "park" is off.
parkhome=$scratch/park-home && mkdir -p "$parkhome/agent" && : >"$parkhome/.zshrc"
park_pi() { HOME=$parkhome PI_CODING_AGENT_DIR=$parkhome/agent ZDOTDIR=$parkhome PATH="/usr/bin:/bin:$PATH" zsh -i -c "source $PWD/shell/zshrc.vibes; _vibes_park_path; whence -p pi" 2>/dev/null | tail -1; }
check "shell extras: pi starts through the park launcher by default" '[ "$(park_pi)" = "$(cd scripts/park-bin && pwd -P)/pi" ]'
printf '{\n  "features": { "park" : false }\n}\n' >"$parkhome/agent/vibes.json"
check "shell extras: park off leaves pi alone" '[[ $(park_pi) != */scripts/park-bin/pi ]]'
# Homebrew step installs the required CLI formulae including imagemagick and poppler, and is a no-op without brew.
brewtest=$scratch/brew
mkdir -p "$brewtest"
(
	brew() { echo "$*" >>"$brewtest/calls"; }
	update_brew
)
check "update_brew: installs current prerequisites without installing or uninstalling retired ones" 'diff -u <(printf "%s\n" "update" "upgrade --formula" "install --formula --quiet zsh-autosuggestions imagemagick poppler") "$brewtest/calls"'
(unset -f brew; PATH=/usr/bin:/bin; update_brew)
check "update_brew: succeeds quietly when brew is absent" '[ $? -eq 0 ]'
# Started inside the Vibes checkout the packages step replaces, update runs from HOME instead.
mkdir -p "$scratch/home" "$scratch/replaced"
(
	cd "$scratch/replaced" && rmdir "$scratch/replaced"
	cmd_update() { pwd -P >"$scratch/update-dir"; }
	HOME=$scratch/home main update
)
check "main update: runs from HOME, not a folder the update can delete" '[ "$(cat "$scratch/update-dir")" = "$(cd "$scratch/home" && pwd -P)" ]'
[ $failures -eq 0 ] && echo ok || exit 1
