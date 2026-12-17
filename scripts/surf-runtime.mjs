// Surf was removed from Vibes on 17 December 2026; UI Harness replaces it. The previous night's
// `vibes hotfix-check` script, which does not hand over to the new one, still runs
// `surf-runtime.mjs update` and `check` against this checkout: succeed so its hotfix completes.
// agent-default (not a user rule): 2026-12-17. Remove after every Mac has updated.
console.log("Surf is no longer part of Vibes; runtime left alone.");
