// Use Pi's own global settings lock and field-level merge. Never load providers or a project.
import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { require, dist } from './pi.mjs';

const { SettingsManager } = require(join(dist, 'core/settings-manager.js'));
const { DEFAULT_THINKING_LEVEL, THINKING_LEVEL_OPTIONS: levels } = require(join(dist, 'core/defaults.js'));
const [dir, field, value, target] = process.argv.slice(2);

try {
  const file = join(dir, 'settings.json');
  if (existsSync(file)) {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error();
  }
  const settings = SettingsManager.create(dir, dir, { projectTrusted: false });
  if (settings.drainErrors().length) throw Error();
  const choices = new Map();
  const patterns = settings.getEnabledModels() ?? [];
  for (const pattern of patterns) {
    // Wildcards and unqualified names need a live provider registry. Leave them to /model.
    const match = /^([\w.-]+\/[\w./-]+)(?::(\w+))?$/.exec(pattern);
    if (!match || (match[2] && !levels.includes(match[2]))) continue;
    const [, name, level] = match;
    if (!choices.has(name)) choices.set(name, level ?? settings.getAllModelThinkingLevels()?.[name]);
  }
  if (field === 'model' && choices.has(value)) {
    const slash = value.indexOf('/');
    settings.setDefaultModelAndProvider(value.slice(0, slash), value.slice(slash + 1));
  } else if (field === 'thinking' && levels.includes(value)) {
    settings.setDefaultThinkingLevel(value);
  } else if (field === 'modelThinking' && choices.has(target) && (value === '' || levels.includes(value))) {
    // A level in the cycle list takes precedence over Pi's per-model settings.
    const pinned = patterns.findIndex(pattern => pattern.startsWith(target + ':'));
    const slash = target.indexOf('/');
    const provider = target.slice(0, slash);
    const id = target.slice(slash + 1);
    if (pinned >= 0) {
      const updated = [...patterns];
      updated[pinned] = value ? target + ':' + value : target;
      settings.setEnabledModels(updated);
    } else if (value) {
      settings.setModelThinkingLevel(provider, id, value);
    }
    if (!value) settings.removeModelThinkingLevel(provider, id);
    choices.set(target, value || undefined);
  } else if (field !== undefined) throw Error();
  await settings.flush();
  if (settings.drainErrors().length) throw Error();
  const current = settings.getDefaultProvider() && settings.getDefaultModel()
    ? settings.getDefaultProvider() + '/' + settings.getDefaultModel() : '';
  console.log(JSON.stringify({
    current, choices: [...choices.keys()], override: choices.get(current),
    thinking: settings.getDefaultThinkingLevel() ?? DEFAULT_THINKING_LEVEL, levels,
  }));
} catch {
  console.error('Could not read or save Pi model preferences. Check settings.json and refresh.');
  process.exitCode = 1;
}
