/**
 * A task whose provider is down, or answers 529 Overloaded, leaves on its
 * fallback instead of being replayed on the same backend forever.
 *
 * Before the fix, a persistent claude CLI stayed alive after Timon's replays ran
 * out: the task mission went idle, the closure question opened a fresh series of
 * replays, and the declared fallback was never started. Same with a 529, which
 * the documentation promised would move the task at once.
 *
 * No real CLI, no bind, throwaway TIMON_HOME.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { waitUntil } from '../tests/helpers/wait-until.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
process.env.TIMON_FALLBACK_ENABLED = '1';
process.env.TIMON_BREAKER_ENABLED = '1';
process.env.TIMON_BREAKER_THRESHOLD = '3';
// Replays in milliseconds: the policy is the same, the test does not wait 30 s.
process.env.TIMON_TURN_RETRY_BASE_MS = '20';
process.env.TIMON_TURN_RETRIES = '3';

const { getHost } = await import('./host/index.js');
const { spawnAgent, upsertAgent, turnRetryPending } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { watchMissionComplete, requeueBackendBlockedTasks } = await import('./dispatcher.js');
const { clearBackendCooldown } = await import('./backend-fallback.js');
const { resetBreakers } = await import('./backend-breaker.js');
const { invalidateSettingsCache } = await import('./settings.js');
invalidateSettingsCache();

{
  const { mountOfficialProviders, stubCliBinaries, stubCodexSignIn } = await import('../tests/helpers/official-providers.js');
  // A fallback goes only to a CLI that is on this host and signed in: stand-ins, never the machine's own.
  await stubCliBinaries('claude', 'codex');
  await stubCodexSignIn();
  await mountOfficialProviders();
}

type FakeChild = ChildProcessWithoutNullStreams & { killed: boolean; input: string[] };

/** Like a real CLI, the exit arrives on a later tick, never inside `kill()`. */
function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  (child as { pid: number }).pid = process.pid;
  (child as { exitCode: number | null }).exitCode = null;
  (child as { signalCode: NodeJS.Signals | null }).signalCode = null;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.input = [];
  child.stdin.on('data', (data: Buffer) => child.input.push(data.toString()));
  child.kill = ((signal?: NodeJS.Signals | number) => {
    if (child.killed) return false;
    child.killed = true;
    setImmediate(() => {
      (child as { signalCode: NodeJS.Signals | null }).signalCode = typeof signal === 'string' ? signal : 'SIGTERM';
      child.emit('exit', null, signal ?? 'SIGTERM');
      child.emit('close', null, signal ?? 'SIGTERM');
    });
    return true;
  }) as ChildProcessWithoutNullStreams['kill'];
  return child;
}

const host = getHost();
const originalSpawn = host.spawn;
const children: FakeChild[] = [];
host.spawn = (() => {
  const child = fakeChild();
  children.push(child);
  return child;
}) as typeof host.spawn;

const AGENT = 'transient-temoin';
upsertAgent({
  name: AGENT,
  system_prompt: 'witness — does nothing.',
  config: { backend: 'claude', model: 'opus', cwd: tmpdir(), skills: [], mcp_servers: [], memory_scope: 'NONE' },
});

const USAGE = { input_tokens: 10, output_tokens: 0 };
/** What the claude CLI reports once its own 10 retries ran out on a dead endpoint. */
const API_RETRY = {
  type: 'system', subtype: 'api_retry', attempt: 10, max_retries: 10, retry_delay_ms: 5,
  error_status: null, error: 'unknown',
};
const UNREACHABLE = {
  type: 'result', subtype: 'success', is_error: true, num_turns: 1, duration_ms: 60_000, usage: USAGE,
  result: 'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)',
};
/** The issue's stub: HTTP 529 with Anthropic's `overloaded_error`, as the CLI words it. */
const OVERLOADED = {
  type: 'result', subtype: 'success', is_error: true, num_turns: 1, duration_ms: 60_000, usage: USAGE,
  result: 'API Error: 529 Overloaded. This is a server-side issue, usually temporary — try again in a moment.',
};

function emit(child: FakeChild, ...events: unknown[]): void {
  for (const ev of events) child.stdout.write(`${JSON.stringify(ev)}\n`);
}

function reset(): void {
  resetBreakers();
  clearBackendCooldown('claude');
  clearBackendCooldown('codex');
}

/** A task outside any series, on claude, whose own fallback is codex. */
async function spawnTaskMission(): Promise<{ taskId: string; missionId: string; child: FakeChild }> {
  const taskId = randomUUID();
  dbApi.createTask(taskId, 'research — list the files', AGENT, {
    type: 'research', backendOverride: 'claude', modelOverride: 'opus',
    fallbackBackendOverride: 'codex', fallbackModelOverride: 'gpt-5.6-sol',
  });
  const missionId = await spawnAgent(AGENT, `TASK_ID: ${taskId}`, { channel: 'dispatcher', meta: { task_id: taskId } });
  dbApi.assignTaskMission(taskId, missionId);
  const child = children.at(-1)!;
  emit(child, { type: 'system', subtype: 'init', session_id: `${missionId}-session`, tools: [], mcp_servers: [] });
  return { taskId, missionId, child };
}

test('a task whose model answers 529 Overloaded moves to its fallback at once, with no replay', async () => {
  reset();
  const stop = watchMissionComplete();
  try {
    const { taskId, missionId, child } = await spawnTaskMission();
    const written = child.input.length;
    emit(child, { ...API_RETRY, error_status: 529, error: 'overloaded_error' }, OVERLOADED);

    await waitUntil(() => dbApi.getMission(missionId)?.status !== 'running', 'mission finalised');
    assert.equal(turnRetryPending(missionId), false, 'no replay into the full model');
    assert.equal(child.killed, true, 'the idle claude process is ended by us');
    assert.equal(child.input.length, written, 'nothing more is sent to the dead turn');
    const mission = dbApi.getMission(missionId);
    assert.equal(mission?.interrupted_reason, 'overloaded');

    const task = dbApi.getTask(taskId);
    assert.equal(task?.status, 'PENDING');
    assert.equal(task?.backend_override, 'codex', 'the task leaves on its own fallback');
    assert.equal(task?.model_override, 'gpt-5.6-sol');
    // One model is full, not the account.
    assert.equal(dbApi.getBackendCooldown('claude'), undefined);
  } finally {
    stop();
    reset();
  }
});

test('a task whose provider stays unreachable leaves its backend once Timon\'s replays ran out', async () => {
  reset();
  const stop = watchMissionComplete();
  try {
    const { taskId, missionId, child } = await spawnTaskMission();
    emit(child, API_RETRY, UNREACHABLE);
    for (let attempt = 1; attempt <= 3; attempt++) {
      await waitUntil(() => child.input.some((line) => line.includes(`automatic retry ${attempt}/3`)), `replay ${attempt}`);
      emit(child, API_RETRY, UNREACHABLE);
    }

    await waitUntil(() => dbApi.getMission(missionId)?.status !== 'running', 'mission finalised');
    assert.equal(turnRetryPending(missionId), false);
    assert.equal(child.killed, true, 'the idle claude process is not left to the closure question and the reaper');
    assert.equal(dbApi.getMission(missionId)?.interrupted_reason, 'backend_unavailable');
    // One series is enough: it already holds the provider's retries and Timon's.
    const cooldown = dbApi.getBackendCooldown('claude');
    assert.equal(cooldown?.kind, 'unavailable', 'the dead backend stays sidelined after the failed result');

    await waitUntil(() => dbApi.getTask(taskId)?.status === 'BLOCKED', 'task waiting for its fallback');
    assert.equal(dbApi.getTask(taskId)?.interrupted_reason, 'backend_unavailable');
    // Past the requeue backoff, the task leaves on its fallback: claude is still sidelined.
    assert.equal(requeueBackendBlockedTasks(Date.now() + 10 * 60_000), 1);
    assert.equal(dbApi.getTask(taskId)?.status, 'PENDING');
  } finally {
    stop();
    reset();
  }
});

test.after(() => {
  for (const child of children) if (!child.killed) child.kill();
  host.spawn = originalSpawn;
});
