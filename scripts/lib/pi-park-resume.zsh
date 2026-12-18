# Program Resume (OSC 7577) for a parked session, so a terminal restart reopens it:
# https://www.superlogical.com/rex/docs/build/program-resume
# Parking quits Pi, which clears Pi's own record, so the launcher reports the relaunch
# command for itself while it holds the terminal. Pi removes OSC7577_TOKEN only from its
# own environment, so the launcher still has the terminal's token.

# Limits every terminal accepts (the same as pi-tui's program-resume.ts).
pi_park_resume_max_bytes=2048
pi_park_resume_max_argv=64

pi_park_resume_base64() {
	print -rn -- "$1" | base64 | tr -d '\n'
}

# Sends one report for this launcher: "argv=…:cwd=…" or "clear=1".
pi_park_resume_send() {
	local body="pid=${$}:time=${EPOCHSECONDS}:${1}" mac
	# The token goes in on standard input, never on a command line.
	if (( $+commands[sha256sum] )); then
		mac=$(print -rn -- "$body:$OSC7577_TOKEN" | sha256sum)
	else
		mac=$(print -rn -- "$body:$OSC7577_TOKEN" | shasum -a 256)
	fi
	printf '\e]7577;%s:mac=%s\e\\' "$body" "${mac%% *}"
}

# pi_park_resume_report CWD PROGRAM [ARG...]: a terminal restart runs the command in CWD.
pi_park_resume_report() {
	[[ -n $OSC7577_TOKEN ]] || return 0
	local cwd=$1 arg
	shift
	local -a encoded
	# A command the protocol cannot carry is cleared, so an older one is not resumed instead.
	if (( $# > pi_park_resume_max_argv )) || [[ $cwd != /* ]]; then
		pi_park_resume_report_clear
		return
	fi
	for arg in "$@"; do
		if [[ $arg == *[[:cntrl:]]* ]]; then
			pi_park_resume_report_clear
			return
		fi
		encoded+=("$(pi_park_resume_base64 "$arg")")
	done
	local fields="argv=${(j:,:)encoded}:cwd=$(pi_park_resume_base64 "$cwd")"
	# Body, ":mac=", 64 hex digits and the OSC framing must fit.
	if (( ${#fields} + 120 > pi_park_resume_max_bytes )); then
		pi_park_resume_report_clear
		return
	fi
	# Marked before it is sent: Ctrl-C can arrive as soon as the report reaches the terminal, and its trap
	# must then clear it. Clearing a record that was never sent is harmless.
	pi_park_resume_reported=1
	pi_park_resume_send "$fields"
}

# Removes the launcher's record: before Pi relaunches and reports its own, or when the user
# ends the parked session. Not on SIGHUP or SIGTERM, which is when the terminal needs it.
pi_park_resume_clear() {
	(( pi_park_resume_reported )) || return 0
	pi_park_resume_report_clear
}

pi_park_resume_report_clear() {
	[[ -n $OSC7577_TOKEN ]] || return 0
	pi_park_resume_send "clear=1"
	pi_park_resume_reported=0
}
