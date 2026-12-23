# Sourced by lib/pi-park-wait.zsh. While a session is parked, the waiter shows a card on the
# alternate screen instead of Pi's last frame, which the terminal cannot reflow: the session's
# name and folder, when it parked, and its arc abridged (the first prompt, how many exchanges
# came between, and the latest exchange ending with its reply), above an editor box where the
# placeholder and Pi draw theirs. The card is drawn again whenever the pane is resized
# (pi_park_card_watch_resize), fitting the arc to the new size.
#
# The park extension (lib/park-card.ts) writes "$PI_PARK_FILE.card", NUL-separated: "3", tui mode
# ("fullscreen" or "regular"), session name, cwd, model, and four escape sequences that start
# Pi's theme colours (editor border, user message background, user message text, muted). It
# draws the arc ahead, with Pi's own Markdown and Traceline's tool rows, at a range of pane
# widths, one file per width in "$PI_PARK_FILE.card.d/<width>". Each file holds the arc's parts,
# NUL-separated: a code, U+001F, then the part's lines, newline-separated and already fitted to
# the width. The codes: F first prompt, G gap (a count of exchanges), C context (the end of the
# reply a short prompt answers), U prompt, N notice, M more (a count of steps left out), T a
# tool call's trace row, A text between tool calls, R the latest reply. This file only chooses
# which lines fit the pane's height. An extension from before the arc wrote six fields: mode,
# title, cwd, model, the last prompt and the start of the reply; the card shows those as text.
# Pi printed its transcript on the shell screen when it quit; leaving the alternate screen
# shows it again.
#
# The first key the user presses wakes Pi and is kept: the waiter adds it to the draft the park
# extension restores, and shows it in the box. In fullscreen mode the card stays up while Pi
# loads, the terminal echoes further typing into the box, and Pi reads that typing once ready,
# as with the first start's placeholder (lib/pi-park-placeholder.zsh).

typeset -gA pi_park_card
typeset -ga pi_park_card_parts pi_park_card_widths
pi_park_card_parked_at=$EPOCHSECONDS
pi_park_card_branch=""
pi_park_card_since=""
pi_park_card_dir=""
# The width whose parts are in pi_park_card_parts.
pi_park_card_width=0

# pi_park_card_load FILE: reads the card. False when there is none.
pi_park_card_load() {
	[[ -s $1 ]] || return 1
	local -a fields
	fields=("${(@0)$(<"$1")}")
	pi_park_card_parts=()
	pi_park_card_widths=()
	pi_park_card_width=0
	if [[ $fields[1] == 3 ]] && (( ${#fields} >= 9 )); then
		pi_park_card=(mode "$fields[2]" name "$fields[3]" cwd "$fields[4]" model "$fields[5]"
			border "$fields[6]" user_bg "$fields[7]" user_text "$fields[8]" muted "$fields[9]" legacy "")
		pi_park_card_dir="$1.d"
		local -a files
		files=("$pi_park_card_dir"/<->(N))
		pi_park_card_widths=(${(on)files:t})
	elif (( ${#fields} >= 6 )); then
		pi_park_card=(mode "$fields[1]" name "$fields[2]" cwd "$fields[3]" model "$fields[4]"
			border "" user_bg "" user_text "" muted "" legacy "$fields[5]"$'\x1f'"$fields[6]")
		pi_park_card_dir=""
	else
		return 1
	fi
	pi_park_card_branch=$(git -C "$pi_park_card[cwd]" symbolic-ref --short -q HEAD 2>/dev/null)
	return 0
}

# pi_park_card_parts_for COLS: the arc's parts for a pane COLS wide in pi_park_card_parts, read
# from the widest file that fits. Read again only when that file changes.
pi_park_card_parts_for() {
	local -i cols=$1 width=0 w
	for w in $pi_park_card_widths; do
		(( w <= cols )) && width=w
	done
	(( width == pi_park_card_width )) && return
	pi_park_card_width=$width
	pi_park_card_parts=()
	(( width )) && [[ -s $pi_park_card_dir/$width ]] && pi_park_card_parts=("${(@0)$(<"$pi_park_card_dir/$width")}")
}

# The legacy card's prompt and reply as parts, as plain text wrapped to COLS.
pi_park_card_legacy_parts() {
	local -i cols=$1
	local prompt=${pi_park_card[legacy]%%$'\x1f'*} answer=${pi_park_card[legacy]#*$'\x1f'}
	pi_park_card_parts=()
	if [[ -n $prompt ]]; then
		pi_park_card_wrap "$prompt" $(( cols - 2 )) 100
		pi_park_card_parts+=("U"$'\x1f'"${(pj:\n:)${(@)reply/#/ }}")
	fi
	if [[ -n $answer ]]; then
		pi_park_card_wrap "$answer" $(( cols - 2 )) 100
		pi_park_card_parts+=("R"$'\x1f'"${(pj:\n:)${(@)reply/#/ }}")
	fi
	pi_park_card_width=0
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

# pi_park_card_watch_resize PID: starts a helper that writes a byte to a pipe whenever the pane
# is resized, putting the read fd in $REPLY and the helper's PID in $pi_park_card_resize_pid.
# zsh holds a SIGWINCH trap while a script runs, reads or waits in zselect, and runs it only once
# those return; the waiter spends its time in zselect, so its own trap would redraw seconds late.
# The one place zsh runs the trap at once is the `wait` builtin, so the helper waits on a sleeping
# child and wakes the waiter's zselect over a pipe. Drawing stays in the waiter's main loop rather
# than a signal trap, so a resize can never re-enter a draw or fork while stdout's stdio lock is
# held. Idle, neither process uses CPU. The helper ends when told to, or by itself within the hour
# once PID is gone.
pi_park_card_watch_resize() {
	local fd pid
	exec {fd}< <(exec /bin/zsh -f -c '
		zmodload zsh/system
		print -r -- $$
		trap "kill \$! 2>/dev/null" EXIT
		trap "syswrite -o 1 . || exit" WINCH
		trap "kill \$! 2>/dev/null; exit" TERM HUP PIPE
		while kill -0 $1 2>/dev/null; do
			/bin/sleep 3600 &
			wait $!
			kill $! 2>/dev/null
		done' pi-park-resize "$1" </dev/null 2>/dev/null)
	if read -r -u $fd pid && [[ $pid == <-> ]]; then
		pi_park_card_resize_pid=$pid
		REPLY=$fd
	else
		exec {fd}<&- 2>/dev/null
		pi_park_card_resize_pid=""
		REPLY=""
	fi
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

# TEXT cut to WIDTH columns, ending in … when cut. The (m) flag, here and below, counts the
# columns text takes on screen: Chinese or Japanese characters and emoji take two.
pi_park_card_clip() {
	local text=$1
	local -i width=$2
	(( width < 1 )) && return
	(( ${(m)#text} > width )) && text="${(mr:width - 1:)text}…"
	print -rn -- "$text"
}

# The draft as one line, keeping its end when it is too long for WIDTH.
pi_park_card_draft_tail() {
	local -i width=$2
	local text=${${(f)1}[@]}
	text=${${text//[[:cntrl:]]/ }##[[:space:]]#}
	(( ${(m)#text} > width )) && text="…${(ml:width - 1:)text}"
	print -rn -- "$text"
}

# Writes $1 directly to fd 1 without libc stdio buffering or FILE* locking, so an async signal
# (such as Ctrl-C) cannot deadlock a forked child in fileno(stdout) if it lands mid-frame.
pi_park_card_write() {
	setopt localoptions no_multibyte
	local data=$1
	local -i len=${#data} written=0 n=0
	while (( written < len )); do
		if syswrite -c n -o 1 -- "${data[written+1,-1]}"; then
			(( n > 0 )) || return 1
			written+=$n
		elif [[ $errnos[$ERRNO] == EINTR ]]; then
			continue
		else
			return 1
		fi
	done
}

# True when the time since parking shown on the card has moved on. No process is started.
pi_park_card_stale() {
	pi_park_card_age
	[[ $REPLY != $pi_park_card_since ]]
}

# pi_park_card_folder PATH WIDTH: PATH in at most WIDTH columns, in $REPLY. Whole folders go
# from the start, so the session's own folder keeps its name.
pi_park_card_folder() {
	local folder=$1
	local -i width=$2
	while (( ${(m)#folder} > width )) && [[ ${folder#…/} == */* ]]; do
		folder="…/${${folder#…/}#*/}"
	done
	(( ${(m)#folder} > width && width > 1 )) && folder="…${(ml:width - 1:)folder}"
	REPLY=$folder
}

# pi_park_card_draw STATE DRAFT: STATE is "waiting" or "resuming".
pi_park_card_draw() {
	setopt localoptions extendedglob
	local state=$1 draft=$2 size out="" line text hint label item code body
	size=$(stty size 2>/dev/null) || return
	local -i rows=${size% *} cols=${size#* } row=1 i n
	(( rows > 0 && cols > 0 )) || return
	pi_park_card_age
	pi_park_card_since=$REPLY
	local age=$REPLY
	local R=$'\e[0m' B=$'\e[1m'
	# Pi's theme colours, greyed by the extension, or plain ones from a card without them.
	local border=${pi_park_card[border]:-$'\e[2m'} muted=${pi_park_card[muted]:-$'\e[2m'}
	local user_bg=${pi_park_card[user_bg]:-$'\e[48;5;236m'}
	# Text starts in column 2 and stops a column short of the edge, as Pi's transcript does.
	local -i width=$(( cols - 3 ))

	local name=$pi_park_card[name] where=$pi_park_card[cwd] branch=""
	# Spelled out: in a `local` assignment zsh expands a `~` replacement back into $HOME.
	[[ -n $HOME && ( $where == $HOME || $where == $HOME/* ) ]] && where="~${where#$HOME}"
	[[ -n $pi_park_card_branch ]] && branch=" ($pi_park_card_branch)"

	# One synchronized frame, without autowrap so a line too wide is cut rather than wrapped.
	out+=$'\e[?2026h\e[?25l\e[?7l\e[H\e[2J'
	# The editor box takes the three rows above the bottom one, as Pi's editor and footer do.
	local -i box=$(( rows - 3 ))
	if (( box > 2 && width > 4 )); then
		# The name in bold, then the folder, on one line when both fit and on two when not.
		local -a head
		pi_park_card_folder "$where" $(( width - ${(m)#branch} ))
		local folder=$REPLY
		if (( ${#name} )) && (( ${(m)#name} + 3 + ${(m)#where} + ${(m)#branch} <= width )); then
			head=("$B$name$R$muted · $where$branch$R")
		elif (( ${#name} )); then
			head=("$B$(pi_park_card_clip "$name" $width)$R" "$muted$(pi_park_card_clip "$folder$branch" $width)$R")
		else
			text=$(pi_park_card_clip "$folder$branch" $width)
			head=("$B${text[1,${#folder}]}$R$muted${text[${#folder}+1,-1]}$R")
		fi
		head+=("$muted$(pi_park_card_clip "⏸ Parked $age" $width)$R")
		for line in $head; do
			(( row + 1 < box )) || break
			row+=1
			out+=$'\e['"$row"$';2H'"$line"
		done
	fi

	# The arc, in the rows between the header and a blank row above the box.
	local -i top=$(( row + 2 )) bottom=$(( box - 2 ))
	local -i space=$(( bottom - top + 1 ))
	if (( space > 0 && cols > 8 )); then
		if [[ -n $pi_park_card[legacy] ]]; then
			pi_park_card_legacy_parts $cols
		else
			pi_park_card_parts_for $cols
		fi
		local -a first_lines context_lines opening_lines latest_lines entries part_lines
		local opening_code=""
		local -i gap=0 more=0
		for item in $pi_park_card_parts; do
			code=${item[1]}
			body=${item[3,-1]}
			case $code in
				F) first_lines=("${(@f)body}") ;;
				G) gap=$body ;;
				C) context_lines=("${(@f)body}") ;;
				R) latest_lines=("${(@f)body}") ;;
				M) more+=$body ;;
				U|N)
					if [[ -z $opening_code ]] && (( ${#entries} == 0 )); then
						opening_code=$code
						opening_lines=("${(@f)body}")
					else
						# A prompt or text between steps shows its first two lines.
						part_lines=("${(@f)body}")
						entries+=("$code"$'\x1f'"${(pj:\n:)part_lines[1,2]}")
					fi ;;
				A)
					part_lines=("${(@f)body}")
					entries+=("A"$'\x1f'"${(pj:\n:)part_lines[1,2]}") ;;
				T) entries+=("$item") ;;
			esac
		done

		# Rows for each part, given out by importance: the reply, the prompt it answers, the first
		# prompt, the context, then more of each, then the steps between. A blank row separates
		# the parts when the pane is tall enough.
		# agent-default (not a user rule): 2026-12-21. The row counts below are first guesses.
		local -i left=$space parts=0 sep=$(( space >= 14 ? 1 : 0 ))
		local -i n_first=0 n_gap=0 n_context=0 n_opening=0 n_latest=0 n_steps=0 folded=0
		# pi_park_card_fit PART WANT: gives PART up to WANT rows in all, if any are left.
		pi_park_card_fit() {
			local -i have=${(P)1} extra=$(( $2 - ${(P)1} )) cost
			(( extra > 0 )) || return
			cost=$(( have ? 0 : sep * (parts > 0) ))
			(( left - cost >= 1 )) || return
			(( extra > left - cost )) && extra=$(( left - cost ))
			(( have )) || parts+=1
			: ${(P)1::=$(( have + extra ))}
			left=$(( left - cost - extra ))
		}
		# pi_park_card_trim PART LINES MAX: PART shows the end of the array LINES. When that cuts
		# it, gives back the rows of blank lines at the cut, and of the lines before a paragraph
		# that starts within MAX lines of it, so the text doesn't start mid-table or mid-list.
		pi_park_card_trim() {
			local -a lines=("${(@P)2}")
			local -i n=${(P)1} max=$3 drop=0 k
			(( n && n < ${#lines} )) || return
			lines=("${(@)lines[-n,-1]}")
			for (( k = 1; k < n; k++ )); do
				if [[ -z ${${lines[k]//$'\e'\[[0-9;:]#m/}//[[:space:]]/} ]]; then
					drop=k
				elif (( drop || k >= max )); then
					break
				fi
			done
			: ${(P)1::=$(( n - drop ))}
			left+=$drop
		}
		pi_park_card_fit n_latest $(( ${#latest_lines} < 6 ? ${#latest_lines} : 6 ))
		pi_park_card_fit n_opening $(( ${#opening_lines} < 3 ? ${#opening_lines} : 3 ))
		if (( ${#first_lines} )); then
			pi_park_card_fit n_first $(( ${#first_lines} < 2 ? ${#first_lines} : 2 ))
			(( n_first && gap && left >= 1 )) && { n_gap=1; left=$(( left - 1 )); }
		fi
		pi_park_card_fit n_context $(( ${#context_lines} < 2 ? ${#context_lines} : 2 ))
		pi_park_card_fit n_first $(( ${#first_lines} < 3 ? ${#first_lines} : 3 ))
		pi_park_card_fit n_latest $(( ${#latest_lines} < 15 ? ${#latest_lines} : 15 ))
		# Trimmed before the steps are counted, so they get the rows given back.
		# agent-default (not a user rule): 2026-12-21. At most 3 lines dropped to reach a paragraph.
		pi_park_card_trim n_context context_lines 0
		pi_park_card_trim n_latest latest_lines $(( n_latest / 2 < 3 ? n_latest / 2 : 3 ))
		# The steps: the latest that fit, after a line counting the rest.
		local -i cost=0 total=0 shown=0
		for item in $entries; do
			body=${item[3,-1]}
			total+=$(( ${#body//[^$'\n']/} + 1 ))
		done
		if (( ${#entries} || more )); then
			local -i sep_cost=$(( sep * (parts > 0) ))
			local -i budget=$(( left - sep_cost ))
			if (( budget >= 1 )); then
				if (( total + (more ? 1 : 0) <= budget )); then
					shown=${#entries}
					n_steps=$(( total + (more ? 1 : 0) ))
				else
					cost=1
					for (( i = ${#entries}; i >= 1; i-- )); do
						body=${entries[i][3,-1]}
						n=$(( ${#body//[^$'\n']/} + 1 ))
						(( cost + n <= budget )) || break
						cost+=n
						shown+=1
					done
					n_steps=$cost
				fi
				folded=$(( ${#entries} - shown + more ))
				parts+=1
				left=$(( left - sep_cost - n_steps ))
			fi
		fi
		pi_park_card_fit n_latest ${#latest_lines}
		pi_park_card_fit n_opening $(( ${#opening_lines} < 6 ? ${#opening_lines} : 6 ))
		pi_park_card_fit n_context $(( ${#context_lines} < 4 ? ${#context_lines} : 4 ))
		pi_park_card_trim n_context context_lines 0
		pi_park_card_trim n_latest latest_lines $(( n_latest / 2 < 3 ? n_latest / 2 : 3 ))
		# Rows still free pad the prompts' bands, as Pi pads a user message.
		local -i pad_first=0 pad_opening=0
		(( n_opening && opening_code == U && left >= 2 )) && { pad_opening=1; left=$(( left - 2 )); }
		(( n_first && left >= 2 )) && { pad_first=1; left=$(( left - 2 )); }

		row=top
		local -i started=0
		local band="$user_bg${(l:cols:: :)}$R"
		# pi_park_card_gap: the blank row between parts.
		pi_park_card_gap() { (( started && sep )) && row+=1; started=1; }
		# pi_park_card_lines CUT LINE...: lines from column 1. CUT 1 marks the last as going on,
		# at its right edge; 2 marks the first as the end of something longer, in the left margin.
		pi_park_card_lines() {
			local cut=$1 l
			local -i first_row=row
			shift
			for l; do
				out+=$'\e['"$row"$';1H'"$l$R"
				row+=1
			done
			case $cut in
				1) out+=$'\e['"$(( row - 1 ))"';'"$cols"'H'"$user_bg$muted…$R" ;;
				2)
					# Beside a list's marker it would read as part of it, so it takes the blank row above.
					l=${1//($'\e'\[[0-9;:]#m|$'\e'\]8;[^$'\a\e']#($'\a'|$'\e'\\))/}
					if (( sep && first_row > top )) && [[ $l == [[:space:]]#([-*•]|[0-9]##.)[[:space:]]* ]]; then
						out+=$'\e['"$(( first_row - 1 ))"$';2H'"$muted…$R"
					else
						out+=$'\e['"$first_row"$';1H'"$muted…$R"
					fi ;;
			esac
		}
		# pi_park_card_band PAD CUT LINE...: a prompt on its band, padded when PAD is set.
		pi_park_card_band() {
			local -i pad=$1
			local cut=$2
			shift 2
			(( pad )) && { out+=$'\e['"$row"$';1H'"$band"; row+=1; }
			pi_park_card_lines "$cut" "$@"
			(( pad )) && { out+=$'\e['"$row"$';1H'"$band"; row+=1; }
		}
		if (( n_first )); then
			pi_park_card_gap
			pi_park_card_band $pad_first $(( n_first < ${#first_lines} )) "${(@)first_lines[1,n_first]}"
			if (( n_gap )); then
				(( gap == 1 )) && text="⋯ 1 more exchange" || text="⋯ $gap more exchanges"
				out+=$'\e['"$row"$';2H'"$muted$text$R"
				row+=1
			fi
		fi
		if (( n_context )); then
			pi_park_card_gap
			pi_park_card_lines $(( n_context < ${#context_lines} ? 2 : 0 )) "${(@)context_lines[-n_context,-1]}"
		fi
		if (( n_opening )); then
			pi_park_card_gap
			if [[ $opening_code == U ]]; then
				pi_park_card_band $pad_opening $(( n_opening < ${#opening_lines} )) "${(@)opening_lines[1,n_opening]}"
			else
				pi_park_card_lines 0 "${(@)opening_lines[1,n_opening]}"
			fi
		fi
		if (( n_steps )); then
			pi_park_card_gap
			if (( folded )); then
				(( folded == 1 )) && text="⋯ 1 more step" || text="⋯ $folded more steps"
				out+=$'\e['"$row"$';2H'"$muted$text$R"
				row+=1
			fi
			for item in "${(@)entries[${#entries} - shown + 1,-1]}"; do
				(( shown )) || break
				pi_park_card_lines 0 "${(@f)${item[3,-1]}}"
			done
		fi
		if (( n_latest )); then
			pi_park_card_gap
			pi_park_card_lines $(( n_latest < ${#latest_lines} ? 2 : 0 )) "${(@)latest_lines[-n_latest,-1]}"
		fi
		unfunction pi_park_card_fit pi_park_card_trim pi_park_card_gap pi_park_card_band pi_park_card_lines
	fi

	if (( box >= 1 && cols > 10 )); then
		# The model sits in the box's top border, as the session HUD shows it.
		label=" $pi_park_card[model] "
		(( ${#label} > 2 && ${#label} + 4 <= cols )) || label=""
		draft=$(pi_park_card_draft_tail "$draft" $(( cols - 5 )))
		out+=$'\e['"$box"$';1H'"$border╭${(pl:cols - 2 - ${#label}::─:)}$label╮"$'\r\n│'"${(l:cols - 2:: :)}"$'│\r\n╰'"${(pl:cols - 2::─:)}╯$R"
		if [[ $state == waiting ]]; then
			hint=" any key resumes · ctrl-c closes"
		else
			hint=" resuming…"
		fi
		out+=$'\e['"$rows"$';1H'"$muted$(pi_park_card_clip "$hint" $(( cols - 1 )))$R"
		# Like the placeholder: a reverse-video block stands in for the hidden cursor, and the
		# terminal echoes typing over it while Pi loads.
		local -i column=$(( 3 + ${(m)#draft} ))
		out+=$'\e['"$(( box + 1 ))"$';3H'"$draft"$'\e[7m \e[27m\e['"$(( box + 1 ))"';'"$column"'H'
	fi
	out+=$'\e[?7h\e[?2026l'
	if [[ -t 1 ]] && (( $+builtins[syswrite] )); then
		pi_park_card_write "$out"
	else
		print -rn -- "$out"
	fi
}
