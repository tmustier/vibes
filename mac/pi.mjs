import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';

// The first pi on PATH, skipping the parking launcher (scripts/pi-park, reached through
// scripts/park-bin/pi), which shell/zshrc.vibes puts first on PATH and which is a zsh script,
// not Pi. The launcher finds the real pi the same way.
export const pi = process.env.PATH.split(':').map(p => join(p, 'pi'))
  .find(p => existsSync(p) && basename(realpathSync(p)) !== 'pi-park');
if (!pi) throw new Error('Pi is not installed.');
export const dist = dirname(dirname(realpathSync(pi)));
export const require = createRequire(join(dist, 'index.js'));
