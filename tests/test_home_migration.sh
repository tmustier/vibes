#!/bin/bash
# scripts/migrate-home-install and the retired home updater's scripts: an install made by the old
# home updater (a ~/projects/vibes clone loaded by path, ~/.local/bin/vibes -> home-vibes, the
# ai.personal.pi-update job) moves to Pi's checkout of git:github.com/tmustier/vibes and its jobs.
# Everything runs in a scratch HOME with stub pi, launchctl and Vibes command.
set -u
cd "$(dirname "$0")/.."
repo=$PWD
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
failures=0
check() { if eval "$2"; then :; else echo "FAIL: $1"; cat "$scratch/out"; failures=$((failures + 1)); fi; }
git_() { git -c user.name=t -c user.email=t@t "$@"; }

# Stub Pi: `pi install` makes its checkout. Stub launchd: the old job is loaded while $scratch/loaded exists.
pi_bin=$scratch/prefix/lib/node_modules/@earendil-works/pi-coding-agent/bin/pi
mkdir -p "$(dirname "$pi_bin")" "$scratch/bin"
cat >"$pi_bin" <<'EOF'
#!/bin/bash
echo "$*" >>"$HOME/../installs"
[ "$1" = install ] || exit 1
target=$PI_CODING_AGENT_DIR/git/github.com/tmustier/vibes
mkdir -p "$target/scripts"
printf '#!/bin/bash\necho "vibes $*" >>"$HOME/../vibes-calls"\n' >"$target/scripts/vibes"
chmod +x "$target/scripts/vibes"
EOF
chmod +x "$pi_bin"
ln -s "$pi_bin" "$scratch/bin/pi"
cat >"$scratch/bin/launchctl" <<'EOF'
#!/bin/bash
echo "$*" >>"$HOME/../launchctl-calls"
case "$1" in
print) [ -e "$HOME/../loaded" ] && echo "	program = $HOME/projects/vibes/scripts/home-update" ;;
bootout) rm -f "$HOME/../loaded" ;;
esac
EOF
chmod +x "$scratch/bin/launchctl"
export PATH="$scratch/bin:$(dirname "$(command -v node)"):/usr/bin:/bin"

# An old install in $scratch/<name>/home. Its clone is a clean Git clone of tmustier/vibes whose
# scripts/vibes logs its calls, as this version's would run them.
old_install() {
	export HOME=$scratch/$1/home
	export PI_CODING_AGENT_DIR=$HOME/.pi/agent
	clone=$HOME/projects/vibes
	target=$PI_CODING_AGENT_DIR/git/github.com/tmustier/vibes
	plist=$HOME/Library/LaunchAgents/ai.personal.pi-update.plist
	mkdir -p "$clone/scripts" "$HOME/.local/bin" "$HOME/Library/LaunchAgents" "$PI_CODING_AGENT_DIR"
	for name in migrate-home-install home-install-job home-update home-vibes; do cp "$repo/scripts/$name" "$clone/scripts/"; done
	printf '#!/bin/bash\necho "vibes $*" >>"$HOME/../vibes-calls"\n' >"$clone/scripts/vibes"
	chmod +x "$clone/scripts/vibes"
	git_ -C "$clone" init -q && git_ -C "$clone" add -A && git_ -C "$clone" commit -qm old
	git -C "$clone" remote add origin https://github.com/tmustier/vibes.git
	/usr/bin/python3 - "$plist" "$clone/scripts/home-update" <<'PY'
import plistlib, sys
with open(sys.argv[1], "wb") as f:
    plistlib.dump({"Label": "ai.personal.pi-update", "ProgramArguments": [sys.argv[2]],
                   "StartCalendarInterval": {"Hour": 4, "Minute": 4}}, f)
PY
	touch "$HOME/../loaded"
	ln -s "$clone/scripts/home-vibes" "$HOME/.local/bin/vibes"
	printf '%s\n' "{\"packages\": [\"npm:pi-extra\", {\"source\": \"$clone\", \"extensions\": [\"!extensions/tips.ts\"]}], \"theme\": \"dark\"}" >"$PI_CODING_AGENT_DIR/settings.json"
	cat >"$HOME/.zshrc" <<'EOF'
export EDITOR=vim
alias pi="$HOME/projects/vibes/scripts/pi-park"
source "$HOME/projects/vibes/shell/zshrc.vibes"
cd ~/projects/vibes
EOF
	# The old updater's run, inside its own job: its scripts/home-update runs home-install-job from
	# the clone it just fast-forwarded.
	mkdir -p "$HOME/../old/scripts"
	printf '#!/bin/bash\n"%s/scripts/home-install-job"\n' "$clone" >"$HOME/../old/scripts/home-update"
	chmod +x "$HOME/../old/scripts/home-update"
}
calls() { cat "$HOME/../$1" 2>/dev/null; }

# 1. The old job hands over: the clean clone becomes Pi's checkout.
old_install handover
"$HOME/../old/scripts/home-update" >"$scratch/out" 2>&1
check "handover succeeds" '[ $? -eq 0 ]'
check "the clone moved to Pi's checkout path, with a link left in its place" \
	'[ -d "$target/.git" ] && [ ! -L "$target" ] && [ "$(readlink "$clone")" = "$target" ] && [ -z "$(git -C "$target" status --porcelain)" ]'
check "nothing was installed again" '[ -z "$(calls installs)" ]'
check "settings load the Git source with the clone's filters, other entries kept" \
	'node -e "const s=require(process.argv[1]); const want=[\"npm:pi-extra\",{source:\"git:github.com/tmustier/vibes\",extensions:[\"!extensions/tips.ts\"]}]; process.exit(JSON.stringify(s.packages)===JSON.stringify(want) && s.theme===\"dark\" ? 0 : 1)" "$PI_CODING_AGENT_DIR/settings.json"'
check "settings and ~/.zshrc backed up" 'ls "$PI_CODING_AGENT_DIR"/settings.json.vibes-home-* "$HOME"/.zshrc.vibes-home-* >/dev/null'
check "vibes command points at the checkout" '[ "$(readlink "$HOME/.local/bin/vibes")" = "$target/scripts/vibes" ]'
check "shell extras and the parking alias point at the checkout; other lines kept" \
	'grep -qx "alias pi=\"\$HOME/.pi/agent/git/github.com/tmustier/vibes/scripts/pi-park\"" "$HOME/.zshrc" && grep -qx "source \"\$HOME/.pi/agent/git/github.com/tmustier/vibes/shell/zshrc.vibes\"" "$HOME/.zshrc" && grep -qx "cd ~/projects/vibes" "$HOME/.zshrc" && grep -qx "export EDITOR=vim" "$HOME/.zshrc"'
check "new jobs installed" 'calls vibes-calls | grep -qx "vibes install-jobs"'
check "old plist removed" '[ ! -e "$plist" ]'
check "the running old job is not booted out, and is marked for the next update" \
	'! calls launchctl-calls | grep -q bootout && [ -e "$PI_CODING_AGENT_DIR/vibes-home-job-retiring" ]'

# Running again changes nothing.
backups=$(ls "$PI_CODING_AGENT_DIR"/settings.json.vibes-home-* "$HOME"/.zshrc.vibes-home-* | wc -l)
VIBES_HOME_JOB=1 "$clone/scripts/migrate-home-install" >"$scratch/out" 2>&1
check "second run succeeds without installing, moving or backing up" \
	'[ $? -eq 0 ] && [ -z "$(calls installs)" ] && [ "$(readlink "$clone")" = "$target" ] && [ "$(ls "$PI_CODING_AGENT_DIR"/settings.json.vibes-home-* "$HOME"/.zshrc.vibes-home-* | wc -l)" = "$backups" ]'

# If the old job fires again before it is unloaded, it hands over to the shared update.
"$clone/scripts/home-update" >"$scratch/out" 2>&1
check "old job's next run: migration, then vibes update, still without unloading it" \
	'[ $? -eq 0 ] && [ "$(calls vibes-calls | tail -1)" = "vibes update" ] && ! calls launchctl-calls | grep -q bootout'

# The next update outside the old job unloads it (scripts/vibes retire_home_job).
(
	source "$repo/scripts/vibes"
	VIBES=$repo
	VIBES_HOME_JOB=1 retire_home_job
	[ -e "$HOME/../loaded" ] && [ -e "$AGENT_DIR/vibes-home-job-retiring" ] || exit 1
	retire_home_job
) >"$scratch/out" 2>&1
check "the old job is unloaded by the next update outside it" '[ $? -eq 0 ] && [ ! -e "$HOME/../loaded" ] && [ ! -e "$PI_CODING_AGENT_DIR/vibes-home-job-retiring" ]'

# An older Vibes.app still calls home-vibes, outside the old job.
touch "$HOME/../loaded"
"$clone/scripts/home-vibes" status --verbose >"$scratch/out" 2>&1
check "home-vibes forwards to the shared command" '[ "$(calls vibes-calls | tail -1)" = "vibes status --verbose" ] && [ ! -e "$HOME/../loaded" ]'

# 2. A clone with local changes stays; Pi installs its own checkout. Run by hand, the migration
# unloads the old job itself.
old_install edited
echo edit >>"$clone/scripts/vibes"
"$clone/scripts/migrate-home-install" >"$scratch/out" 2>&1
check "edited clone: kept in place, Pi's checkout installed" \
	'[ $? -eq 0 ] && [ -d "$clone/.git" ] && [ ! -L "$clone" ] && [ "$(calls installs)" = "install git:github.com/tmustier/vibes" ] && [ -x "$target/scripts/vibes" ]'
check "by hand: old job unloaded, command created" \
	'calls launchctl-calls | grep -q "^bootout gui/$(id -u)/ai.personal.pi-update" && [ "$(readlink "$HOME/.local/bin/vibes")" = "$target/scripts/vibes" ]'

# 3. Someone else's vibes command stays.
old_install own-command
printf '#!/bin/bash\n' >"$HOME/own-vibes" && ln -sfn "$HOME/own-vibes" "$HOME/.local/bin/vibes"
"$clone/scripts/migrate-home-install" >"$scratch/out" 2>&1
check "another vibes command is left alone" '[ "$(readlink "$HOME/.local/bin/vibes")" = "$HOME/own-vibes" ] && grep -q "left .* alone" "$scratch/out"'

[ "$failures" -eq 0 ] && echo "home install migration: ok"
exit "$failures"
