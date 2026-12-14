# Sourced by scripts/pi-park. Pi needs about half a second to load before it draws anything, so
# the launcher paints the bottom of Pi's screen straight away: the editor box with the cursor in
# it and the folder below. While Pi loads, the terminal echoes what the user types into that
# box; Pi already reads input typed before it was ready, so the same text appears in its real
# editor when it takes over the screen.
#
# The placeholder goes on the terminal's alternate screen, where fullscreen Pi draws, so the
# user's shell screen is untouched when Pi exits. It is painted only when the start is certain
# to open Pi's editor in fullscreen mode: regular mode draws in the shell screen, and other
# starts print and exit or open a picker. When in doubt it is not painted.
# PI_PARK_PLACEHOLDER=0 turns it off.

# Prints the top-level tuiMode of a settings file: nothing when the file or the key is missing,
# "invalid" when the file cannot be read as JSON.
pi_park_settings_tui_mode() {
	[[ -e $1 ]] || return 0
	plutil -convert json -o /dev/null -- "$1" 2>/dev/null || { print invalid; return 0; }
	plutil -extract tuiMode raw -o - -- "$1" 2>/dev/null
}

pi_park_wants_placeholder() {
	[[ ${PI_PARK_PLACEHOLDER:-1} != 0 && -t 0 && -t 1 ]] || return 1
	(( $+commands[plutil] )) || return 1
	local agent_dir=${PI_CODING_AGENT_DIR:-$HOME/.pi/agent} cli_mode="" first=1 arg
	local -a rest=("$@")
	while (( $#rest )); do
		arg=$rest[1]
		shift rest
		case $arg in
			# Everything after -- is a message.
			--) break ;;
			--agent-dir) agent_dir=$rest[1]; shift rest; continue ;;
			--tui-mode) cli_mode=$rest[1]; shift rest ;;
			# Options that take a value and still open the editor.
			--model|--models|--provider|--thinking|--name|-n|--session-dir|--extension|-e \
				|--skill|--prompt-template|--theme|--use-theme|--tools|-t|--exclude-tools|-xt \
				|--system-prompt|--append-system-prompt|--api-key|--park-after)
				(( $#rest )) || return 1
				shift rest ;;
			# Options without a value that still open the editor.
			--no-session|--continue|-c|--approve|-a|--no-approve|-na|--offline|--verbose \
				|--no-tools|-nt|--no-builtin-tools|-nbt|--no-extensions|-ne|--no-mcp|--no-skills|-ns \
				|--no-prompt-templates|-np|--no-themes|--no-context-files|-nc) ;;
			# A first word that names a subcommand prints and exits; other words are the first message.
			-*) return 1 ;;
			install|remove|uninstall|update|list|config|auth|mcp) (( first )) && return 1 ;;
		esac
		first=0
	done
	[[ -n $cli_mode ]] && { [[ $cli_mode == fullscreen ]]; return; }
	# Pi reads project settings only once the folder is trusted, so the placeholder needs the
	# agent settings and any project settings to agree on fullscreen (the default).
	local mode
	for mode in "$(pi_park_settings_tui_mode .pi/settings.json)" "$(pi_park_settings_tui_mode "$agent_dir/settings.json")"; do
		[[ -z $mode || $mode == fullscreen ]] || return 1
	done
}

pi_park_paint_placeholder() {
	local rows=${LINES:-0} cols=${COLUMNS:-0} bar folder
	(( rows > 4 && cols > 10 )) || return 1
	bar=${(pl:cols-2::─:)}
	folder=${PWD/#$HOME/~}
	(( ${#folder} > cols - 2 )) && folder="…${folder: -$(( cols - 3 ))}"
	# Switch to the alternate screen, draw the editor box on the bottom rows above a dim footer,
	# and leave the cursor inside the box, as Pi's own editor does.
	printf '\e[?1049h\e[H\e[2J\e[%d;1H╭%s╮\r\n│%*s│\r\n╰%s╯\r\n\e[2m %s\e[0m\e[%d;3H' \
		$(( rows - 3 )) "$bar" $(( cols - 2 )) '' "$bar" "$folder" $(( rows - 2 ))
}

# Returns to the shell screen when the first Pi stopped before its first session started (the
# park extension creates the file named by $2 then). Once started, Pi owns the alternate screen
# and leaves it itself; leaving it again would also move the cursor back to where it was before
# the placeholder, over the transcript Pi printed. A Pi that failed early, such as on a broken
# extension, printed its error over the placeholder, so that screen stays up until a key is
# pressed; Ctrl-C and other signals need no pause.
pi_park_leave_placeholder() {
	local code=$1 started=$2
	[[ -e $started ]] && return
	if (( code != 0 && code < 128 )) && [[ -t 0 ]]; then
		printf '\r\n\e[2mPi exited (status %d). Press any key.\e[0m' "$code"
		read -s -k 1
	fi
	printf '\e[?1049l'
}
