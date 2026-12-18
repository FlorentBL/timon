/**
 * The fact capture's gate counts messages, not `user` events: a CLI echoes
 * every tool result back as a `user` event, so a single brief worked through
 * a few tool calls used to pass the "3 turns" threshold and pay an extraction.
 *
 * `npm test -- src/memory-capture.test.ts`
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-memory-capture-test-'));

const { dbApi } = await import('./db.js');
const { missionWorthCapturing } = await import('./memory-capture.js');

const say = (id: string, content: unknown) =>
  dbApi.insertEvent(id, 'user', { type: 'user', message: { role: 'user', content } });
const toolResult = (id: string) =>
  say(id, [{ tool_use_id: 'toolu_1', type: 'tool_result', content: 'docs/README.md' }]);

function mission(): string {
  const id = randomUUID();
  dbApi.createMission(id, 'timon.coder', 'Fix the README typos');
  return id;
}

test('one brief and its tool results are one message: no capture', () => {
  const id = mission();
  say(id, 'Fix the README typos');
  for (let i = 0; i < 6; i += 1) toolResult(id);
  assert.equal(dbApi.countUserMessages(id), 1);
  assert.equal(missionWorthCapturing(id), false);
});

test('three messages are captured, whatever the tool results between them', () => {
  const id = mission();
  for (const text of ['Fix the README typos', 'and the CHANGELOG', 'thanks, now commit']) {
    say(id, text);
    toolResult(id);
  }
  assert.equal(missionWorthCapturing(id), true);
  // Idempotence still holds once the mission has learnings.
  dbApi.insertLearning({ missionId: id, agent: 'timon.coder', project: null, role: null, kind: 'pitfall', text: 'x', hash: 'h', ts: Date.now() });
  assert.equal(missionWorthCapturing(id), false);
});

test('a second completion during a running extraction does not capture twice (#518)', async () => {
  const { captureMissionOnce } = await import('./memory-capture.js');
  const id = randomUUID();
  const other = randomUUID();
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const slow = async (): Promise<void> => { calls += 1; await gate; };

  const first = captureMissionOnce(id, slow);
  await captureMissionOnce(id, slow); // same mission, extraction still running: skipped
  assert.equal(calls, 1);

  const second = captureMissionOnce(other, slow); // another mission stays concurrent
  assert.equal(calls, 2);

  release();
  await Promise.all([first, second]);

  await captureMissionOnce(id, slow); // finished: the guard is released
  assert.equal(calls, 3);
});

test('the guard is released when the extraction throws', async () => {
  const { captureMissionOnce } = await import('./memory-capture.js');
  const id = randomUUID();
  await assert.rejects(captureMissionOnce(id, async () => { throw new Error('boom'); }), /boom/);
  let calls = 0;
  await captureMissionOnce(id, async () => { calls += 1; });
  assert.equal(calls, 1);
});
