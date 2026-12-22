import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { createDelegationGate, readChannelEvent } from './events';

const read = (event: Record<string, unknown>) => readChannelEvent(JSON.stringify(event));

test('each event is read with and without its session prefix', () => {
  for (const prefix of ['session.', '']) {
    assert.deepEqual(read({ type: `${prefix}started` }), { kind: 'started' });
    assert.deepEqual(read({ type: `${prefix}closed` }), { kind: 'closed' });
    assert.deepEqual(read({ type: `${prefix}input_transcript.delta`, delta: 'hi', start_ms: 10.4, end_ms: -1 }),
      { kind: 'transcript', speaker: 'user', delta: 'hi', startMs: 10, endMs: null });
    assert.deepEqual(read({ type: `${prefix}output_transcript.delta`, delta: 'yes' }),
      { kind: 'transcript', speaker: 'voice', delta: 'yes', startMs: null, endMs: null });
    assert.deepEqual(read({ type: `${prefix}delegation.created`, delegation: { id: 'd1', target: 'client' } }),
      { kind: 'delegation', id: 'd1', target: 'client' });
    assert.deepEqual(read({ type: `${prefix}usage.updated` }), { kind: 'ignored' });
  }
});

test('a delegation id is found where the event puts it', () => {
  assert.deepEqual(read({ type: 'delegation.created', delegation_id: 'd2' }), { kind: 'delegation', id: 'd2', target: null });
  assert.deepEqual(read({ type: 'delegation.created', item: { id: 'd3' } }), { kind: 'delegation', id: 'd3', target: null });
  assert.deepEqual(read({ type: 'delegation.created' }), { kind: 'unknown', type: 'delegation.created' });
});

test('an unknown event reports its type and nothing it carries', () => {
  const event = read({ type: 'response.done', transcript: 'private words' });
  assert.deepEqual(event, { kind: 'unknown', type: 'response.done' });
  const odd = read({ type: `said: private ${'x'.repeat(200)}` });
  assert.ok(odd.kind === 'unknown' && odd.type.length === 80 && !odd.type.includes(' '));
});

test('what is not an event is ignored, and an error keeps its message', () => {
  for (const data of ['nonsense', '12', '{}', JSON.stringify({ type: 'session.input_transcript.delta' })]) {
    assert.deepEqual(readChannelEvent(data), { kind: 'ignored' });
  }
  assert.deepEqual(read({ type: 'error', error: { message: 'no' } }), { kind: 'error', message: 'no' });
});

test('one delegation announced by both sources counts once, the channel first', () => {
  const gate = createDelegationGate();
  assert.equal(gate.fromChannel('c1', 1_000), true);
  assert.equal(gate.fromChannel('c1', 1_100), false);
  assert.equal(gate.fromDaemon('s1', 1_200), false);
});

test('the daemon is believed while the channel says nothing', () => {
  const gate = createDelegationGate();
  assert.equal(gate.fromDaemon('s1', 1_000), true);
  assert.equal(gate.fromDaemon('s1', 2_000), false);
  // The channel's late word for the same request.
  assert.equal(gate.fromChannel('c1', 2_500), false);
  gate.heard();
  assert.equal(gate.fromChannel('c2', 3_000), true);
});
