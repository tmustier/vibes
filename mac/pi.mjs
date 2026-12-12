// Resolve the same global Pi that the app launches, including Vibes' versioned install.
import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const pi = process.env.PATH.split(':').map(p => join(p, 'pi')).find(p => existsSync(p));
if (!pi) throw new Error('Pi is not installed.');
export const dist = dirname(dirname(realpathSync(pi)));
export const require = createRequire(join(dist, 'index.js'));
