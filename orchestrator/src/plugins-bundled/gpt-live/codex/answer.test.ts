/**
 * The answer the daemon reads from a mission for the voice: the words the page
 * would have said, and only those of the delegated turn.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EventRow } from '../../../db.js';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-voice-answer-'));

const { followTurnEnds, spokenMarkdown, turnAnswer } = await import('./answer.js');
const { bus } = await import('../../../bus.js');

test('markdown is said as it reads on screen', () => {
  assert.equal(spokenMarkdown('## Done\n\n**Two** files changed, see [the diff](https://example.com/d_1).\n\n- `user_id` is *now* typed\n- ~~nothing~~ else'),
    'Done Two files changed, see the diff. user_id is now typed nothing else');
  assert.equal(spokenMarkdown('Run it:\n\n```sh\nnpm test -- a.ts\n```\n\n| File | Lines |\n|---|---:|\n| a.ts | 3 |'),
    'Run it: (code shown in the chat) File Lines a.ts 3');
  assert.equal(spokenMarkdown('> 1. Use `**kwargs**` &amp; <br> keep __init__.py and a_b_c\n\n---\n\nSecond.'),
    'Use **kwargs** & keep init.py and a_b_c Second.');
  assert.equal(spokenMarkdown('```\nnever closed'), '(code shown in the chat)');
  assert.equal(spokenMarkdown(''), '');
});

test('a long answer is cut at a sentence, as the page cuts it', () => {
  const sentence = 'This sentence is exactly fifty characters long, ok. ';
  const said = spokenMarkdown(sentence.repeat(40));
  assert.ok(said.length <= 1430, String(said.length));
  assert.ok(said.endsWith('ok.… (the rest is in the chat)'), said.slice(-40));
});

let id = 0;
function row(type: string, payload: Record<string, unknown>, timestamp = 1_000): EventRow {
  id += 1;
  return { id, mission_id: 'm', type, timestamp, payload: JSON.stringify({ type, ...payload }) };
}
const user = (text: string, at?: number): EventRow => row('user', { message: { role: 'user', content: text } }, at);
const says = (text: string, extra: Record<string, unknown> = {}): EventRow =>
  row('assistant', { message: { content: [{ type: 'text', text }, { type: 'tool_use', name: 'Bash' }] }, ...extra });

test('the answer is what the agent wrote after the delegated words, sub-agents apart', () => {
  const events = [
    user('before'), says('Old.'), row('result', {}),
    user('run the tests\n\n<voice_conversation>\nrecap\n</voice_conversation>'),
    says('Running them.'),
    says('Sub-agent.', { parent_tool_use_id: 't1' }),
    row('result', { timon_retry: {} }),
    row('user', { message: { content: [{ type: 'tool_result', content: 'run the tests' }] } }),
    says('All green.'),
  ];
  assert.deepEqual(turnAnswer(events, 'run the tests', 0), { text: 'Running them. All green.', over: false });
  events.push(row('result', {}), says('A later turn.'));
  assert.deepEqual(turnAnswer(events, ' run the tests ', 0), { text: 'Running them. All green.', over: true });
});

test('words the mission does not hold yet, or held long before, answer nothing', () => {
  const events = [user('continue', 1_000), says('Old.'), row('result', {})];
  assert.equal(turnAnswer(events, 'something else', 0), null);
  assert.equal(turnAnswer(events, 'continue', 2_000), null);
  events.push(user('continue', 3_000));
  assert.deepEqual(turnAnswer(events, 'continue', 2_000), { text: '', over: false });
});

test('a turn that ends is told to the calls, a cancelled one is not', () => {
  const told: string[] = [];
  const undo = followTurnEnds({ turnEnded: (missionId) => { told.push(missionId); } });
  bus.publish({ kind: 'turn_complete', missionId: 'a' });
  bus.publish({ kind: 'turn_complete', missionId: 'b', outcome: 'cancelled' });
  bus.publish({ kind: 'turn_complete', missionId: 'c', outcome: 'failed' });
  undo();
  bus.publish({ kind: 'turn_complete', missionId: 'd' });
  assert.deepEqual(told.join(), 'a,c');
});
