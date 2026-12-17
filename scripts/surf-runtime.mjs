// Surf was removed from Vibes on 17 December 2026; UI Harness replaces it. The previous
// `scripts/home-update`, which bash has already read when it promotes this checkout, still runs
// `surf-runtime.mjs update` against it: succeed so that update completes.
// agent-default (not a user rule): 2026-12-17. Remove once every Mac has updated.
console.log("Surf is no longer part of Vibes; runtime left alone.");
