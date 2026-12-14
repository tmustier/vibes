import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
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

export function readOptionalAgentJSON(file) {
  try { return JSON.parse(readFileSync(join(agent, file), 'utf8')); }
  catch { return undefined; }
}

const data = readOptionalAgentJSON('vibes-inventory.json');
export const inventory = data?.schema === 1 && Array.isArray(data.context?.sections) ? data : undefined;

function origin(path, source) {
  if (path.startsWith(vibes + '/') || path.startsWith(root + '/') || path === harness || source === 'git:github.com/tmustier/vibes') return 'Vibes';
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

function describe(item, name, loaded, feature) {
  const path = typeof item.path === 'string' && isAbsolute(item.path) ? real(item.path) : '';
  const entry = { name, loaded, feature, source: origin(path, item.source), description: '', inContext: item.inContext };
  if (!path.endsWith('.md')) return entry;
  let metadata;
  try {
    if (!statSync(path).isFile()) return entry;
    const raw = readFileSync(path, 'utf8');
    entry.path = path;
    metadata = parseFrontmatter(raw);
  } catch { return entry; }
  const { frontmatter, body } = metadata;
  entry.description = clean(frontmatter.description);
  entry.hint = clean(frontmatter['argument-hint']) || undefined;
  entry.example = clean(frontmatter.example) || undefined;
  if (!entry.description && name.startsWith('/')) {
    const line = body.split('\n').find(line => line.trim()) ?? '';
    entry.description = plain(line.slice(0, 60) + (line.length > 60 ? '...' : ''));
  }
  return entry;
}

export function library() {
  const { packages = [], extensions = [], commands = [], tools = [], skills = [] } = inventory ?? {};
  const items = new Map();
  function add(item) {
    if (typeof item.name !== 'string' || !item.name) return;
    const name = item.kind === 'prompt' ? '/' + item.name : item.name;
    if (!items.has(name)) items.set(name, describe(item, name, true));
  }
  for (const skill of skills) if (skill.loaded) add(skill);

  const byEntryPoint = new Map();
  const bySource = new Map(packages.map(pkg => [pkg.source, pkg]));
  for (const item of extensions) {
    if (!item.path || item.scope === 'project') continue;
    const path = real(item.path);
    const source = origin(path, item.source);
    const pkg = bySource.get(item.source);
    const stem = basename(path, extname(path));
    let name = stem === 'index' ? basename(dirname(path)) : stem;
    if (stem === 'index' && ['src', 'dist', 'extensions'].includes(name)) {
      name = basename(pkg?.installedPath || dirname(dirname(path)));
    }
    byEntryPoint.set(path, {
      path, name, source, enabled: item.enabled, replaced: !!item.bundles?.steppedAside,
      packageName: item.bundles?.package, version: item.bundles?.version ?? pkg?.version,
      feature: source === 'Vibes' && path.startsWith(join(vibes, 'extensions') + '/') ? name : undefined,
      commands: [], tools: [],
    });
  }
  for (const command of commands) {
    if (command.kind === 'prompt') add(command);
    else if (command.kind === 'extension' && command.path && command.name && command.name !== 'vibes-inventory') {
      byEntryPoint.get(real(command.path))?.commands.push('/' + command.name);
    }
  }
  for (const tool of tools) {
    if (tool.path && tool.name && isAbsolute(tool.path)) byEntryPoint.get(real(tool.path))?.tools.push(tool.name);
  }

  const resources = [...items.values()];
  for (const [name, file] of Object.entries(bundled)) {
    const path = real(join(root, 'node_modules', file));
    const active = items.get(name);
    if (active?.path === path) active.feature = name;
    else resources.push(describe({ path }, name, inventory ? false : undefined, name));
  }
  const skillDir = join(root, 'skills');
  if (!inventory && existsSync(skillDir)) {
    for (const name of readdirSync(skillDir)) {
      const entry = describe({ path: join(skillDir, name, 'SKILL.md') }, name);
      if (entry.path) resources.push(entry);
    }
  }
  const prompts = join(root, 'prompts');
  if (!inventory && existsSync(prompts)) {
    for (const file of readdirSync(prompts)) {
      if (!file.endsWith('.md')) continue;
      const entry = describe({ path: join(prompts, file) }, '/' + basename(file, '.md'));
      if (entry.path) resources.push(entry);
    }
  }
  const group = item => Number(item.name.startsWith('/'));
  return {
    context: inventory?.context.sections
      .filter(row => typeof row?.title === 'string' && Number.isSafeInteger(row.tokens) && row.tokens >= 0)
      .map(({ id, title, tokens }) => ({ id: clean(id), title: clean(title), tokens })),
    extensions: [...byEntryPoint.values()].sort((a, b) => a.name.localeCompare(b.name)),
    snapshot: inventory && new Date(inventory.generatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
    items: resources.sort((a, b) => group(a) - group(b) || a.name.localeCompare(b.name)),
  };
}

if (import.meta.main) console.log(JSON.stringify(library()));
