#!/bin/bash
set -eu
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p "$root/repo/scripts" "$root/bin"
cp "$(dirname "$0")/../scripts/home-vibes" "$root/repo/scripts/home-vibes"
printf '#!/bin/bash\nprintf "home:%%s\\n" "$*"\n' >"$root/repo/scripts/vibes"
chmod +x "$root/repo/scripts/vibes"
ln -s "$root/repo/scripts/home-vibes" "$root/bin/vibes"
actual=$("$root/bin/vibes" features)
[ "$actual" = 'home:features' ] || { echo "Wrong package root: $actual"; exit 1; }
actual=$("$root/bin/vibes" report /synthetic/session.jsonl fixed)
[ "$actual" = 'home:report /synthetic/session.jsonl fixed' ] || { echo "Report did not reach the configurable destination"; exit 1; }
for command in refresh hotfix hotfix-check install-jobs; do
  if "$root/bin/vibes" "$command" >"$root/result" 2>&1; then
    echo "Home command unexpectedly allowed $command"; exit 1
  else
    [ "$?" -eq 2 ] || { echo "Wrong exit status for $command"; exit 1; }
  fi
  grep -q 'This home setup does not run managed refresh or hotfix commands.' "$root/result"
  ! grep -q '^home:' "$root/result" || { echo "Forwarded $command to work updater"; exit 1; }
done
# The home wrapper and shared CLI forward broker commands without opting in during an update.
cp "$(dirname "$0")/../scripts/vibes" "$root/repo/scripts/vibes"
printf 'console.log(JSON.stringify(process.argv.slice(2)))\n' >"$root/repo/scripts/mcp-broker.mjs"
actual=$("$root/bin/vibes" mcp-broker on first 'another server')
[ "$actual" = '["on","first","another server"]' ] || { echo "Wrong broker arguments: $actual"; exit 1; }
echo 'home command follows its symlink, forwards broker commands and excludes work jobs: ok'
