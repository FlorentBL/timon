import assert from 'node:assert/strict';
import test from 'node:test';
import { chatOpening, chatSendReady } from './chat-send-ready';

const opening = chatOpening('sable', 'm-prune');

test('nothing is sent before the conversation is bound and its agent read from the active machine', () => {
  assert.equal(chatSendReady({ opening, settled: null, agentId: 'sable', agentReadFor: null }), false, 'first paint');
  assert.equal(chatSendReady({ opening, settled: null, agentId: 'sable', agentReadFor: 'sable' }), false, 'agent known, conversation not yet');
  assert.equal(chatSendReady({ opening, settled: opening, agentId: 'sable', agentReadFor: null }), false, 'conversation bound, agent not read yet');
  assert.equal(chatSendReady({ opening, settled: opening, agentId: 'sable', agentReadFor: 'sable' }), true);
});

test('a mission of another agent waits for that agent, not the one the chat was opened on', () => {
  assert.equal(chatSendReady({ opening, settled: opening, agentId: 'indigo', agentReadFor: 'sable' }), false);
  assert.equal(chatSendReady({ opening, settled: opening, agentId: 'indigo', agentReadFor: 'indigo' }), true);
});

test('a bind settled for an earlier opening does not make a newer one ready', () => {
  const earlier = chatOpening('sable', 'm-mousse');
  assert.equal(chatSendReady({ opening, settled: earlier, agentId: 'sable', agentReadFor: 'sable' }), false);
  assert.equal(chatSendReady({ opening, settled: chatOpening('sable', null), agentId: 'sable', agentReadFor: 'sable' }), false, 'the latest one is not the named one');
});

test('an unknown agent is never ready', () => {
  const none = chatOpening('', null);
  assert.equal(chatSendReady({ opening: none, settled: none, agentId: '', agentReadFor: '' }), false);
});
