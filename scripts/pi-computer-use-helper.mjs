// pi-computer-use was removed from Vibes on 17 December 2026; UI Harness replaces it. The previous
// night's `vibes hotfix-check` script, which does not hand over to the new one, still runs
// `pi-computer-use-helper.mjs install` against this checkout: succeed so its hotfix completes.
// scripts/retired-tools.mjs removes the helper Vibes built.
// agent-default (not a user rule): 2026-12-17. Remove after every Mac has updated.
console.error("pi-computer-use is no longer part of Vibes; nothing to build.");
