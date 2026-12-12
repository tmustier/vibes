// Use the installed version of Vibes, even if the app predates some features.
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
    if (choice === 'default') delete features[name];
    else features[name] = choice === 'on';
    const temp = `${path}.${process.pid}.tmp`;
    const settings = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
    writeFileSync(temp, JSON.stringify({ ...settings, features }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
  }
  console.log(JSON.stringify(Object.keys(featureDefaults).sort().map(id => ({
    id, enabled: isFeatureEnabled(id, features), personal: Object.hasOwn(features, id),
    bundleEnabled: isFeatureEnabled(id, {}),
    defaultEnabled: isFeatureEnabled(id, { ...features, [id]: undefined }),
    replaced: isReplacedByUiHarness(id, features),
  }))));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
