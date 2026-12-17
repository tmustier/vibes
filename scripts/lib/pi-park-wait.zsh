# Waits while a session is parked: for a key, a touch of "$PI_PARK_FILE.wake", or one of the
# session's wake-ups. Exits 0 to wake Pi, 130 when the user ends the parked session.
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
print -rn -- $$ > "$PI_PARK_FILE.waiter"
source "${0:A:h}/pi-park-resume.zsh"

# True when a wake-up the parked session scheduled is due: "at <epoch s>", "pid <n>" or
# "path <file>" per line. The relaunched Pi decides which wake-up fired and tells the agent.
wake_due() {
	[[ -s "$wakeon_file" ]] || return 1
	local kind value
	while IFS=' ' read -r kind value; do
		case $kind in
			# Arithmetic evaluates command substitutions in array subscripts: integers only.
			at) [[ $value == <-> ]] && (( EPOCHSECONDS >= value )) && return 0 ;;
			pid)
				[[ $value == <-> ]] || continue
				kill -0 "$value" 2>/dev/null || [[ $(kill -0 "$value" 2>&1) == *"not permitted"* ]] || return 0 ;;
			path) [[ -e "$value" ]] && return 0 ;;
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

if [[ -t 0 ]]; then
	until read -s -k 1 -t 2; do
		[[ -e "$wake_file" ]] && break
		wake_due && break
	done
else
	until [[ -e "$wake_file" ]] || wake_due; do
		sleep 2
	done
fi
# The relaunched Pi reports its own record. A terminal would prefer this one, as its ancestor's.
pi_park_resume_clear
exit 0
