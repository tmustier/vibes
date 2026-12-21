# Waits while a session is parked: for a key, a touch of "$PI_PARK_FILE.wake", or one of the
# session's wake-ups. Exits 0 to wake Pi, 130 when the user ends the parked session. On a
# terminal it shows the parked card (lib/pi-park-card.zsh) on the alternate screen; the
# launcher leaves that screen.
#
# The launcher runs this as `/bin/zsh <park-bin>/pi --pi-park-wait`, in its own process, with
# park-bin first on PATH, so it can report the session's resume command (OSC 7577) for itself.
# A terminal such as Rex trusts that report only from a process that looks like the program the
# command starts: zsh running the file `pi` finds on the PATH the process started with, with no
# shell flags. The launcher itself runs as `zsh -d -f -i`, which Rex does not trust.
emulate -L zsh
zmodload zsh/datetime

wake_file="$PI_PARK_FILE.wake"
wakeon_file="$PI_PARK_FILE.wakeon"
resume_file="$PI_PARK_FILE.resume"
draft_file="$PI_PARK_FILE.draft"
print -rn -- $$ > "$PI_PARK_FILE.waiter"
source "${0:A:h}/pi-park-resume.zsh"
source "${0:A:h}/pi-park-card.zsh"

# True when a wake-up the parked session scheduled is due: "at <epoch s>", "pid <n>" or
# "path <file>" per line. The relaunched Pi decides which wake-up fired and tells the agent.
wake_due() {
	[[ -s "$wakeon_file" ]] || return 1
	local kind value error
	while IFS=' ' read -r kind value; do
		# zsh arithmetic can execute command substitutions in array subscripts.
		case "${kind}:$value" in
			at:<->) (( EPOCHSECONDS >= value )) && return 0 ;;
			pid:<->) error=$(kill -0 "$value" 2>&1) || [[ $error == *"not permitted"* ]] || return 0 ;;
			path:*) [[ -e "$value" ]] && return 0 ;;
		esac
	done < "$wakeon_file"
	return 1
}

# Ctrl-Z did nothing while the launcher waited itself; it must not stop this process either.
trap '' TSTP
# Ending the parked session on purpose removes the record. SIGHUP and SIGTERM keep it: that is
# what a terminal restart sends, which is when the terminal needs it.
trap 'pi_park_resume_clear; exit 130' INT

if [[ -t 1 && -s "$resume_file" ]]; then
	typeset -a resume
	resume=("${(@0)$(<"$resume_file")}")
	pi_park_resume_report "$resume[1]" "${(@)resume[2,-1]}"
fi

draft=""
# Keeps a trailing newline, which $(<file) would drop.
[[ -e "$draft_file" ]] && IFS= read -r -d '' draft < "$draft_file"
card=0
if [[ -t 0 && -t 1 ]] && pi_park_card_load "$PI_PARK_FILE.card"; then
	card=1
	printf '\e[?1049h'
	pi_park_card_draw waiting "$draft"
	TRAPUSR1() { pi_park_card_draw waiting "$draft" }
	pi_park_card_watch_resize $$
	resize_helper=$REPLY
	# Ends the helper however the waiter ends. SIGHUP and SIGTERM still end the waiter without
	# clearing the resume record.
	trap 'kill $resize_helper 2>/dev/null' EXIT
	trap 'exit 129' HUP
	trap 'exit 143' TERM
else
	printf '\e[2m⏸ parked · any key wakes it\e[0m'
fi

if [[ -t 0 ]]; then
	key=""
	until read -s -k 1 -t 2 key; do
		[[ -e "$wake_file" ]] && break
		wake_due && break
		(( card )) && pi_park_card_stale && pi_park_card_draw waiting "$draft"
	done
	if [[ $key == [[:print:]] ]]; then
		# The key that woke Pi is the start of what the user types next: keep it after the draft.
		draft+=$key
		print -rn -- "$draft" > "$draft_file"
	elif [[ $key == $'\e' ]]; then
		# Drop the rest of an escape sequence, such as an arrow key, so Pi does not read it as text.
		while read -s -k 1 -t 0.05 key; do :; done
	fi
	if (( card )); then
		kill $resize_helper 2>/dev/null
		unfunction TRAPUSR1
		pi_park_card_draw resuming "$draft"
	fi
else
	until [[ -e "$wake_file" ]] || wake_due; do
		sleep 2
	done
fi
# The relaunched Pi reports its own record. A terminal would prefer this one, as its ancestor's.
pi_park_resume_clear
exit 0
