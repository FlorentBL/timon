import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentLabel, agentLabelsOf } from './agent-label';

test('agentLabel shows the display name, else the identifier', () => {
  assert.equal(agentLabel({ name: 'site.coder', display_name: 'Ada Lovelace 🚀' }), 'Ada Lovelace 🚀');
  assert.equal(agentLabel({ name: 'site.coder', display_name: null }), 'site.coder');
  assert.equal(agentLabel({ name: 'site.coder' }), 'site.coder');
});

test('a stored display name that fails the rule is not shown', () => {
  assert.equal(agentLabel({ name: 'site.coder', display_name: 'two\nlines' }), 'site.coder');
  assert.equal(agentLabel({ name: 'site.coder', display_name: `x${String.fromCodePoint(0x202e)}y` }), 'site.coder');
});

test('agentLabelsOf keeps only the agents that have a display name', () => {
  const labels = agentLabelsOf([
    { name: 'a', display_name: 'Ada' },
    { name: 'b', display_name: null },
    { name: 'c' },
    { name: 'd', display_name: 42 },
    { display_name: 'nobody' },
  ]);
  assert.deepEqual([...labels], [['a', 'Ada']]);
});
