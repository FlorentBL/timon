import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearToolLoop, noteToolLoop, toolLoopWarning, TOOL_LOOP_STOP_AT, TOOL_LOOP_WARN_AT, type ToolLoopTrip,
} from './tool-loop-guard.js';
import { describeInterruption, isRequeueableInterruption, isInterruptionReason } from './interruption.js';

let seq = 0;

/** One tool call and its result, as the stream carries them; the trip the result caused. */
function exchange(missionId: string, name: string, input: unknown, result: unknown): ToolLoopTrip | null {
  const id = `toolu_${++seq}`;
  assert.equal(noteToolLoop(missionId, 'assistant', { message: { content: [{ type: 'tool_use', id, name, input }] } }), null);
  return noteToolLoop(missionId, 'user', { message: { content: [{ type: 'tool_result', tool_use_id: id, content: result }] } });
}

test('the loop of the tester: the same shell echo, the same output, is warned then stopped', () => {
  const mission = 'mission-loop-echo';
  const trips: (ToolLoopTrip | null)[] = [];
  for (let i = 0; i < TOOL_LOOP_STOP_AT; i++) {
    trips.push(exchange(mission, 'Bash', { command: 'echo "navigate now"' }, [{ type: 'text', text: 'navigate now' }]));
  }
  assert.equal(trips.findIndex((t) => t !== null), TOOL_LOOP_WARN_AT - 1, 'warned on the sixth identical exchange');
  assert.equal(trips[TOOL_LOOP_WARN_AT - 1]?.verdict, 'warn');
  assert.equal(trips[TOOL_LOOP_WARN_AT - 1]?.tool, 'Bash');
  assert.ok(trips.slice(TOOL_LOOP_WARN_AT, -1).every((t) => t === null), 'one warning, not one per call');
  assert.equal(trips.at(-1)?.verdict, 'stop');
  clearToolLoop(mission);
});

test('a search interleaved with the echo does not hide the loop', () => {
  const mission = 'mission-loop-interleaved';
  const verdicts: string[] = [];
  for (let i = 0; i < 30 && !verdicts.includes('stop'); i++) {
    const trip = i % 4 === 3
      ? exchange(mission, 'ToolSearch', { query: 'select:mcp__timon-browser__navigate_page' }, 'No matching deferred tools found')
      : exchange(mission, 'Bash', { command: 'echo marker' }, 'marker');
    if (trip) verdicts.push(trip.verdict);
  }
  assert.deepEqual(verdicts, ['warn', 'stop']);
  clearToolLoop(mission);
});

test('the same test between edits is work while its output changes; polling tools are left alone', () => {
  const mission = 'mission-loop-work';
  for (let i = 0; i < 3 * TOOL_LOOP_STOP_AT; i++) {
    assert.equal(exchange(mission, 'Bash', { command: 'npm test -- src/a.test.ts' }, `# fail ${i}`), null);
    assert.equal(exchange(mission, 'TaskOutput', { task_id: 'b1' }, 'still running'), null);
    assert.equal(exchange(mission, 'mcp__timon__mission_wait', { mission_id: 'm' }, 'running'), null);
    assert.equal(exchange(mission, 'Bash', { command: 'sleep 30; gh run view 1' }, 'in progress'), null);
  }
  clearToolLoop(mission);
});

test('an agent that moves on after the warning is warned again, not stopped, if it loops later', () => {
  const mission = 'mission-loop-recovers';
  const loop = () => exchange(mission, 'Read', { file_path: '/x' }, 'same');
  for (let i = 0; i < TOOL_LOOP_WARN_AT - 1; i++) assert.equal(loop(), null);
  assert.equal(loop()?.verdict, 'warn');
  for (let i = 0; i < 20; i++) assert.equal(exchange(mission, 'Read', { file_path: `/y${i}` }, `content ${i}`), null);
  for (let i = 0; i < TOOL_LOOP_WARN_AT - 1; i++) assert.equal(loop(), null);
  assert.equal(loop()?.verdict, 'warn');
  clearToolLoop(mission);
});

test('a successful call with a partial input proves no repeat, and does not hide the loop around it', () => {
  const mission = 'mission-loop-partial';
  const partial = (result: string, isError: boolean): ToolLoopTrip | null => {
    const id = `toolu_${++seq}`;
    noteToolLoop(mission, 'assistant', { message: { content: [{ type: 'tool_use', id, name: 'apply_patch', input: { path: 'a' }, input_partial: true }] } });
    return noteToolLoop(mission, 'user', { message: { content: [{ type: 'tool_result', tool_use_id: id, content: result, is_error: isError }] } });
  };
  const verdicts: string[] = [];
  for (let i = 0; i < TOOL_LOOP_STOP_AT; i++) {
    assert.equal(partial('update: a', false), null);
    const trip = exchange(mission, 'Bash', { command: 'npm test' }, '# fail 1');
    if (trip) verdicts.push(`${trip.verdict} ${trip.tool}`);
  }
  // Half of the window is patches: the test run repeats ten times, short of the stop.
  assert.deepEqual(verdicts, ['warn Bash']);
  clearToolLoop(mission);
});

test('a result with no call seen, and missions, are counted apart', () => {
  assert.equal(noteToolLoop('mission-loop-none', 'user', { message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'a' }] } }), null);
  for (let i = 0; i < TOOL_LOOP_WARN_AT - 1; i++) {
    assert.equal(exchange('mission-loop-a', 'Bash', { command: 'ls' }, 'a'), null);
    assert.equal(exchange('mission-loop-b', 'Bash', { command: 'ls' }, 'a'), null);
  }
  clearToolLoop('mission-loop-a');
  assert.equal(exchange('mission-loop-a', 'Bash', { command: 'ls' }, 'a'), null, 'cleared with its mission');
  assert.equal(exchange('mission-loop-b', 'Bash', { command: 'ls' }, 'a')?.verdict, 'warn');
  clearToolLoop('mission-loop-b');
});

test('the warning tells the agent to report the missing tool, and the stop is a cause of its own, never replayed', () => {
  const text = toolLoopWarning({ verdict: 'warn', tool: 'ToolSearch', count: 6, window: 20 });
  assert.match(text, /`ToolSearch`/);
  assert.match(text, /do not search for it again/);
  assert.match(text, /blocked/);
  assert.ok(isInterruptionReason('tool_loop'));
  assert.equal(isRequeueableInterruption('tool_loop'), false);
  assert.match(describeInterruption('tool_loop'), /same tool call/);
});
