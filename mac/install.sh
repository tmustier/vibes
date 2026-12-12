# Appended to the Terminal preamble by mac/build. Never replace a checkout or schedule updates here.
if [[ ! -e "$repo" ]]; then
    mkdir -p "$(dirname "$repo")"
    git clone https://github.com/tmustier/vibes.git "$repo"
elif [[ ! -x "$repo/scripts/home-vibes" ]]; then
    echo "Not a Personal Vibes checkout: $repo. Review it before installing." >&2
    exit 1
fi
cd "$repo"
if [[ ! -s "$HOME/.nvm/nvm.sh" ]]; then
    echo 'Install nvm first: https://github.com/tmustier/vibes#install-on-a-mac' >&2
    exit 1
fi
source "$HOME/.nvm/nvm.sh" --no-use
nvm use "$(cat .node-version)"
npm ci --omit=dev --ignore-scripts
npm install -g --ignore-scripts \
    --before "$(node -p 'require("./package.json").piDependencyCutoff')" \
    "@earendil-works/pi-coding-agent@$(node -p 'require("./package.json").devDependencies["@earendil-works/pi-coding-agent"]')"
pi install "$repo"
exec pi
