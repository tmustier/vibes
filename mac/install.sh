# Appended to the Terminal preamble by mac/build. Never replace an existing checkout.
mkdir -p "$PI_CODING_AGENT_DIR"
state="$PI_CODING_AGENT_DIR/vibes-home-bootstrap"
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
step 'Personal Vibes'
trap failed EXIT
if [[ ! -e "$repo" ]]; then
    mkdir -p "$(dirname "$repo")"
    git clone https://github.com/tmustier/vibes.git "$repo"
elif [[ ! -x "$repo/scripts/home-vibes" ]]; then
    echo "Not a Personal Vibes checkout: $repo. Review it before installing." >&2
    exit 1
fi
step Node
cd "$repo"
if [[ ! -s "$HOME/.nvm/nvm.sh" ]]; then
    echo 'Install nvm first: https://github.com/tmustier/vibes#install-on-a-mac' >&2
    exit 1
fi
source "$HOME/.nvm/nvm.sh" --no-use
nvm use "$(cat .node-version)"
step 'Pi and Vibes'
npm ci --omit=dev --ignore-scripts
npm install -g --ignore-scripts \
    --before "$(node -p 'require("./package.json").piDependencyCutoff')" \
    "@earendil-works/pi-coding-agent@$(node -p 'require("./package.json").devDependencies["@earendil-works/pi-coding-agent"]')"
pi install "$repo"
step "Nightly updates"
"$repo/scripts/home-install-job"
record connect
trap - EXIT
echo 'Pi is installed. Return to Vibes to sign in.'
open -b com.github.tmustier.vibes
