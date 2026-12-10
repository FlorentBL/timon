/**
 * The preamble tells an agent to act, then report, and to ask only for a choice the user
 * has not settled or a public or irreversible gesture not yet agreed. Measured over 30 days
 * (05/12/2026): 575 `question` forms against ~24 real tool requests, most of them confirming
 * a gesture the agent already held. It also sends every backend to its CLI's edit tool rather
 * than a shell script. Guarded for both variants (with and without the `question` tool) and
 * for the auto, bypass and default modes.
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { buildPromptSegments, upsertAgent, loadConfig } = await import('./agent.js');
await import('../tests/helpers/claude-provider.js');
const { getBackend } = await import('./backends/index.js');
const { registerDialect, registerProfile } = await import('./backends/registry.js');
type Dialect = import('./backends/types.js').Dialect;

const OWNER = 'preamble-act-by-default-test';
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
registerDialect(OWNER, 'act-by-default-no-tools', noTools);
registerProfile(OWNER, {
  id: 'act-by-default-no-tools', dialect: 'act-by-default-no-tools', label: 'No tools', custom: true,
  defaultModel: null, models: [],
});

function preambleFor(backend: string, mode: string): string {
  const name = `act-default-${backend}-${mode}`;
  upsertAgent({
    name,
    system_prompt: 'Witness.',
    config: { backend, permission_mode: mode, skills: [], mcp_servers: [], memory_scope: 'NONE' },
  });
  const segment = buildPromptSegments(name, loadConfig(name), getBackend(backend)).find((s) => s.id === 'preamble');
  assert.ok(segment, 'the preamble segment exists');
  return segment.body.replace(/\s+/g, ' ');
}

const VARIANTS = [
  { backend: 'claude', label: 'with the question tool' },
  { backend: 'act-by-default-no-tools', label: 'without the question tool' },
];

for (const { backend, label } of VARIANTS) {
  for (const mode of ['auto', 'bypassPermissions', 'default']) {
    test(`${label}, ${mode}: act by default, ask only for a choice or a public gesture`, () => {
      const text = preambleFor(backend, mode);
      assert.match(text, /## Acting and asking the user/);
      assert.match(text, /\*\*Act by default\.\*\* Do what your permission mode and the request allow, then report what you did/);
      assert.match(text, /Never ask for a tool's permission: your mode and Timon handle it/);
      assert.match(text, /\(a\) a real product or design choice the user has not settled/);
      assert.match(text, /\(b\) a public or irreversible gesture \(push, publish, send, delete\) not already agreed/);
      assert.match(text, /Never ask to confirm what the user just asked for/);
      assert.doesNotMatch(text, /permission to run a tool/);
      assert.doesNotMatch(text, /hard rule/);
      assert.equal(text.match(/\*\*Act by default\.\*\*/g)?.length, 1, 'the doctrine is said once');
    });

    test(`${label}, ${mode}: files are edited with the CLI's edit tool, not a shell script`, () => {
      const text = preambleFor(backend, mode);
      assert.match(text, /\*\*Edit files with your CLI's edit tool\*\* \(Edit \/ Write \/ MultiEdit, apply_patch…\), never with a shell script/);
      for (const form of ['sed -i', 'perl -pi', 'cat >', 'node -e writeFileSync', 'python - <<']) {
        assert.ok(text.includes(form), `${form} is named`);
      }
      assert.match(text, /A script only for a generator of the repository or a mechanical change across many files/);
    });
  }
}

test('with the question tool: one call per turn, a recommended option', () => {
  const text = preambleFor('claude', 'auto');
  assert.match(text, /one call per turn at most/);
  assert.match(text, /the recommended one first/);
  assert.match(text, /Never ask in plain text/);
});

test('with the question tool: every explanation goes in the card tool\'s `message`, never in the turn before a card', () => {
  const text = preambleFor('claude', 'auto');
  assert.match(text, /\*\*Every explanation goes in the `message` field of the card tool\.\*\*/);
  for (const tool of ['question', 'kanban_plan', '*_propose']) {
    assert.ok(text.includes(`\`${tool}\``), `${tool} is named`);
  }
  assert.match(text, /write no text in your turn before a card/);
  assert.match(text, /text written after a card arrives after their click/);
});

test('without the question tool: one plain-text question with a recommendation', () => {
  const text = preambleFor('act-by-default-no-tools', 'auto');
  assert.match(text, /You have no question tool: ask it as one short plain-text question at the end of your reply, with your recommendation/);
  assert.doesNotMatch(text, /`question`/);
});
