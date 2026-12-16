/**
 * The disposable subagents above the composer, built from the
 * `subagent_started` / `subagent_finished` rows of the launching mission's
 * thread: idempotent by `run_id`, one entry per run, visible while it runs
 * and for a short moment after, never once its deadline has passed.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SUBAGENT_FINISHED,
  SUBAGENT_LINGER_MS,
  SUBAGENT_STARTED,
  applySubagentEvent,
  hasRunningSubagent,
  isSubagentToolName,
  subagentElapsedSeconds,
  subagentEventType,
  visibleSubagentRuns,
  type SubagentRun,
} from './subagent-runs';

const T0 = 1_797_445_000_000;

function started(over: Record<string, unknown> = {}) {
  return {
    type: SUBAGENT_STARTED,
    run_id: 'run-a',
    backend: 'claude',
    model: 'claude-haiku-5-5',
    format: 'text',
    started_at: T0,
    deadline_at: T0 + 240_000,
    ...over,
  };
}

function finished(over: Record<string, unknown> = {}) {
  return {
    type: SUBAGENT_FINISHED,
    run_id: 'run-a',
    status: 'done',
    backend: 'claude',
    model: 'claude-haiku-5-5',
    started_at: T0,
    finished_at: T0 + 4_200,
    duration_ms: 4_200,
    usage: { input_tokens: 3900, output_tokens: 120, cache_read_input_tokens: null, cache_creation_input_tokens: null },
    error_code: null,
    ...over,
  };
}

function apply(runs: readonly SubagentRun[], payload: { type: string }): readonly SubagentRun[] {
  return applySubagentEvent(runs, payload.type, payload);
}

test('only the two lifecycle rows are subagent rows, by the row type or the payload type', () => {
  assert.equal(subagentEventType('subagent_started', {}), SUBAGENT_STARTED);
  assert.equal(subagentEventType('', { type: 'subagent_finished' }), SUBAGENT_FINISHED);
  assert.equal(subagentEventType('assistant', { type: 'assistant' }), null);
  assert.equal(subagentEventType('', null), null);
});

test('a start opens a running line with the model and the deadline', () => {
  const runs = apply([], started());
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0], {
    runId: 'run-a', backend: 'claude', model: 'claude-haiku-5-5', startedAt: T0,
    deadlineAt: T0 + 240_000, status: 'running', finishedAt: null, durationMs: null,
  });
  assert.equal(hasRunningSubagent(runs, T0 + 1_000), true);
});

test('the finish settles the same run with its status and duration', () => {
  const runs = apply(apply([], started()), finished({ status: 'timeout', error_code: 'subagent_timeout' }));
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.status, 'timeout');
  assert.equal(runs[0]!.durationMs, 4_200);
  assert.equal(runs[0]!.finishedAt, T0 + 4_200);
  assert.equal(hasRunningSubagent(runs, T0 + 5_000), false);
});

test('replays change nothing: a start twice, a finish twice, a start after its finish', () => {
  const once = apply([], started());
  assert.equal(apply(once, started()), once, 'the same start again returns the same array');
  const done = apply(once, finished());
  assert.equal(apply(done, finished({ status: 'failed' })), done, 'a second finish does not rewrite the first');
  assert.equal(apply(done, started()), done, 'a start replayed after its finish does not reopen the run');
});

test('a finish whose start is not on the page still gives a settled line', () => {
  const runs = apply([], finished({ status: 'quota', error_code: 'subagent_quota' }));
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.status, 'quota');
  assert.equal(runs[0]!.deadlineAt, null);
});

test('the finish names what really ran: a series fallback changes the model', () => {
  const runs = apply(apply([], started()), finished({ backend: 'codex', model: 'gpt-6.1-sol' }));
  assert.equal(runs[0]!.backend, 'codex');
  assert.equal(runs[0]!.model, 'gpt-6.1-sol');
});

test('every final status of the daemon is kept, an unknown one is ignored', () => {
  for (const status of ['done', 'failed', 'refused', 'output_limit', 'quota', 'timeout', 'cancelled']) {
    const runs = apply(apply([], started()), finished({ status }));
    assert.equal(runs[0]!.status, status);
  }
  const open = apply([], started());
  assert.equal(apply(open, finished({ status: 'exploded' })), open);
});

test('a malformed row is ignored', () => {
  const none: readonly SubagentRun[] = [];
  assert.equal(apply(none, started({ run_id: '' })), none);
  assert.equal(apply(none, started({ started_at: 'soon' })), none);
  assert.equal(applySubagentEvent(none, SUBAGENT_STARTED, null), none);
});

test('parallel runs each keep their own line, in start order', () => {
  let runs = apply([], started({ run_id: 'run-b', started_at: T0 + 500, deadline_at: T0 + 240_500 }));
  runs = apply(runs, started());
  runs = apply(runs, started({ run_id: 'run-c', started_at: T0 + 900, deadline_at: T0 + 240_900 }));
  runs = apply(runs, finished({ run_id: 'run-b', started_at: T0 + 500, finished_at: T0 + 2_500, duration_ms: 2_000 }));
  const visible = visibleSubagentRuns(runs, T0 + 3_000);
  assert.deepEqual(visible.map((r) => [r.runId, r.status]), [['run-a', 'running'], ['run-b', 'done'], ['run-c', 'running']]);
});

test('a finished run lingers a short moment, then leaves', () => {
  const runs = apply(apply([], started()), finished());
  assert.equal(visibleSubagentRuns(runs, T0 + 4_200 + SUBAGENT_LINGER_MS - 1).length, 1);
  assert.equal(visibleSubagentRuns(runs, T0 + 4_200 + SUBAGENT_LINGER_MS).length, 0);
});

test('a start past its deadline was cut by a restart: it no longer shows as running', () => {
  const runs = apply([], started());
  assert.equal(visibleSubagentRuns(runs, T0 + 239_999).length, 1);
  assert.equal(visibleSubagentRuns(runs, T0 + 240_000).length, 0);
  assert.equal(hasRunningSubagent(runs, T0 + 240_000), false);
});

test('an old thread replayed later shows nothing: its finishes are long past their linger', () => {
  let runs = apply([], started());
  runs = apply(runs, finished());
  assert.deepEqual(visibleSubagentRuns(runs, T0 + 3_600_000), []);
});

test('settled runs are pruned as newer rows arrive, so a long mission does not pile them up', () => {
  let runs = apply([], started());
  runs = apply(runs, finished());
  const later = T0 + 60_000;
  runs = apply(runs, started({ run_id: 'run-z', started_at: later, deadline_at: later + 240_000 }));
  assert.deepEqual(runs.map((r) => r.runId), ['run-z']);
});

test('the duration: live while running, final once settled, never negative', () => {
  const running = apply([], started())[0]!;
  assert.equal(subagentElapsedSeconds(running, T0 + 65_400), 65);
  assert.equal(subagentElapsedSeconds(running, T0 - 2_000), 0, 'a browser clock behind the daemon reads 0');
  const settled = apply(apply([], started()), finished({ duration_ms: 12_900 }))[0]!;
  assert.equal(subagentElapsedSeconds(settled, T0 + 999_999), 12);
});

test('the launching tool call is recognised under every prefix a CLI gives it', () => {
  assert.equal(isSubagentToolName('mcp__timon__subagent_run'), true);
  assert.equal(isSubagentToolName('timon.subagent_run'), true);
  assert.equal(isSubagentToolName('timon_subagent_run'), true);
  assert.equal(isSubagentToolName('subagent_run'), true);
  assert.equal(isSubagentToolName('mcp__timon__mission_spawn'), false);
  assert.equal(isSubagentToolName('my_subagent_runner'), false);
  assert.equal(isSubagentToolName(undefined), false);
});
