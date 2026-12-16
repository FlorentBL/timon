/**
 * The computer-use method reaches only an agent the `timon-computer` server is handed to, and every
 * tool it names is one that server really exposes: a method citing a missing tool would send the
 * agent after it.
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { buildPromptSegments, upsertAgent, loadConfig } = await import('./agent.js');
await import('../tests/helpers/claude-provider.js');
const { getBackend } = await import('./backends/index.js');
const { registerDialect, registerProfile } = await import('./backends/registry.js');
const { COMPUTER_METHOD_TOOLS, computerUseSection } = await import('./computer-use-method.js');
type Dialect = import('./backends/types.js').Dialect;

const OWNER = 'preamble-computer-use-test';
const noTools: Dialect = {
  defaultCmd: 'echo',
  persistentProcess: false,
  finishMissionOnExit: false,
  sessionResumable: true,
  sessionStore: 'global',
  permissionModel: 'none',
  rateLimitReporting: 'none',
  hostedConnectors: false,
  capabilities: { worktree: false, timonMcp: false, attachments: false },
  async buildSpawn(_opts, profile) { return { cmd: profile.cmd, args: [], initialStdin: null }; },
  writeUserInput() { /* one-shot */ },
  parseLine() { return []; },
  extractSessionId() { return null; },
};
registerDialect(OWNER, 'computer-no-tools', noTools);
registerProfile(OWNER, { id: 'computer-no-tools', dialect: 'computer-no-tools', label: 'No tools', custom: true, defaultModel: null, models: [] });

function preambleFor(backend: string, computerUse: boolean): string {
  const name = `computer-preamble-${backend}-${computerUse ? 'on' : 'off'}`;
  upsertAgent({ name, system_prompt: 'Witness.', config: { backend, skills: [], mcp_servers: [], memory_scope: 'NONE' } });
  const segments = buildPromptSegments(name, { ...loadConfig(name), computer_use: computerUse }, getBackend(backend));
  const segment = segments.find((s) => s.id === 'preamble');
  assert.ok(segment, 'the preamble segment exists');
  return segment.body;
}

test('an agent with computer use gets the method in its preamble', () => {
  const text = preambleFor('claude', true);
  assert.ok(text.includes(computerUseSection()), 'the whole method, from its single source');
  assert.match(text, /## Computer use/);
  assert.match(text, /computer_open_app/);
  assert.match(text, /Never `open` in the shell/);
});

test('an agent without computer use never reads the method', () => {
  const text = preambleFor('claude', false);
  assert.doesNotMatch(text, /## Computer use/);
  assert.doesNotMatch(text, /computer_open_app/);
});

test('a backend without Timon\'s servers gets no method: it has no computer tools', () => {
  assert.doesNotMatch(preambleFor('computer-no-tools', true), /computer_/);
});

test('every computer tool the method names is one the computer MCP server exposes', () => {
  const server = readFileSync(fileURLToPath(new URL('../bin/computer-mcp.mjs', import.meta.url)), 'utf8');
  const exposed = new Set([...server.matchAll(/\{ name: '(computer_[a-z0-9_]+)'/g)].map((m) => m[1]));
  assert.ok(exposed.size > 10, 'the tool list of the server was read');
  const named = new Set([...computerUseSection().matchAll(/`(computer_[a-z0-9_]+)`/g)].map((m) => m[1]));
  for (const tool of COMPUTER_METHOD_TOOLS) assert.ok(named.has(tool), `${tool} is listed and named in the method`);
  const refusals = new Set([
    'computer_app_not_allowed', 'computer_background_only', 'computer_screen_locked', 'computer_action_denied', 'computer_timon_page',
  ]);
  for (const tool of named) {
    if (refusals.has(tool!)) continue;
    assert.ok(exposed.has(tool!), `${tool} is named by the method but the server does not expose it`);
  }
});

test('the method stays short', () => {
  assert.ok(computerUseSection().split('\n').length <= 25, 'about twenty lines at most: it is read at every spawn');
});

test('the method is system-neutral and carries the diff, background and driver guidance', () => {
  const text = computerUseSection();
  assert.doesNotMatch(text, /macOS|Windows|Linux/, 'no operating system is assumed');
  assert.match(text, /`unchanged`/);
  assert.match(text, /background/i);
  assert.match(text, /Cua driver/);
});

test('the marks description names the three systems and the unchanged read is documented', () => {
  const server = readFileSync(fileURLToPath(new URL('../bin/computer-mcp.mjs', import.meta.url)), 'utf8');
  assert.match(server, /\(80 by default\)\. Marks work on macOS, Windows and Linux alike/);
  assert.match(server, /"unchanged": true/);
});
