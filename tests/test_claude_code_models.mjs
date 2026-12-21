// Template Claude models follow the claude-code feature: its provider when on, Pi's Anthropic sign-in when off.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const template = JSON.parse(readFileSync("settings.template.json", "utf8"));
// Current Claude versions come from the template, so a model bump needs no test edits.
const current = (family) => template.enabledModels.map((ref) => ref.replace(/^[^/]*\/|:.*$/g, "")).find((id) => id.startsWith(`claude-${family}-`));
const opus = current("opus"), fable = current("fable");
// Moves model references (values), not keys: compaction and oracle routing keep entries for both providers.
const onRoute = (value, provider) => {
 if (typeof value === "string") return value.replace(/^(?:anthropic|claude-code)\/claude-/, `${provider}/claude-`);
 if (Array.isArray(value)) return value.map((item) => onRoute(item, provider));
 if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, onRoute(item, provider)]));
 return value;
};
// The template before this change: Claude models only on anthropic, with no claude-code entries.
const anthropicOnly = structuredClone(template);
anthropicOnly.enabledModels = onRoute(template.enabledModels, "anthropic");
anthropicOnly.subagents = onRoute(template.subagents, "anthropic");
delete anthropicOnly.subagents.agentOverridesByProvider["claude-code"];
for (const key of Object.keys(anthropicOnly.compaction.modelOverrides)) {
 if (key.startsWith("claude-code/")) delete anthropicOnly.compaction.modelOverrides[key];
}
const synced = ["enabledModels", "subagents", "compaction"];

const root = mkdtempSync(join(tmpdir(), "vibes-claude-code-sync-"));
try {
 const previous = join(root, "previous"), agent = join(root, "agent");
 mkdirSync(previous); mkdirSync(agent);
 const run = (prev, current, features) => {
  writeFileSync(join(previous, "settings.template.json"), JSON.stringify(prev));
  writeFileSync(join(agent, "settings.json"), JSON.stringify(current));
  if (features) writeFileSync(join(agent, "vibes.json"), JSON.stringify({ features }));
  else rmSync(join(agent, "vibes.json"), { force: true });
  execFileSync(process.execPath, ["scripts/sync-settings.mjs", previous, process.cwd(), agent]);
  return JSON.parse(readFileSync(join(agent, "settings.json"), "utf8"));
 };
 const pick = (settings) => Object.fromEntries(synced.map((key) => [key, settings[key]]));

 // Default on: a setup still on the old Anthropic defaults moves its model list and oracle to Claude Code.
 const migrated = run(anthropicOnly, anthropicOnly);
 assert.deepEqual(pick(migrated), pick(template));
 assert.deepEqual(migrated.enabledModels.filter((m) => m.includes("claude")), [`claude-code/${opus}:medium`, `claude-code/${fable}:high`]);
 assert.equal(migrated.subagents.agentOverridesByProvider["openai-codex"].oracle.model, `claude-code/${fable}`);
 // Both routes keep compaction room and a cross-lab oracle, whichever provider a session uses.
 for (const claude of ["anthropic", "claude-code"]) {
  assert.deepEqual(migrated.compaction.modelOverrides[`${claude}/${opus}`], { reserveTokens: 600000 });
  assert.equal(migrated.subagents.agentOverridesByProvider[claude].oracle.model, "openai-codex/gpt-6.1-sol");
 }
 assert.deepEqual(run(template, migrated), migrated, "repeat sync is idempotent");
 // A personal extra compaction override does not hold back the template's new claude-code keys.
 const extra = structuredClone(anthropicOnly);
 extra.compaction.modelOverrides["anthropic/claude-opus-5"] = { reserveTokens: 750000 };
 assert.deepEqual(run(anthropicOnly, extra).compaction.modelOverrides, {
  ...template.compaction.modelOverrides,
  "anthropic/claude-opus-5": { reserveTokens: 750000 },
 });
 // A model override the user changed stays theirs.
 const ownReserve = structuredClone(anthropicOnly);
 ownReserve.compaction.modelOverrides[`anthropic/${opus}`] = { reserveTokens: 100000 };
 assert.deepEqual(run(anthropicOnly, ownReserve).compaction.modelOverrides[`anthropic/${opus}`], { reserveTokens: 100000 });

 // Feature off: Claude models stay on, or return to, Pi's Anthropic sign-in.
 const anthropicRoute = onRoute(pick(template), "anthropic");
 assert.deepEqual(pick(run(anthropicOnly, anthropicOnly, { "claude-code": false })), anthropicRoute);
 assert.deepEqual(pick(run(template, migrated, { "claude-code": false })), anthropicRoute, "turning the feature off moves back");
 assert.deepEqual(pick(run(template, migrated, { "claude-code": true })), pick(template));
 // A native wrapper exclusion counts as off.
 const excluded = { ...migrated, packages: [{ source: "git:github.com/tmustier/vibes", extensions: ["!extensions/claude-code.ts"] }] };
 assert.deepEqual(pick(run(template, excluded)), anthropicRoute);

 // A personal Claude choice stays the user's on either route.
 const personal = { ...anthropicOnly, enabledModels: ["openai-codex/gpt-6.1-sol", `anthropic/${opus}`] };
 assert.deepEqual(run(anthropicOnly, personal).enabledModels, personal.enabledModels);
 const ownOracle = structuredClone(template);
 ownOracle.subagents.agentOverridesByProvider["openai-codex"].oracle.model = `anthropic/${opus}`;
 assert.deepEqual(run(template, ownOracle, { "claude-code": true }).subagents, ownOracle.subagents);

 // Later model upgrades still reach users who took the migration.
 const nextFable = JSON.parse(JSON.stringify(template).replaceAll(fable, "claude-fable-5-1"));
 const upgraded = run(nextFable, onRoute(nextFable, "claude-code"));
 assert.deepEqual(pick(upgraded), pick(template));

 // 2026-12-01: the default moved from Sol to Opus. Provider and model move together, on the Claude route the feature picks.
 const solDefault = { ...template, defaultProvider: "openai-codex", defaultModel: "gpt-6.1-sol" };
 const chosen = (settings) => [settings.defaultProvider, settings.defaultModel];
 assert.deepEqual(chosen(run(solDefault, solDefault)), ["claude-code", opus]);
 assert.deepEqual(chosen(run(solDefault, solDefault, { "claude-code": false })), ["anthropic", opus]);
 assert.deepEqual(chosen(run(template, run(solDefault, solDefault), { "claude-code": false })), ["anthropic", opus], "turning the feature off moves the default back");
 // A model the user picked keeps its own provider, even when only the model differs from the old template.
 assert.deepEqual(chosen(run(solDefault, { ...solDefault, defaultModel: "gpt-6.2-sol" })), ["openai-codex", "gpt-6.2-sol"]);
 console.log("Claude Code model defaults follow the claude-code feature: ok");
} finally {
 rmSync(root, { recursive: true, force: true });
}
