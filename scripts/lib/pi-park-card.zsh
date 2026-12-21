# Sourced by lib/pi-park-wait.zsh. While a session is parked, the waiter shows a short card on the
# alternate screen instead of Pi's last frame, which the terminal cannot reflow: what the session
# was about at the top, and at the bottom an editor box where the placeholder and Pi draw theirs.
# The card is drawn again whenever the pane is resized (pi_park_card_watch_resize).
#
# The park extension writes the card's text to "$PI_PARK_FILE.card", NUL-separated: tui mode
# ("fullscreen" or "regular"), title, cwd, model, the last prompt, the start of the last reply.
# Pi printed its transcript on the shell screen when it quit; leaving the alternate screen
# shows it again.
#
# The first key the user presses wakes Pi and is kept: the waiter adds it to the draft the park
# extension restores, and shows it in the box. In fullscreen mode the card stays up while Pi
# loads, the terminal echoes further typing into the box, and Pi reads that typing once ready,
# as with the first start's placeholder (lib/pi-park-placeholder.zsh).

typeset -ga pi_park_card
pi_park_card_parked_at=$EPOCHSECONDS
pi_park_card_branch=""
pi_park_card_since=""

# pi_park_card_load FILE: reads the card. False when there is none, as from an older extension.
pi_park_card_load() {
	[[ -s $1 ]] || return 1
	pi_park_card=("${(@0)$(<"$1")}")
	(( ${#pi_park_card} >= 6 )) || return 1
	pi_park_card_branch=$(git -C "$pi_park_card[3]" symbolic-ref --short -q HEAD 2>/dev/null)
	return 0
}

# How long ago the session parked, in $REPLY. Set rather than printed, so the waiter's idle
# loop can check it without starting a process.
pi_park_card_age() {
	local -i seconds=$(( EPOCHSECONDS - pi_park_card_parked_at ))
	if (( seconds < 60 )); then REPLY="just now"
	elif (( seconds < 3600 )); then REPLY="$(( seconds / 60 ))m ago"
	elif (( seconds < 86400 )); then REPLY="$(( seconds / 3600 ))h ago"
	else REPLY="$(( seconds / 86400 ))d ago"
	fi
}

# pi_park_card_watch_resize PID: starts a helper that sends PID SIGUSR1 whenever the pane is
# resized, and puts the helper's PID in $REPLY. zsh holds a SIGWINCH trap while a script runs,
# reads or waits in zselect, and runs it only once those return; the waiter spends its time in
# `read -t`, so its own trap would redraw seconds late. The one place zsh runs the trap at once
# is the `wait` builtin, so the helper waits on a sleeping child and forwards the signal. SIGUSR1
# interrupts the waiter's read straight away. Idle, neither process uses CPU. The helper ends
# when told to, or by itself within the hour once PID is gone.
pi_park_card_watch_resize() {
	/bin/zsh -f -c '
		trap "kill -USR1 $1 2>/dev/null || exit" WINCH
		trap "kill \$! 2>/dev/null; exit" TERM HUP
		while kill -0 $1 2>/dev/null; do
			/bin/sleep 3600 &
			wait $!
			kill $! 2>/dev/null
		done' pi-park-resize "$1" </dev/null >/dev/null 2>&1 &
	REPLY=$!
}

# pi_park_card_wrap TEXT WIDTH MAX: TEXT's words in lines of at most WIDTH characters, in $reply.
# The last of MAX lines ends in … when the text goes on.
pi_park_card_wrap() {
	local text=$1 word line="" last
	local -i width=$2 max=$3
	reply=()
	(( width > 0 && max > 0 )) || return
	for word in ${=text}; do
		while (( ${#word} > width )); do
			[[ -n $line ]] && { reply+=("$line"); line=""; }
			reply+=("${word[1,width]}")
			word=${word[width+1,-1]}
		done
		if [[ -z $line ]]; then
			line=$word
		elif (( ${#line} + 1 + ${#word} <= width )); then
			line+=" $word"
		else
			reply+=("$line")
			line=$word
		fi
		(( ${#reply} > max )) && break
	done
	[[ -n $line ]] && reply+=("$line")
	if (( ${#reply} > max )); then
		reply=("${(@)reply[1,max]}")
		last=$reply[max]
		(( ${#last} >= width )) && last=${last[1,width-1]}
		reply[max]="$last…"
	fi
}

# TEXT cut to WIDTH characters, ending in … when cut.
pi_park_card_clip() {
	local text=$1
	local -i width=$2
	(( width < 1 )) && return
	(( ${#text} > width )) && text="${text[1,width-1]}…"
	print -rn -- "$text"
}

# The draft as one line, keeping its end when it is too long for WIDTH.
pi_park_card_draft_tail() {
	local -i width=$2
	local text=${${(f)1}[@]}
	text=${${text//[[:cntrl:]]/ }##[[:space:]]#}
	(( ${#text} > width )) && text="…${text[-(width - 1),-1]}"
	print -rn -- "$text"
}

# True when the time since parking shown on the card has moved on. No process is started.
pi_park_card_stale() {
	pi_park_card_age
	[[ $REPLY != $pi_park_card_since ]]
}

# pi_park_card_draw STATE DRAFT: STATE is "waiting" or "resuming".
pi_park_card_draw() {
	local state=$1 draft=$2 size out="" age title meta line bar label hint
	size=$(stty size 2>/dev/null) || return
	local -i rows=${size% *} cols=${size#* } row=2 width
	(( rows > 0 && cols > 0 )) || return
	pi_park_card_age
	pi_park_card_since=$REPLY
	age=$REPLY
	title=$pi_park_card[2]
	local where=$pi_park_card[3] rest=""
	# Spelled out: in a `local` assignment zsh expands a `~` replacement back into $HOME.
	[[ -n $HOME && ( $where == $HOME || $where == $HOME/* ) ]] && where="~${where#$HOME}"
	[[ -n $pi_park_card_branch ]] && rest+=" ($pi_park_card_branch)"
	[[ -n $pi_park_card[4] ]] && rest+=" · $pi_park_card[4]"
	# A long path loses its start rather than pushing the branch and model off the line.
	local -i room=$(( cols - 2 - ${#rest} ))
	(( ${#where} > room && room > 8 )) && where="…${where[-(room - 1),-1]}"
	meta=$where$rest

	# One synchronized frame, without autowrap so a line too wide is cut rather than wrapped.
	out+=$'\e[?2026h\e[?25l\e[?7l\e[H\e[2J'
	# The box takes the rows above the bottom one, as Pi's editor and footer do.
	local -i box=$(( rows - 3 )) last_text_row=$(( rows - 5 ))
	if (( last_text_row >= 2 )); then
		out+=$'\e[2;2H\e[1m⏸ '"$(pi_park_card_clip "$title" $(( cols - 4 )))"$'\e[22m'
		row=3
		if (( row <= last_text_row )); then
			out+=$'\e['"$row"$';2H\e[2m'"$(pi_park_card_clip "$meta" $(( cols - 2 )))"$'\e[22m'
			row+=2
		fi
		width=$(( cols - 6 ))
		# agent-default (not a user rule): 2026-12-21. Enough to recognise the session at a glance.
		local -i prompt_lines=2 reply_lines=6
		if [[ -n $pi_park_card[5] ]] && (( row <= last_text_row )); then
			pi_park_card_wrap "$pi_park_card[5]" $width $(( prompt_lines < last_text_row - row + 1 ? prompt_lines : last_text_row - row + 1 ))
			label="you"
			for line in $reply; do
				out+=$'\e['"$row"$';2H\e[2m'"${(r:4:)label}"$'\e[22m'"$line"
				label=""
				row+=1
			done
			row+=1
		fi
		if [[ -n $pi_park_card[6] ]] && (( row <= last_text_row )); then
			pi_park_card_wrap "$pi_park_card[6]" $width $(( reply_lines < last_text_row - row + 1 ? reply_lines : last_text_row - row + 1 ))
			label="pi"
			for line in $reply; do
				out+=$'\e['"$row"$';2H\e[2m'"${(r:4:)label}"$'\e[22m'"$line"
				label=""
				row+=1
			done
		fi
	fi

	if (( box >= 1 && cols > 10 )); then
		label=" ⏸ parked $age "
		(( ${#label} + 4 > cols )) && label=""
		bar=${(pl:cols - 3 - ${#label}::─:)}
		draft=$(pi_park_card_draft_tail "$draft" $(( cols - 5 )))
		out+=$'\e['"$box"$';1H\e[2m╭'"$bar$label"$'─╮\r\n│'"${(l:cols - 2:: :)}"$'│\r\n╰'"${(pl:cols - 2::─:)}"$'╯\e[22m'
		if [[ $state == waiting ]]; then
			hint=" any key resumes · ctrl-c closes"
		else
			hint=" resuming…"
		fi
		out+=$'\e['"$rows"$';1H\e[2m'"$(pi_park_card_clip "$hint" $(( cols - 1 )))"$'\e[22m'
		# Like the placeholder: a reverse-video block stands in for the hidden cursor, and the
		# terminal echoes typing over it while Pi loads.
		local -i column=$(( 3 + ${#draft} ))
		out+=$'\e['"$(( box + 1 ))"$';3H'"$draft"$'\e[7m \e[27m\e['"$(( box + 1 ))"';'"$column"'H'
	fi
	out+=$'\e[?7h\e[?2026l'
	print -rn -- "$out"
}
