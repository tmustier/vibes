// pi-computer-use was removed from Vibes on 17 December 2026; UI Harness replaces it. The previous
// `scripts/home-update`, which bash has already read when it promotes this checkout, still runs
// `pi-computer-use-helper.mjs install` against it: succeed so that update completes.
// scripts/retired-tools.mjs removes the helper Vibes built.
// agent-default (not a user rule): 2026-12-17. Remove once every Mac has updated.
console.error("pi-computer-use is no longer part of Vibes; nothing to build.");
