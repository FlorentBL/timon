/**
 * A task mission whose turn ends on a quota error leaves IN_PROGRESS at once,
 * exactly once, into the quota wait (BLOCKED, `rate_limit`, its reopening time),
 * keeping its worktree and freeing its process.
 *
 * Night of 20/12: three tasks stayed IN_PROGRESS for minutes after two quota
 * `result` events. A persistent CLI stays alive after a failed turn; nothing
 * ended the mission, so the task waited for the idle reaper, and the exit that
 * reaper caused was itself read as "a pause" (rate limited + non-zero code) and
 * never finished the mission.
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import '../tests/helpers/no-load-gate.js';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { Dialect, NormalizedEvent } from './backends/types.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const { getHost } = await import('./host/index.js');
await import('../tests/helpers/claude-provider.js');
const { witnessCli } = await import('../tests/helpers/witness-cli.js');
const WITNESS_CLI = witnessCli(tmpdir());

const { isRunning, spawnAgent, upsertAgent } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { bus } = await import('./bus.js');
const { watchMissionComplete } = await import('./dispatcher.js');
const { clearBackendCooldown } = await import('./backend-fallback.js');
const { registerDialect, registerProfile } = await import('./backends/registry.js');

const BACKEND = 'quota-turn-end';
const AGENT = 'qt.coder';

const dialect: Dialect = {
  defaultCmd: WITNESS_CLI, persistentProcess: true, finishMissionOnExit: true,
  sessionResumable: true, sessionStore: 'global', permissionModel: 'none', rateLimitReporting: 'structured', hostedConnectors: false,
  async buildSpawn(opts) {
    return { cmd: WITNESS_CLI, args: [], cwd: opts.cfg.cwd, initialStdin: null };
  },
  writeUserInput() {},
  parseLine(line) { return [JSON.parse(line) as NormalizedEvent]; },
  extractSessionId() { return null; },
};
const removals = [
  registerDialect(`${BACKEND}-test`, BACKEND, dialect),
  registerProfile(`${BACKEND}-test`, {
    id: BACKEND, dialect: BACKEND, label: BACKEND, vendor: 'Test', custom: true,
    defaultModel: 'witness', models: [{ slug: 'witness', label: 'Witness' }],
  }),
];
after(() => { for (const remove of removals) remove(); });

upsertAgent({ name: AGENT, system_prompt: 'Test agent.',
  config: { cwd: process.env.TIMON_HOME, backend: BACKEND, skills: [], mcp_servers: [], memory_scope: 'NONE' } });

const children = new Map<string, ChildProcessWithoutNullStreams>();
const kills: string[] = [];
const host = getHost();
const realSpawn = host.spawn;
host.spawn = ((_cmd, _args, options) => {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.pid = 4245;
  const id = String(options?.env?.TIMON_MISSION_ID);
  // A SIGTERM'd CLI exits non-zero: the shape that used to read as a pause.
  child.kill = () => { kills.push(id); child.emit('exit', 143); child.emit('close', 143); return true; };
  children.set(id, child);
  return child;
}) as typeof host.spawn;
after(() => {
  host.spawn = realSpawn;
});

const emit = (missionId: string, event: object): void => {
  children.get(missionId)!.stdout.emit('data', Buffer.from(JSON.stringify(event) + '\n'));
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await sleep(20);
  }
}

const QUOTA_RESULT = { type: 'result', payload: { subtype: 'success', is_error: true, api_error_status: 429, result: 'Usage limit reached' } };

/** A task the way the dispatcher launches it: claimed, on a worktree, its mission spawned and linked. */
async function startTask(): Promise<{ taskId: string; missionId: string; worktree: string }> {
  const taskId = randomUUID();
  const worktree = `${process.env.TIMON_HOME}/wt-${taskId.slice(0, 8)}`;
  dbApi.createTask(taskId, 'quota task', AGENT, { type: 'chore' });
  dbApi.setTaskWorktree(taskId, worktree, `timon/task/${taskId}`, 'main');
  assert.ok(dbApi.claimTaskForDispatch(taskId));
  const missionId = await spawnAgent(AGENT, 'Do the work.', { channel: 'dispatcher', meta: { task_id: taskId } });
  dbApi.assignTaskMission(taskId, missionId);
  dbApi.setMissionLineage(missionId, { taskId });
  return { taskId, missionId, worktree };
}

function watchBlocks(taskId: string): { count: () => number; completes: (missionId: string) => number; turns: (missionId: string) => number; stop: () => void } {
  let blocked = 0;
  const completed = new Map<string, number>();
  const turns = new Map<string, number>();
  const onEvent = (ev: import('./bus.js').BusEvent) => {
    if (ev.kind === 'task_blocked' && ev.taskId === taskId) blocked++;
    if (ev.kind === 'mission_complete') completed.set(ev.missionId, (completed.get(ev.missionId) ?? 0) + 1);
    if (ev.kind === 'turn_complete') turns.set(ev.missionId, (turns.get(ev.missionId) ?? 0) + 1);
  };
  bus.on('event', onEvent);
  return {
    count: () => blocked,
    completes: (id) => completed.get(id) ?? 0,
    turns: (id) => turns.get(id) ?? 0,
    stop: () => bus.off('event', onEvent),
  };
}

function assertQuotaWait(taskId: string, missionId: string, worktree: string, resetsAt: number): void {
  const task = dbApi.getTask(taskId);
  assert.equal(task?.status, 'BLOCKED');
  assert.equal(task?.interrupted_reason, 'rate_limit');
  assert.equal(task?.quota_resets_at, resetsAt, 'the next known resume time is kept');
  assert.equal(task?.worktree_path, worktree, 'the worktree stays with the task');
  assert.equal(dbApi.getMission(missionId)?.status, 'failed');
  assert.equal(isRunning(missionId), false, 'the process is gone: its slot is free');
}

test('two quota results in a row: the task goes to quota wait once, worktree kept, process freed', { timeout: 30000 }, async () => {
  clearBackendCooldown(BACKEND);
  const stop = watchMissionComplete();
  try {
    const { taskId, missionId, worktree } = await startTask();
    const seen = watchBlocks(taskId);
    const resetsAt = Math.floor((Date.now() + 3 * 3600_000) / 1000);
    emit(missionId, { type: 'rate_limit_event', payload: { rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt } } });
    emit(missionId, QUOTA_RESULT);
    emit(missionId, QUOTA_RESULT);
    await until(() => dbApi.getTask(taskId)?.status !== 'IN_PROGRESS', 'the task to leave IN_PROGRESS');
    await sleep(300);
    assertQuotaWait(taskId, missionId, worktree, resetsAt * 1000);
    assert.equal(seen.count(), 1, 'the task leaves IN_PROGRESS exactly once');
    assert.equal(seen.completes(missionId), 1, 'the mission ends exactly once');
    assert.equal(seen.turns(missionId), 1, 'the second result restates the first: no second turn end');
    assert.deepEqual(kills, [missionId], 'one stop signal only');
    seen.stop();
  } finally { stop(); kills.length = 0; }
});

test('a single quota result still leads to the quota wait', { timeout: 30000 }, async () => {
  clearBackendCooldown(BACKEND);
  const stop = watchMissionComplete();
  try {
    const { taskId, missionId, worktree } = await startTask();
    const seen = watchBlocks(taskId);
    const resetsAt = Math.floor((Date.now() + 3 * 3600_000) / 1000);
    emit(missionId, { type: 'rate_limit_event', payload: { rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt } } });
    emit(missionId, QUOTA_RESULT);
    await until(() => dbApi.getTask(taskId)?.status !== 'IN_PROGRESS', 'the task to leave IN_PROGRESS');
    await sleep(300);
    assertQuotaWait(taskId, missionId, worktree, resetsAt * 1000);
    assert.equal(seen.count(), 1);
    assert.equal(seen.completes(missionId), 1);
    seen.stop();
  } finally { stop(); kills.length = 0; }
});

test('a task CLI that exits after the limit event, with no result, is not left paused', { timeout: 30000 }, async () => {
  clearBackendCooldown(BACKEND);
  const stop = watchMissionComplete();
  try {
    const { taskId, missionId, worktree } = await startTask();
    const resetsAt = Math.floor((Date.now() + 3 * 3600_000) / 1000);
    emit(missionId, { type: 'rate_limit_event', payload: { rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt } } });
    children.get(missionId)!.emit('exit', 1);
    children.get(missionId)!.emit('close', 1);
    await until(() => dbApi.getTask(taskId)?.status !== 'IN_PROGRESS', 'the task to leave IN_PROGRESS');
    assertQuotaWait(taskId, missionId, worktree, resetsAt * 1000);
  } finally { stop(); kills.length = 0; }
});

test('a successful result after a queued limit does not end the task', { timeout: 30000 }, async () => {
  clearBackendCooldown(BACKEND);
  const stop = watchMissionComplete();
  try {
    const { taskId, missionId } = await startTask();
    emit(missionId, { type: 'rate_limit_event', payload: { rate_limit_info: { status: 'queued', rateLimitType: 'five_hour' } } });
    emit(missionId, { type: 'result', payload: { subtype: 'success', is_error: false, result: 'done' } });
    await sleep(500);
    assert.equal(dbApi.getTask(taskId)?.status, 'IN_PROGRESS');
    assert.equal(isRunning(missionId), true);
    children.get(missionId)!.emit('exit', 0);
    children.get(missionId)!.emit('close', 0);
  } finally { stop(); kills.length = 0; }
});
