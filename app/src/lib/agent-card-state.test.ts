import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentCardStateLabel, agentCardStateMessage } from './agent-card-state';

test('an idle agent reads as idle, whatever mission it last had', () => {
  assert.deepEqual(agentCardStateMessage({ state: 'idle', mission: 'Fix the login' }), { key: 'agentsPage.card.state.idle' });
  assert.equal(agentCardStateLabel({ state: 'idle', mission: null }), 'Idle');
});

test('a working agent names its mission', () => {
  assert.deepEqual(
    agentCardStateMessage({ state: 'thinking', mission: '  Fix\n the login ' }),
    { key: 'agentsPage.card.state.thinkingOn', vars: { mission: 'Fix the login' } },
  );
  assert.equal(agentCardStateLabel({ state: 'thinking', mission: 'Fix the login' }), 'Working on Fix the login');
  assert.equal(agentCardStateLabel({ state: 'needs_action', mission: 'Fix the login' }), 'Waiting for you on Fix the login');
  assert.equal(agentCardStateLabel({ state: 'done', mission: 'Fix the login' }), 'Finished Fix the login');
});

test('a mission without a title leaves no empty slot in the sentence', () => {
  for (const mission of [null, '', '   ']) {
    assert.equal(agentCardStateLabel({ state: 'thinking', mission }), 'Working');
    assert.equal(agentCardStateLabel({ state: 'needs_action', mission }), 'Waiting for you');
    assert.equal(agentCardStateLabel({ state: 'done', mission }), 'Finished its turn');
  }
});
