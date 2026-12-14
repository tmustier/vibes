import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { require, dist } from './pi.mjs';

const { FileSettingsStorage } = require(join(dist, 'core/settings-manager.js'));
const { DEFAULT_THINKING_LEVEL, THINKING_LEVEL_OPTIONS: levels } = require(join(dist, 'core/defaults.js'));
const [root, dir, field, value, target] = process.argv.slice(2);

function parseExplicitModel(pattern, overrides) {
  const match = /^(([\w.-]+)\/([\w./-]+))(?::(\w+))?$/.exec(pattern);
  if (!match) return;
  const [, name, provider, id, pinned] = match;
  if (pinned && !levels.includes(pinned)) return;
  return { name, provider, id, level: pinned ?? overrides?.[name] };
}

function view(settings, routes, bundleModels) {
  const { defaultProvider, defaultModel, enabledModels = [], modelThinkingLevels } = settings;
  const rows = enabledModels.map(pattern => ({ pattern, model: parseExplicitModel(pattern, modelThinkingLevels) }));
  const scoped = new Set(rows.map(row => row.model?.name));
  for (const { model } of rows) {
    if (!model) continue;
    const alternatives = (routes.get(model.id) ?? []).filter(name => !scoped.has(name));
    model.providers = [model.provider, ...alternatives.map(name => name.split('/')[0])];
    if (bundleModels) model.personal = !bundleModels.has(model.name);
  }
  return {
    current: defaultProvider && defaultModel ? defaultProvider + '/' + defaultModel : '',
    thinking: settings.defaultThinkingLevel ?? DEFAULT_THINKING_LEVEL, levels, rows,
  };
}

class ModelError extends Error {}
try {
  const template = join(root, 'settings.template.json');
  const defaults = existsSync(template) ? JSON.parse(readFileSync(template, 'utf8')).enabledModels : undefined;
  const file = join(dist, '../node_modules/@earendil-works/pi-ai/dist/models.generated.js');
  const models = existsSync(file) ? require(file).MODELS : {};
  const providers = new Set(defaults?.map(pattern => pattern.split('/')[0]));
  const ordered = Object.entries(models).sort(([a], [b]) => Number(providers.has(b)) - Number(providers.has(a)));
  const ids = ordered.flatMap(([provider, entries]) => Object.keys(entries).map(id => provider + '/' + id));
  const bundleModels = defaults && new Set(defaults.map(p => parseExplicitModel(p)?.name).filter(Boolean));
  const catalog = [...new Set([...(bundleModels ?? []), ...ids])];

  let result = catalog;
  if (field !== 'catalog') {
    const routes = Map.groupBy(catalog, name => name.slice(name.indexOf('/') + 1));
    new FileSettingsStorage(dir, dir).withLock('global', raw => {
      const settings = JSON.parse(raw ?? '{}');
      const record = x => x && typeof x === 'object' && !Array.isArray(x);
      assert(record(settings));
      const { enabledModels = [], modelThinkingLevels } = settings;
      assert(Array.isArray(enabledModels) && enabledModels.every(p => typeof p === 'string'));
      assert(modelThinkingLevels === undefined || record(modelThinkingLevels));
      result = view(settings, routes, bundleModels);
      if (field === undefined) return;

      const name = field === 'model' ? value : target;
      const index = result.rows.findIndex(row => row.model?.name === name);
      const selected = result.rows[index]?.model;
      if (field === 'model' && selected) {
        settings.defaultProvider = selected.provider;
        settings.defaultModel = selected.id;
        const previousDefault = result.rows.findIndex(row => row.model?.name === result.current);
        const previousCycle = previousDefault > 0
          ? result.rows.slice(previousDefault).concat(result.rows.slice(0, previousDefault))
          : result.rows;
        const chosen = result.rows[index];
        settings.enabledModels = [chosen.pattern, ...previousCycle.filter(row => row !== chosen).map(row => row.pattern)];
      } else if (field === 'provider' && selected) {
        if (!selected.providers.includes(value)) {
          throw new ModelError('This provider is unavailable or already in the list for that model. Refresh and try again.');
        }
        const next = value + '/' + selected.id;
        enabledModels[index] = selected.level ? next + ':' + selected.level : next;
        if (target === result.current) settings.defaultProvider = value;
      } else if (field === 'thinking' && levels.includes(value)) {
        settings.defaultThinkingLevel = value;
      } else if (field === 'modelThinking' && selected && (value === '' || levels.includes(value))) {
        if (enabledModels[index] !== target) {
          enabledModels[index] = value ? target + ':' + value : target;
        } else if (value) {
          settings.modelThinkingLevels ??= {};
          settings.modelThinkingLevels[target] = value;
        }
        if (!value && modelThinkingLevels) {
          delete modelThinkingLevels[target];
          if (!Object.keys(modelThinkingLevels).length) delete settings.modelThinkingLevels;
        }
      } else if (field === 'scope') {
        const next = JSON.parse(value);
        assert(Array.isArray(next) && next.every(p => typeof p === 'string' && p && p === p.trim()));
        if (!isDeepStrictEqual(enabledModels, JSON.parse(target))) {
          throw new ModelError('The model list changed in Pi. Refresh and try again.');
        }
        if (next.length) settings.enabledModels = next;
        else delete settings.enabledModels;
      } else throw Error();
      result = view(settings, routes, bundleModels);
      return JSON.stringify(settings, null, 2) + '\n';
    });
  }
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(error instanceof ModelError ? error.message :
    'Could not read or save Pi model preferences. Check settings.json and refresh.');
  process.exitCode = 1;
}
