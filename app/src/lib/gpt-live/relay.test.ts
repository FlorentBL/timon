import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  answerSince,
  delegationAnswer,
  relayStep,
  type RelayInput,
  type RelayMessage,
  type RelayReader,
  type UndelegatedWatch,
} from './relay';

const read: RelayReader = {
  markdown: (text) => text.map((block) => `<p>${block}</p>`).join(''),
  plain: (html) => html.replace(/<[^>]+>/g, ' '),
};

const typed: RelayMessage = { id: 'u1', role: 'user', content: 'look at this screenshot' };
const older: RelayMessage = { id: 'a0', role: 'agent', content: '<p>Earlier answer.</p>' };

function input(over: Partial<RelayInput>): RelayInput {
  return { live: true, thinking: false, delegationPending: false, messages: [older], ...over };
}

/** Runs the inputs in order, like the effect does on each render. */
function run(steps: RelayInput[]): { watch: UndelegatedWatch; relays: string[] } {
  let watch: UndelegatedWatch = null;
  const relays: string[] = [];
  for (const step of steps) {
    const next = relayStep(watch, step, read);
    watch = next.watch;
    if (next.relay) relays.push(next.relay);
  }
  return { watch, relays };
}

test('answerSince keeps the new written agent bubbles only', () => {
  const messages: RelayMessage[] = [
    older,
    typed,
    { id: 'v1', role: 'agent', voice: 'voice', content: 'spoken by GPT-Live' },
    { id: 'a1', role: 'agent', content: '<p>New answer.</p>' },
    { id: 'a2', role: 'agent', content: '' },
  ];
  assert.equal(answerSince(messages, new Set(['a0']), read.markdown), '<p>New answer.</p>');
});

// A bubble streamed in live: `content` stays empty, the prose is in `text`.
const streamed = (id: string, ...text: string[]): RelayMessage => ({ id, role: 'agent', content: '', text });

test('a delegated turn streamed live is answered with its text, not with "nothing written"', () => {
  const before = new Set(['a0']);
  // The turn as the chat holds it when `thinking` drops: a single streamed bubble.
  const atTurnEnd = [older, streamed('a1', 'It is 10:42.')];
  assert.equal(delegationAnswer(atTurnEnd, before, read), 'It is 10:42.');
  // A reply posted with chat_post_message arrives the same way.
  const posted = [...atTurnEnd, streamed('a2', 'Posted from a tool.')];
  assert.equal(delegationAnswer(posted, before, read), 'It is 10:42. Posted from a tool.');
});

test('a streamed answer is relayed at the end of its own turn, never one exchange late', () => {
  const first = streamed('a1', 'The screenshot shows a 404.');
  // The server refresh later fills `content` for the same bubble.
  const refreshed: RelayMessage = { id: 'a1', role: 'agent', content: '<p>The screenshot shows a 404.</p>' };
  const second = streamed('a2', 'Fixed.');
  const { relays } = run([
    input({ thinking: true, messages: [older, typed] }),
    input({ thinking: true, messages: [older, typed, first] }),
    input({ thinking: false, messages: [older, typed, first] }),
    input({ thinking: false, messages: [older, typed, refreshed] }),
    // The next exchange: its own answer, and only that.
    input({ thinking: true, messages: [older, typed, refreshed] }),
    input({ thinking: false, messages: [older, typed, refreshed, second] }),
  ]);
  assert.deepEqual(relays, ['The screenshot shows a 404.', 'Fixed.']);
});

test('a streamed bubble with no prose stays silent', () => {
  assert.equal(delegationAnswer([older, streamed('a1')], new Set(['a0']), read), '');
});

test('a typed turn during a live session is relayed once it ends', () => {
  const answer: RelayMessage = { id: 'a1', role: 'agent', content: '<p>The screenshot shows a 404.</p>' };
  const { relays, watch } = run([
    input({ thinking: true, messages: [older, typed] }),
    input({ thinking: true, messages: [older, typed, answer] }),
    input({ thinking: false, messages: [older, typed, answer] }),
    input({ thinking: false, messages: [older, typed, answer] }),
  ]);
  assert.deepEqual(relays, ['The screenshot shows a 404.']);
  assert.equal(watch, null);
});

test('messages present when the turn started are never relayed', () => {
  const { relays } = run([
    input({ thinking: true, messages: [older] }),
    input({ thinking: false, messages: [older] }),
  ]);
  assert.deepEqual(relays, []);
});

test('a turn opened by a delegation is left to the delegation', () => {
  const answer: RelayMessage = { id: 'a1', role: 'agent', content: 'Done.' };
  const { relays } = run([
    input({ thinking: true, delegationPending: true, messages: [older] }),
    input({ thinking: false, delegationPending: true, messages: [older, answer] }),
    // The delegation effect has answered and emptied its queue.
    input({ thinking: false, delegationPending: false, messages: [older, answer] }),
  ]);
  assert.deepEqual(relays, []);
});

test('a delegation arriving mid-turn takes the answer over', () => {
  const answer: RelayMessage = { id: 'a1', role: 'agent', content: 'Done.' };
  const { relays } = run([
    input({ thinking: true, messages: [older, typed] }),
    input({ thinking: true, delegationPending: true, messages: [older, typed] }),
    input({ thinking: false, delegationPending: false, messages: [older, typed, answer] }),
  ]);
  assert.deepEqual(relays, []);
});

test('nothing is watched or relayed outside a live session', () => {
  const answer: RelayMessage = { id: 'a1', role: 'agent', content: 'Done.' };
  const { relays } = run([
    input({ live: false, thinking: true, messages: [older] }),
    input({ live: false, thinking: false, messages: [older, answer] }),
  ]);
  assert.deepEqual(relays, []);
  // The session closing mid-turn drops the watch.
  const closed = run([
    input({ thinking: true, messages: [older] }),
    input({ live: false, thinking: false, messages: [older, answer] }),
  ]);
  assert.deepEqual(closed.relays, []);
});

test('a turn without a written answer stays silent', () => {
  const { relays } = run([
    input({ thinking: true, messages: [older, typed] }),
    input({ thinking: false, messages: [older, typed] }),
  ]);
  assert.deepEqual(relays, []);
});

test('code blocks are not read aloud', () => {
  const answer: RelayMessage = { id: 'a1', role: 'agent', content: '<p>Here:</p><pre>npm test</pre>' };
  const { relays } = run([
    input({ thinking: true, messages: [older] }),
    input({ thinking: false, messages: [older, answer] }),
  ]);
  assert.equal(relays.length, 1);
  assert.ok(!relays[0]!.includes('npm test'));
});
