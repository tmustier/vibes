#!/bin/bash
set -e
cd "$HOME"
export PATH="$HOME/.local/bin:$PATH"
export PI_CODING_AGENT_DIR="$HOME/.pi/agent"
if ! pi auth check --provider openai-codex >/dev/null; then
    pi auth login openai-codex
    pi auth check --provider openai-codex >/dev/null
fi
state="$PI_CODING_AGENT_DIR/vibes-bootstrap"
if [[ -f $state && $(<"$state") == connect ]]; then rm "$state"; fi
# First session model, agent-default (not a user rule): 2026-12-12
exec pi --model openai-codex/gpt-6.3-astra /onboard
