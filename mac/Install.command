#!/bin/bash
set -eo pipefail
cd "$HOME"
export PI_CODING_AGENT_DIR="$HOME/.pi/agent"
mkdir -p "$PI_CODING_AGENT_DIR"
state="$PI_CODING_AGENT_DIR/vibes-bootstrap"
if [[ -f $state ]]; then
    IFS=: read -r owner _ < "$state" || true
    if [[ $owner =~ ^[1-9][0-9]*$ ]] && kill -0 "$owner" 2>/dev/null; then
        echo 'Setup is already running. Return to the first Terminal window.'
        exit 1
    fi
fi
record() {
    printf '%s\n' "$1" > "$state.$$"
    mv "$state.$$" "$state"
}
step() {
    stage=$1
    record "$$:$stage"
    printf '\nVibes: %s\n' "$stage"
}
failed() {
    record "0:$stage"
    printf '\nSetup stopped at %s. Check the message above, then retry in Vibes.\n' "$stage" >&2
}
step 'Homebrew and Apple Command Line Tools'
trap failed EXIT
export PATH="$HOME/.local/bin:$PATH:/opt/homebrew/bin:/usr/local/bin"
if ! command -v brew >/dev/null; then
    installer=$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)
    /bin/bash -c "$installer"
fi
brew=$(command -v brew)
shellenv=$("$brew" shellenv bash)
eval "$shellenv"
if ! grep -qs 'brew shellenv' .zprofile; then
    printf '\neval "$(%s shellenv)"\n' "$brew" >> .zprofile
fi
export HOMEBREW_NO_ASK=1
step 'Chrome and GitHub tools'
for tool in gh tmux; do
    command -v "$tool" >/dev/null || brew install "$tool" || exit 1
done
# First launch by path registers the bundle ID used by GitHub below.
chrome='/Applications/Google Chrome.app'
if ! open -g "$chrome" 2>/dev/null && ! open -g -b com.google.Chrome 2>/dev/null; then
    brew install --cask google-chrome
    open -g "$chrome"
fi
step 'GitHub sign-in'
has_access() { gh api repos/tmustier/pi-claude-code --silent && gh api repos/tmustier/vibes --silent; }
if ! gh auth status --hostname github.com --active >/dev/null 2>&1 || ! has_access 2>/dev/null; then
    echo 'Sign in with your GitHub account.'
    GH_BROWSER='open -b com.google.Chrome' gh auth login --hostname github.com --git-protocol https --web
fi
gh auth setup-git --hostname github.com
step 'GitHub access'
if ! has_access; then
    echo 'Check your active GitHub account. It needs read access to tmustier/vibes and tmustier/pi-claude-code.' >&2
    exit 1
fi
# npm's lockfile uses SSH for the fork. Keep future updates working without an SSH key.
fork=github.com/tmustier/pi-claude-code
if [[ $(git ls-remote --get-url "ssh://git@$fork.git") == "ssh://git@$fork.git" ]]; then
    git config --global --add "url.https://$fork.git.insteadOf" "ssh://git@$fork.git"
fi
source_file() { gh api -H 'Accept: application/vnd.github.raw+json' "repos/tmustier/vibes/contents/$1"; }
major=$(source_file .node-version)
manifest=$(source_file package.json)
pinned=$(plutil -extract 'devDependencies.@earendil-works/pi-coding-agent' raw -o - - <<< "$manifest")
before=$(plutil -extract piDependencyCutoff raw -o - - <<< "$manifest")
step 'Node'
export NVM_DIR="$HOME/.nvm"
if [[ ! -s $NVM_DIR/nvm.sh ]]; then
    touch .zshrc
    curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.8/install.sh | PROFILE="$HOME/.zshrc" bash
fi
if ! grep -qs 'nvm.sh' .zshrc; then
    printf '\nexport NVM_DIR="$HOME/.nvm"\n. "$NVM_DIR/nvm.sh"\n' >> .zshrc
fi
. "$NVM_DIR/nvm.sh" --no-use
nvm install "$major"
nvm alias default "$major"
step 'Pi and Vibes'
if [[ $(pi --version 2>/dev/null || true) != "$pinned" ]]; then
    npm install -g --before "$before" "@earendil-works/pi-coding-agent@$pinned"
fi
pi install git:github.com/tmustier/vibes
root="$PI_CODING_AGENT_DIR/git/github.com/tmustier/vibes"
[[ -x $root/scripts/vibes && -s $root/prompts/onboard.md && -d $root/node_modules ]]
record connect
trap - EXIT
echo 'Pi is installed. Return to Vibes to sign in.'
open -b com.github.tmustier.vibes
