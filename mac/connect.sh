# Appended to the Terminal preamble by mac/build. Only start onboarding after sign-in.
if ! pi auth check --provider openai-codex >/dev/null; then
    pi auth login openai-codex
    pi auth check --provider openai-codex >/dev/null
fi
state="$PI_CODING_AGENT_DIR/vibes-home-bootstrap"
if [[ -f $state && $(<"$state") == connect ]]; then rm "$state"; fi
exec pi --model openai-codex/gpt-6.3-astra /onboard
