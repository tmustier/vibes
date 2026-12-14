import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

async function checkHelper(name, check) {
  try {
    const helper = await import(pathToFileURL(join(process.argv[2], 'lib', name + '.ts')));
    if (!await helper[check]()) return { notBuilt: {} };
    return { installed: { path: await helper.helperAppPath() } };
  } catch {
    return { unavailable: {} };
  }
}

console.log(JSON.stringify({
  uiHarness: await checkHelper('ui-harness', 'uiHarnessBuilt'),
  piComputerUse: await checkHelper('pi-computer-use', 'helperBuilt'),
}));
