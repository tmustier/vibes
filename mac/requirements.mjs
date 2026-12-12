// Ask the installed Vibes package whether its pinned helpers are current. No installs or permission probes.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const library = name => import(pathToFileURL(join(process.argv[2], 'lib', `${name}.ts`)));
const apps = {};
// An empty path means not built. Omit an unavailable check rather than
// recommending a reinstall, and still report the other helper.
for (const [name, check] of [['ui-harness', 'uiHarnessBuilt'], ['pi-computer-use', 'helperBuilt']]) {
  try {
    const helper = await library(name);
    apps[name] = await helper[check]() ? await helper.helperAppPath() : '';
  } catch {
    // The installed version may not include this helper or its dependencies.
  }
}
console.log(JSON.stringify(apps));
