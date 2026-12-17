#!/bin/bash
# scripts/lib/pi-park-wait.zsh wake_due: a parked session's wake-ups file is read as data, never
# run. zsh arithmetic evaluates command substitutions in array subscripts, so "at" and "pid"
# values must be plain integers.
set -euo pipefail
cd "$(dirname "$0")/.."
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
due() {
	printf '%s\n' "$@" >"$scratch/wakeon"
	/bin/zsh -f -c 'emulate -L zsh; zmodload zsh/datetime; wakeon_file=$1
		eval "$(sed -n "/^wake_due() {/,/^}/p" scripts/lib/pi-park-wait.zsh)"
		cd "$2" && wake_due' zsh "$scratch/wakeon" "$scratch"
}
! due "at a[\$(touch ran-at)]" "pid a[\$(touch ran-pid)]" || { echo "FAIL: non-integer wake-ups counted as due"; exit 1; }
[ ! -e "$scratch/ran-at" ] && [ ! -e "$scratch/ran-pid" ] || { echo "FAIL: a wake-up value ran a command"; exit 1; }
due "at 1" || { echo "FAIL: a past time is due"; exit 1; }
! due "at 99999999999" "pid $$" || { echo "FAIL: a future time or a live process is due"; exit 1; }
due "pid 99999999" || { echo "FAIL: an exited process is due"; exit 1; }
echo "park wake-ups are read as data: ok"
