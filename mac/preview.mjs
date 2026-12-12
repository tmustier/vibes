// Render local startup metadata and a fictional conversation. No agent, session or provider.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters as plain } from 'node:util';
import { require, dist } from './pi.mjs';
import { inventory, library } from './library.mjs';

const root = process.argv[2];
const ui = join(dist, 'modes/interactive');
const theme = require(join(ui, 'theme/theme.js'));
theme.initTheme(process.argv.includes('--light') ? 'light' : 'dark');
const component = name => require(join(ui, `components/${name}.js`));
const width = 54;
const model = { provider: 'openai-codex', id: 'gpt-6.3-astra', reasoning: true, contextWindow: 272000 };
const session = {
  model, state: { model, thinkingLevel: 'medium' }, modelRuntime: { isUsingSubscription: () => true },
  getContextUsage: () => ({ tokens: 32640, contextWindow: 272000, percent: 12 }),
  sessionManager: {
    getEntryCount: () => 0, getSessionId: () => 'sample', getLeafId: () => null,
    getEntries: () => [], getCwd: () => join(process.env.HOME, 'projects'), getSessionName: () => '',
  },
};
const info = { getGitBranch: () => null, getExtensionStatuses: () => new Map(), getAvailableProviderCount: () => 1 };
const render = view => view.render(width).map(line => plain(line).trimEnd()).filter(Boolean).join('\n');
const output = {};
function sample(key, draw) {
  try { output[key] = draw(); }
  catch (error) { if (process.argv.includes('--test')) throw error; }
}
sample('prompt', () => render(new (component('user-message').UserMessageComponent)('Prepare me for my next meeting.')));
sample('reply', () => render(new (component('assistant-message').AssistantMessageComponent)({
  role: 'assistant', content: [{ type: 'text', text: 'Your design review starts at 14:30.\n\nBring the prototype and the notes from Friday.' }],
})));
sample('editor', () => {
  const editor = new (component('custom-editor').CustomEditor)({ terminal: { rows: 24 }, requestRender() {} }, theme.getEditorTheme(), {});
  editor.setText('▌');
  return render(editor).replace(/\x1b_pi:.*?\x07/g, '').trimEnd();
});
sample('footer', () => render(new (component('footer').FooterComponent)(session, info)));
const modules = join(root, 'node_modules');
const loader = require('jiti').createJiti(import.meta.url, { tryNative: true, alias: {
  '@earendil-works/pi-tui': require.resolve('@earendil-works/pi-tui'),
  '@earendil-works/pi-ai/compat': join(dist, '../node_modules/@earendil-works/pi-ai/dist/compat.js'),
  '@earendil-works/pi-ai': join(dist, '../node_modules/@earendil-works/pi-ai/dist/index.js'),
  '@earendil-works/pi-coding-agent': join(dist, 'index.js'),
} });
const glass = name => loader(join(modules, `pine-of-glass/extensions/pi-${name}/render.ts`));
// One frame per second of the eight-second sample turn shown in Finished.
// agent-default (not a user rule): 2026-12-12
const firstLine = output.reply?.split('\n')[0].trim().split(/\s+/) ?? [];
const timeline = Array.from({ length: 9 }, (_, second) => {
  const reading = second >= 2 && second < 6;
  const segment = second < 2 ? 'thinking' : 'writing';
  const frame = {
    reads: second < 2 ? [] : second < 4 ? ['notes.md'] : ['notes.md', 'team/calendar.md'],
    reading, steering: second >= 5, followUp: second >= 7, notice: second >= 6,
    reply: firstLine.slice(0, Math.max(0, second - 5) * 2).join(' '),
  };
  const now = second * 1000;
  const live = { firstTokenAt: 0, segment: { kind: segment, startedAt: second < 2 ? 0 : 6000 }, thinkMs: 0, writeMs: 0 };
  try {
    frame.pace = '◍ ' + glass('meantime').tempoWidget(reading
      ? { openTools: 1, toolElapsedMs: now - 2000 }
      : { now, live }).text;
  } catch (error) { if (process.argv.includes('--test')) throw error; }
  return frame;
});
sample('cachemire', () => glass('cachemire').renderRunSummary({
  input: 3000, cacheRead: 24000, cacheWrite: 0, output: 420, calls: 2, startedAt: 0,
}, 8400));
sample('hud', () => loader(join(modules, '@tmustier/pi-session-hud/pi-session-hud.ts'))
  .modelLabelSegments(model, 'medium', 'off').map(s => s.text).join(''));
// Preserve terminal colours, including the full-width background of a native read.
// Strip links and other terminal controls before sending text to SwiftUI.
function block(lines, logo = false) {
  const runs = [];
  let background;
  for (const line of lines) {
    const bg = line.match(/\x1b\[48;2;(\d+);(\d+);(\d+)m/);
    if (bg && !logo) background = bg.slice(1).map(Number);
    if (!plain(line).trim()) continue;
    if (runs.length) runs.push({ text: '\n' });
    let color, fill;
    for (const part of line.split(/(\x1b\[[\d;]*m)/)) {
      const fg = part.match(/^\x1b\[38;2;(\d+);(\d+);(\d+)m$/);
      if (fg) color = fg.slice(1).map(Number);
      else if (logo && part.startsWith('\x1b[48;2;')) fill = bg?.slice(1).map(Number);
      else if (/^\x1b\[(39|0)?m$/.test(part)) { color = undefined; fill = undefined; }
      else if (plain(part)) runs.push({ text: plain(part), color, fill });
    }
    while (runs.length && !runs.at(-1).text.trimEnd()) runs.pop();
  }
  return { runs, background };
}

const tui = { terminal: { rows: 24 }, requestRender() {} };
const { Container, setKeybindings } = require('@earendil-works/pi-tui');
const { KeybindingsManager } = require(join(dist, 'core/keybindings.js'));
const agent = process.env.PI_CODING_AGENT_DIR;
const keys = agent ? KeybindingsManager.create(agent) : new KeybindingsManager({});
setKeybindings(keys);
const blocks = {};
function rich(key, draw) {
  try { blocks[key] = block(draw(), key === 'logo'); }
  catch (error) { if (process.argv.includes('--test')) throw error; }
}

const resources = {};
function extensionNames(labels) {
  return [...new Set(labels)].sort((a, b) => a.localeCompare(b)).map(name => ({ name, description: '' }));
}
function localJSON(name) {
  try { return JSON.parse(readFileSync(join(agent, name), 'utf8')); }
  catch { return undefined; }
}
const settings = localJSON('settings.json') ?? {};
const { InteractiveMode } = require(join(ui, 'interactive-mode.js'));
const { keyText } = component('keybinding-hints');
rich('logo', () => component('pi-logo').piLogoLines());
sample('version', () => 'v' + require(join(dist, 'config.js')).VERSION);
sample('shortcuts', () => [
  keyText('app.interrupt') + ' interrupt', keyText('app.clear') + '/' + keyText('app.exit') + ' clear/exit',
  '/ commands', '! bash', keyText('app.tools.expand') + ' more',
].join(' · '));

const patterns = Array.isArray(settings.enabledModels) ? settings.enabledModels : [];
sample('scope', () => {
  const scopedModels = patterns.map(pattern => {
    const [id, thinkingLevel] = pattern.replace(/^[^/]+\//, '').split(':');
    return { model: { id }, thinkingLevel };
  });
  return plain(InteractiveMode.prototype.getModelScopeNotice.call({
    session: { scopedModels }, keybindings: keys, shouldShowStartupDetails: () => true,
  }) ?? '');
});
const current = settings.defaultProvider && settings.defaultModel
  ? settings.defaultProvider + '/' + settings.defaultModel : inventory?.model;
if (current) {
  sample('startupHUD', () => {
    const provider = current.split('/')[0];
    const id = current.slice(provider.length + 1);
    const level = patterns.find(item => item.startsWith(current + ':'))?.split(':')[1]
      ?? settings.modelThinkingLevels?.[current] ?? settings.defaultThinkingLevel ?? inventory?.thinking ?? 'medium';
    return loader(join(modules, '@tmustier/pi-session-hud/pi-session-hud.ts'))
      .modelLabelSegments({ provider, id, reasoning: true }, level, 'off').map(s => s.text).join('');
  });
}
if (inventory) {
  const { items, snapshot } = library();
  output.snapshot = snapshot;
  const loaded = items.filter(item => item.loaded).map(({ name, description }) => ({ name, description }));
  resources.Skills = loaded.filter(item => !item.name.startsWith('/'));
  resources.Prompts = loaded.filter(item => item.name.startsWith('/'));
  sample('Context', () => inventory.context.sections.filter(s => s.id.startsWith('context:'))
    .map(s => InteractiveMode.prototype.formatDisplayPath(s.id.slice('context:'.length))).join(', '));
  try {
    const roots = new Map(inventory.packages.map(pkg => [pkg.source, pkg.installedPath]));
    const extensions = inventory.extensions.filter(e => e.enabled).map(({ path, source }) => ({
      path, sourceInfo: { source, baseDir: roots.get(source) },
    }));
    const labels = InteractiveMode.prototype.getCompactExtensionLabels(extensions);
    resources.Extensions = extensionNames(labels);
  } catch (error) { if (process.argv.includes('--test')) throw error; }
} else {
  output.Context = '~/.pi/agent/AGENTS.md';
  resources.Skills = [
    { name: 'extending-pi', description: 'Choose how to extend Pi.' },
    { name: 'tmux', description: 'Control interactive terminal sessions.' },
  ];
  resources.Prompts = [{ name: '/onboard', description: 'Set up Pi with Vibes.' }];
  resources.Extensions = extensionNames(['contextimate.ts', 'session-hud.ts']);
}

sample('contextimate', () => {
  const [provider, id] = (inventory?.model ?? current ?? 'openai-codex/gpt-6.3-astra').split('/');
  const { resolveHeuristic } = loader(join(modules, 'pine-of-glass/extensions/pi-contextimate/heuristic-config.ts'));
  const heuristic = resolveHeuristic({ provider, id, api: '' }, {});
  // The summary renderer only needs content.length and the saved token estimate.
  const sections = inventory ? inventory.context.sections.map(({ title, chars, tokens }) => ({
    title, content: { length: chars }, effectiveTokens: tokens,
  })) : ['Runtime system prompt', 'Global AGENTS.md', 'Skill frontmatter', 'Tools'].map((title, i) => ({
    title, content: { length: [3200, 8000, 12800, 20000][i] }, denominator: 4,
  }));
  return glass('contextimate').renderSummary({ model: { provider, id }, heuristic, sections }, theme.theme, width)
    .map(plain).filter(line => line.trim()).join('\n');
});

// Feed only presentation data to Pi. Never invoke a tool or open the sample files.
for (const [path, text] of [['notes.md', 'Bring the prototype.\nReview Friday’s notes.'], ['team/calendar.md', '14:30 Design review']]) {
  let row;
  rich(path, () => {
    const { readRenderers } = require(join(dist, 'core/tools/renderers/read.js'));
    const args = { path, offset: 1, limit: text.split('\n').length };
    row = new (component('tool-execution').ToolExecutionComponent)('read', path, args, {}, readRenderers, tui, '/sample');
    row.setArgsComplete();
    row.markExecutionStarted();
    rich('running-' + path, () => row.render(width));
    rich('trace-running-' + path, () => traceRow(row));
    row.updateResult({ content: [{ type: 'text', text }], isError: false });
    return row.render(width);
  });
  rich('trace-' + path, () => traceRow(row));
}
function traceRow(row) {
  const trace = loader(join(modules, 'pine-of-glass/extensions/pi-traceline/index.ts')).internals;
  trace.setTracelineThemeGetter(() => theme.theme);
  return trace.renderTraceRow(row, width);
}

function pending(messages) {
  const list = new Container();
  InteractiveMode.prototype.updatePendingMessagesDisplay.call({
    pendingMessagesContainer: list, pendingBashComponents: [],
    getAllQueuedMessages: () => messages, getAppKeyDisplay: component('keybinding-hints').keyText,
  });
  return list.render(width);
}
function queues(messages) {
  const events = {};
  const queue = loader(join(modules, '@tmustier/pi-queue-steer/index.ts')).default;
  queue({ on(event, handler) { events[event] = handler; } });
  let widget;
  const ctx = { mode: 'tui', ui: { setWidget(id, factory) { widget = factory(tui, theme.theme); } } };
  for (const [key, [text]] of Object.entries(messages)) {
    if (!text) continue;
    const streamingBehavior = key === 'steering' ? 'steer' : 'followUp';
    events.input({ source: 'interactive', streamingBehavior, text, images: [] }, ctx);
  }
  // Both key hints fit at 68 columns. SwiftUI scales this widget to the pane.
  return widget.render(68);
}
for (const suffix of ['-steer', '']) {
  const messages = { steering: ['Focus on the prototype.'], followUp: suffix ? [] : ['Draft an agenda afterwards.'] };
  rich('pending' + suffix, () => pending(messages));
  rich('queue' + suffix, () => queues(messages));
}
let spinner;
for (const [key, message] of [['working', 'Working'], ['whimsical', 'Vibing...']]) {
  sample(key, () => {
    const indicator = new (component('status-indicator').WorkingStatusIndicator)(tui, message);
    try {
      spinner = { frames: indicator.frames, interval: indicator.intervalMs / 1000 };
      return plain(indicator.renderInBorder(width));
    }
    finally { indicator.dispose(); }
  });
}
console.log(JSON.stringify({ text: output, blocks, resources, timeline, spinner }));
