import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { createDelegationGate, readChannelEvent } from './events';

const read = (event: Record<string, unknown>) => readChannelEvent(JSON.stringify(event));

test('the API key dialect: session events, a delta, a delegation that is only an id', () => {
  assert.deepEqual(read({ type: 'session.started' }), { kind: 'started' });
  assert.deepEqual(read({ type: 'session.closed' }), { kind: 'closed' });
  assert.deepEqual(read({ type: 'session.input_transcript.delta', delta: 'hi', start_ms: 10.4, end_ms: -1 }),
    { kind: 'transcript', speaker: 'user', delta: 'hi', startMs: 10, endMs: null });
  assert.deepEqual(read({ type: 'session.output_transcript.delta', delta: 'yes' }),
    { kind: 'transcript', speaker: 'voice', delta: 'yes', startMs: null, endMs: null });
  assert.deepEqual(read({ type: 'session.delegation.created', delegation: { id: 'd1', target: 'client' } }),
    { kind: 'delegation', id: 'd1', target: 'client', request: '', offsetMs: null });
});

test('the Codex dialect: items added, a delegation that carries the request', () => {
  assert.deepEqual(read({ type: 'input_transcript.added', start_ms: 3200, end_ms: 3400, item: { id: 'i1', type: 'input_transcript', text: ', est' } }),
    { kind: 'transcript', speaker: 'user', delta: ', est', startMs: 3200, endMs: 3400 });
  assert.deepEqual(read({ type: 'output_transcript.added', item: { id: 'i2', type: 'output_transcript', text: ' Salut !' } }),
    { kind: 'transcript', speaker: 'voice', delta: ' Salut !', startMs: null, endMs: null });
  assert.deepEqual(read({
    type: 'delegation.created',
    offset_ms: 6800,
    item: { id: 'item_z', type: 'delegation', target: 'client', handoff_id: 'handoff_1', content: [{ type: 'input_text', text: 'list them' }] },
  }), { kind: 'delegation', id: 'item_z', target: 'client', request: 'list them', offsetMs: 6800 });
  assert.deepEqual(read({ type: 'delegation.created' }), { kind: 'unknown', type: 'delegation.created' });
});

test('the same words grouped by turn are left aside, and so is bookkeeping', () => {
  for (const type of ['turn.created', 'turn.delta', 'turn.done', 'session.usage.updated', 'session.context.appended']) {
    assert.deepEqual(read({ type, delta: 'Comment', turn: { transcript: 'Salut' } }), { kind: 'ignored' }, type);
  }
});

test('an unknown event reports its type and nothing it carries', () => {
  const event = read({ type: 'response.done', transcript: 'private words' });
  assert.deepEqual(event, { kind: 'unknown', type: 'response.done' });
  const odd = read({ type: `said: private ${'x'.repeat(200)}` });
  assert.ok(odd.kind === 'unknown' && odd.type.length === 80 && !odd.type.includes(' '));
});

test('what is not an event is ignored, and an error keeps its message', () => {
  for (const data of ['nonsense', '12', '{}', JSON.stringify({ type: 'session.input_transcript.delta' }), JSON.stringify({ type: 'input_transcript.added', item: {} })]) {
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
