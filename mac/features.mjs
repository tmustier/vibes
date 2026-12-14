import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

try {
  const [root, dir, name, choice] = process.argv.slice(2);
  const library = join(root, 'lib/features.ts');
  const { featureDefaults, isFeature, isFeatureEnabled, isReplacedByUiHarness, readFeatureConfig } =
    await import(pathToFileURL(library));
  const config = join(dir, 'vibes.json');
  const path = existsSync(config) ? realpathSync(config) : config;
  const features = readFeatureConfig(path);
  if (name !== undefined) {
    assert(isFeature(name), 'Unknown feature');
    assert(['on', 'off', 'default'].includes(choice), 'Unknown choice');
    const temp = `${path}.${process.pid}.tmp`;
    const settings = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
    settings.features ??= {};
    if (choice === 'default') {
      delete features[name];
      delete settings.features[name];
    } else settings.features[name] = features[name] = choice === 'on';
    writeFileSync(temp, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
  }
  const rows = Object.keys(featureDefaults).sort().map(id => {
    const { [id]: override, ...defaults } = features;
    return {
      id, choice: override === undefined ? 'default' : override ? 'on' : 'off',
      bundleEnabled: isFeatureEnabled(id, {}),
      defaultEnabled: isFeatureEnabled(id, defaults),
      replacedByHarness: isReplacedByUiHarness(id, defaults),
    };
  });
  console.log(JSON.stringify(rows));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
