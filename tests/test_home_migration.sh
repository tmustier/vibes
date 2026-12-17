#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
trap 'echo "migration failed at line $LINENO: $BASH_COMMAND" >&2' ERR
export REPO=$PWD
export PATH="$scratch/bin:$(dirname "$(command -v node)"):/usr/bin:/bin"
pi=$scratch/prefix/lib/node_modules/@earendil-works/pi-coding-agent/bin/pi
mkdir -p "$(dirname "$pi")" "$scratch/bin"
cat >"$pi" <<'EOF'
#!/bin/bash
set -eu
[ "$*" = 'install git:github.com/tmustier/vibes' ]
echo "$*" >>"$HOME/installs"
target=$PI_CODING_AGENT_DIR/git/github.com/tmustier/vibes
mkdir -p "$target/scripts"
cp "$HOME/projects/vibes/scripts/vibes" "$target/scripts/"
EOF
chmod +x "$pi"
ln -s "$pi" "$scratch/bin/pi"
cat >"$scratch/bin/launchctl" <<'EOF'
#!/bin/bash
case "$1 $2" in
'print gui/'*/ai.personal.pi-update) cat "$HOME/loaded" ;;
'print '*) exit 1 ;;
'bootout gui/'*/ai.personal.pi-update) rm "$HOME/loaded" ;;
esac
EOF
chmod +x "$scratch/bin/launchctl"

old_install() {
	export HOME=$scratch/$1
	export PI_CODING_AGENT_DIR=$HOME/.pi/agent
	clone=$HOME/projects/vibes
	target=$PI_CODING_AGENT_DIR/git/github.com/tmustier/vibes
	settings=$PI_CODING_AGENT_DIR/settings.json
	marker=$PI_CODING_AGENT_DIR/vibes-home-job-retiring
	jobs=$HOME/Library/LaunchAgents
	plist=$jobs/ai.personal.pi-update.plist
	mkdir -p "$clone/scripts" "$HOME/.local/bin" "$jobs" "$PI_CODING_AGENT_DIR"
	cp scripts/{migrate-home-install,home-install-job,home-update,home-vibes} "$clone/scripts/"
	cat >"$clone/scripts/vibes" <<'EOF'
#!/bin/bash
if [ "$1" = install-jobs ]; then exec "$REPO/scripts/vibes" install-jobs; fi
echo "$*" >>"$HOME/commands"
EOF
	chmod +x "$clone/scripts/vibes"
	git -C "$clone" init -q
	git -C "$clone" add -A
	git -C "$clone" -c user.name=t -c user.email=t@t commit -qm old
	git -C "$clone" remote add origin https://github.com/tmustier/vibes.git
	/usr/bin/python3 - "$plist" "$clone/scripts/home-update" <<'PY'
import plistlib, sys
with open(sys.argv[1], "wb") as f:
    plistlib.dump({"Label": "ai.personal.pi-update", "ProgramArguments": [sys.argv[2]]}, f)
PY
	echo "program = $clone/scripts/home-update" >"$HOME/loaded"
	ln -s "$clone/scripts/home-vibes" "$HOME/.local/bin/vibes"
	cat >"$settings" <<'EOF'
{"packages":["npm:pi-extra",{"source":"~/projects/vibes","extensions":["!extensions/tips.ts"]}],"theme":"dark"}
EOF
	cat >"$HOME/.zshrc" <<'EOF'
export EDITOR=vim
alias pi="$HOME/projects/vibes/scripts/pi-park"
source "$HOME/projects/vibes/shell/zshrc.vibes"
cd ~/projects/vibes
EOF
}

old_install handover
cp "$settings" "$HOME/original-settings"
cp "$HOME/.zshrc" "$HOME/original-zshrc"
"$clone/scripts/home-install-job"
[ -d "$target/.git" ]
[ ! -L "$target" ]
[ "$(readlink "$clone")" = "$target" ]
[ -z "$(git -C "$clone" status --porcelain)" ]
[ "$(readlink "$HOME/.local/bin/vibes")" = "$target/scripts/vibes" ]
node - "$settings" <<'JS'
require('node:assert/strict').deepEqual(require(process.argv[2]), {
  packages: ['npm:pi-extra', { source: 'git:github.com/tmustier/vibes', extensions: ['!extensions/tips.ts'] }], theme: 'dark'
});
JS
diff - "$HOME/.zshrc" <<'EOF'
export EDITOR=vim
alias pi="$HOME/.pi/agent/git/github.com/tmustier/vibes/scripts/pi-park"
source "$HOME/.pi/agent/git/github.com/tmustier/vibes/shell/zshrc.vibes"
cd ~/projects/vibes
EOF
for job in update hotfix refresh; do [ -s "$jobs/ai.vibes.pi-$job.plist" ]; done
[ ! -e "$plist" ]
[ -e "$marker" ]
[ -e "$HOME/loaded" ]

"$clone/scripts/home-update"
[ "$(cat "$HOME/commands")" = update ]
[ -e "$HOME/loaded" ]
[ ! -e "$HOME/installs" ]
cmp "$HOME/original-settings" "$settings".vibes-home-*
cmp "$HOME/original-zshrc" "$HOME"/.zshrc.vibes-home-*
"$HOME/.local/bin/vibes" install-jobs
[ ! -e "$marker" ]
[ ! -e "$HOME/loaded" ]
"$clone/scripts/home-vibes" status --verbose
[ "$(tail -1 "$HOME/commands")" = 'status --verbose' ]

old_install edited
echo edit >"$clone/local-work"
"$clone/scripts/migrate-home-install"
[ ! -L "$clone" ]
[ -f "$clone/local-work" ]
[ "$(cat "$HOME/installs")" = 'install git:github.com/tmustier/vibes' ]
[ ! -e "$HOME/loaded" ]
[ "$(readlink "$HOME/.local/bin/vibes")" = "$target/scripts/vibes" ]

old_install unrelated
printf '#!/bin/bash\n' >"$HOME/own-vibes"
ln -sfn "$HOME/own-vibes" "$HOME/.local/bin/vibes"
echo 'program = /other/job' >"$HOME/loaded"
echo 'unrelated' >"$plist"
"$clone/scripts/migrate-home-install"
[ "$(readlink "$HOME/.local/bin/vibes")" = "$HOME/own-vibes" ]
[ -e "$HOME/loaded" ]
[ "$(cat "$plist")" = unrelated ]
echo 'home install migration: ok'
