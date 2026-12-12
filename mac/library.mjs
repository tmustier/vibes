// Both Startup and the library use Pi's recorded global command list. Never run
// the resources. Only metadata goes to Swift, not the Markdown body.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { stripVTControlCharacters as plain } from 'node:util';
import { dist, require } from './pi.mjs';

const { parseFrontmatter } = require(join(dist, 'utils/frontmatter.js'));
const agent = process.env.PI_CODING_AGENT_DIR;
const root = process.argv[2];
const bundled = {
  'extending-pi': 'pi-extensions/extending-pi/SKILL.md',
  'radius-api': '@earendil-works/pi-radius/skills/radius-api/SKILL.md',
  tmux: 'mitsupi/skills/tmux/SKILL.md',
};

function real(path) {
  try { return realpathSync(path); } catch { return path; }
}
const vibes = real(root);
const github = real(join(agent, 'git/github.com')) + '/';
const harness = real(join(agent, 'vibes-ui-harness/skill/SKILL.md'));
const clean = value => typeof value === 'string' ? plain(value.trim()) : '';

function readInventory() {
  try {
    const data = JSON.parse(readFileSync(join(agent, 'vibes-inventory.json'), 'utf8'));
    if (data.schema === 1 && Array.isArray(data.context?.sections)) return data;
  } catch { /* The home updater does not require a startup inventory. */ }
}
export const inventory = readInventory();

function origin(path, source) {
  if (path.startsWith(vibes + '/') || path === harness || source === 'git:github.com/tmustier/vibes') return 'Vibes';
  if (path.startsWith(github)) return path.slice(github.length).split('/').slice(0, 2).join('/');
  if (source?.startsWith('git:')) return source.replace(/^git:(github.com\/)?/, '');
  if (source?.startsWith('npm:')) return source;
  if (path.includes('/node_modules/')) {
    const parts = path.split('/node_modules/').at(-1).split('/');
    return 'Package · ' + parts.slice(0, parts[0].startsWith('@') ? 2 : 1).join('/');
  }
  if (source?.startsWith('extension:')) return 'Extension · ' + source.slice(10);
  return 'Personal';
}

function describe(item, loaded, feature) {
  const prompt = item.kind === 'prompt';
  const name = (prompt ? '/' : '') + item.name;
  const path = typeof item.path === 'string' && isAbsolute(item.path) ? real(item.path) : '';
  const entry = { name, loaded, feature, source: origin(path, item.source), description: '', inContext: item.inContext };
  if (!path.endsWith('.md')) return entry;
  try {
    if (!statSync(path).isFile()) return entry;
    const raw = readFileSync(path, 'utf8');
    entry.path = path;
    const { frontmatter, body } = parseFrontmatter(raw);
    entry.description = clean(frontmatter.description);
    entry.hint = clean(frontmatter['argument-hint']);
    entry.example = clean(frontmatter.example);
    if (!entry.description && prompt) {
      const line = body.split('\n').find(line => line.trim()) ?? '';
      entry.description = plain(line.slice(0, 60) + (line.length > 60 ? '...' : ''));
    }
  } catch { /* Keep the startup entry even if its file moved or the header changed. */ }
  return entry;
}

export function library() {
  const items = new Map();
  const add = item => {
    if (typeof item.name !== 'string' || !item.name) return;
    const key = item.kind === 'prompt' ? '/' + item.name : item.name;
    if (!items.has(key)) items.set(key, describe(item, true));
  };
  for (const skill of inventory?.skills ?? []) if (skill.loaded) add(skill);
  for (const command of inventory?.commands ?? []) if (command.kind === 'prompt') add(command);

  // A personal skill can shadow a bundle. Only the actual bundled file gets
  // its switch. Keep the switch reachable when that file wasn't loaded.
  const extras = [];
  for (const [name, file] of Object.entries(bundled)) {
    const path = real(join(root, 'node_modules', file));
    const active = items.get(name);
    if (active?.path === path) active.feature = name;
    else extras.push(describe({ name, path }, inventory ? false : undefined, name));
  }
  if (!inventory && existsSync(join(root, 'skills'))) {
    for (const name of readdirSync(join(root, 'skills'))) {
      const entry = describe({ name, path: join(root, 'skills', name, 'SKILL.md') });
      if (entry.path) extras.push(entry);
    }
  }
  if (!inventory && existsSync(join(root, 'prompts'))) {
    for (const file of readdirSync(join(root, 'prompts')).filter(file => file.endsWith('.md'))) {
      const entry = describe({ name: basename(file, '.md'), kind: 'prompt', path: join(root, 'prompts', file) });
      if (entry.path) extras.push(entry);
    }
  }
  const group = item => Number(item.name.startsWith('/'));
  return {
    snapshot: inventory && new Date(inventory.generatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
    items: [...items.values(), ...extras].sort((a, b) => group(a) - group(b) || a.name.localeCompare(b.name)),
  };
}

if (import.meta.main) console.log(JSON.stringify(library()));
