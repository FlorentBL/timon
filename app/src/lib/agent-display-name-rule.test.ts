/**
 * `agent-display-name-rule.ts` is a verbatim copy of the daemon's
 * `orchestrator/src/agent-display-name.ts` (two independent packages, as for
 * `agent-name-rule.ts`): the screen must refuse exactly what the daemon refuses.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AGENT_DISPLAY_NAME_MAX, agentLabel, checkAgentDisplayName } from './agent-display-name-rule';

test('the copy is the daemon file, byte for byte', () => {
  const here = readFileSync(new URL('./agent-display-name-rule.ts', import.meta.url), 'utf8');
  const source = readFileSync(new URL('../../../orchestrator/src/agent-display-name.ts', import.meta.url), 'utf8');
  assert.equal(here, source, 'copy orchestrator/src/agent-display-name.ts over app/src/lib/agent-display-name-rule.ts');
});

test('the copy accepts free text and refuses what a one-line label cannot hold', () => {
  for (const name of ['Ada Lovelace', 'The Builder (v2) 🚀', 'Zoë & Co.', '马斯克 #1']) { // french-ok: an accented name is the case under test
    assert.deepEqual(checkAgentDisplayName(name), { ok: true, value: name }, name);
  }
  assert.deepEqual(checkAgentDisplayName('  spaced  '), { ok: true, value: 'spaced' });
  assert.deepEqual(checkAgentDisplayName('   '), { ok: true, value: null });
  assert.deepEqual(checkAgentDisplayName('two\nlines'), { ok: false, reason: 'control' });
  assert.deepEqual(checkAgentDisplayName(`evil${String.fromCodePoint(0x202e)}name`), { ok: false, reason: 'bidi' });
  assert.deepEqual(checkAgentDisplayName('a'.repeat(AGENT_DISPLAY_NAME_MAX + 1)), { ok: false, reason: 'too_long' });
});

test('agentLabel: the display name, else the identifier', () => {
  assert.equal(agentLabel({ name: 'site.coder', display_name: 'Ada, the builder' }), 'Ada, the builder');
  assert.equal(agentLabel({ name: 'site.coder', display_name: null }), 'site.coder');
  assert.equal(agentLabel({ name: 'site.coder' }), 'site.coder');
  assert.equal(agentLabel({ name: 'site.coder', display_name: '  ' }), 'site.coder');
});
