/**
 * A one-shot backend whose process outlives its `result` keeps its returns.
 *
 * Tester incident (Copilot, Windows): `turn_complete` leaves on the `result`
 * line, while the process stays registered until it exits. The wake that
 * followed one second later found no turn in progress, got `turn_in_flight`
 * from `sendToAgent`, then a refused resume ("still alive"), logged "not
 * resumable (no session)" and spawned a rescue `.main` mission that handled
 * the returns outside the pilot's conversation.
 *
 * The pilot here prints `result`, then exits 1.5 s later — past the 1 s wake
 * debounce. Its returns must wait, then land IN the pilot once it has exited.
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

const { isRunning, oneShotStillExiting, spawnAgent, upsertAgent } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { bus } = await import('./bus.js');
const { handleMissionTurnComplete, startWake } = await import('./wake.js');
const { registerDialect, registerProfile } = await import('./backends/registry.js');

const BACKEND = 'oneshot-wake';
const PILOT_AGENT = 'ow.main';
const SESSION = 'pilot-session';

const launches: { message: string; resume: string | null }[] = [];
const dialect: Dialect = {
  defaultCmd: WITNESS_CLI, persistentProcess: false, finishMissionOnExit: false,
  sessionResumable: true, sessionStore: 'per-mission', permissionModel: 'none', rateLimitReporting: 'none', hostedConnectors: false,
  async buildSpawn(opts) {
    launches.push({ message: opts.message, resume: opts.resumeSession });
    return { cmd: WITNESS_CLI, args: [], cwd: opts.cfg.cwd, initialStdin: null };
  },
  writeUserInput() {},
  parseLine(line) { return [JSON.parse(line) as NormalizedEvent]; },
  extractSessionId(event) { return (event.payload as { session_id?: string }).session_id ?? null; },
};
const removals = [
  registerDialect(`${BACKEND}-test`, BACKEND, dialect),
  registerProfile(`${BACKEND}-test`, {
    id: BACKEND, dialect: BACKEND, label: BACKEND, vendor: 'Test', custom: true,
    defaultModel: 'witness', models: [{ slug: 'witness', label: 'Witness' }],
  }),
];
after(() => { for (const remove of removals) remove(); });

upsertAgent({ name: PILOT_AGENT, system_prompt: 'Test agent.',
  config: { cwd: process.env.TIMON_HOME, backend: BACKEND, skills: [], mcp_servers: [], memory_scope: 'NONE' } });
upsertAgent({ name: 'ow.reviewer', system_prompt: 'Test agent.',
  config: { cwd: process.env.TIMON_HOME, backend: 'claude', skills: [], mcp_servers: [], memory_scope: 'NONE' } });

/** One fake child per turn: a one-shot backend spawns a new one every time. */
const children = new Map<string, ChildProcessWithoutNullStreams>();
const host = getHost();
const realSpawn = host.spawn;
host.spawn = ((_cmd, _args, options) => {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.pid = 4244;
  child.kill = () => { child.emit('exit', 0); child.emit('close', 0); return true; };
  children.set(String(options?.env?.TIMON_MISSION_ID), child);
  return child;
}) as typeof host.spawn;
after(() => {
  for (const child of children.values()) child.kill();
  host.spawn = realSpawn;
});

const emit = (missionId: string, event: object): void => {
  children.get(missionId)!.stdout.emit('data', Buffer.from(JSON.stringify(event) + '\n'));
};
const exitClean = (missionId: string): void => {
  const child = children.get(missionId)!;
  child.emit('exit', 0);
  child.emit('close', 0);
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await sleep(20);
  }
}
const deliveredInto = (missionId: string, needle: string): boolean =>
  dbApi.listEvents(missionId).filter((e) => e.type === 'user').some((e) => e.payload.includes(needle));

test('a return waits for a one-shot pilot to exit after its result, then lands in it', { timeout: 30000 }, async () => {
  const pilot = await spawnAgent(PILOT_AGENT, 'Plan the series.');
  emit(pilot, { type: 'system', payload: { subtype: 'init', session_id: SESSION } });
  await until(() => dbApi.getMission(pilot)?.session_id === SESSION, 'the pilot session');

  const taskId = randomUUID();
  dbApi.createTask(taskId, 'review of the series', 'ow.reviewer', { type: 'review', creatorMissionId: pilot });
  const sibling = randomUUID();
  dbApi.createTask(sibling, 'next step of the series', 'ow.reviewer', { type: 'code', creatorMissionId: pilot });
  const taskMission = randomUUID();
  dbApi.createMission(taskMission, 'ow.reviewer', 'review of the series', { channel: 'dispatcher' });
  dbApi.assignTaskMission(taskId, taskMission);
  dbApi.setMissionLineage(taskMission, { parentMissionId: pilot, parentAgent: PILOT_AGENT, taskId });

  const stop = startWake();
  try {
    // The return arrives while the pilot's turn runs: deferred, as before.
    dbApi.updateTaskStatus(taskId, 'DONE', { doneComment: 'verdict: changes_requested\n- missing null check' });
    await sleep(1500);
    assert.ok(!deliveredInto(pilot, 'missing null check'));

    // The turn ends; the process keeps running past the wake debounce.
    emit(pilot, { type: 'result', payload: { subtype: 'success', is_error: false, result: 'Tasks queued.' } });
    await until(() => oneShotStillExiting(pilot), 'the turn to end');
    await sleep(1500);
    assert.equal(dbApi.listMissions(50, [PILOT_AGENT]).length, 1, 'no rescue wake mission while the process exits');
    assert.ok(!deliveredInto(pilot, 'missing null check'), 'nothing is written to a process on its way out');
    assert.equal(launches.length, 1);

    // The close wakes the agent again: the deferred return goes out at once,
    // well before the recurring sweep, by resuming the pilot's own session.
    exitClean(pilot);
    await until(() => deliveredInto(pilot, 'missing null check'), 'the return in the pilot');
    assert.equal(dbApi.listMissions(50, [PILOT_AGENT]).length, 1, 'the pilot is resumed, not replaced');
    assert.equal(launches.length, 2);
    assert.equal(launches[1]!.resume, SESSION, 'resumed in the pilot session');
    assert.match(launches[1]!.message, /missing null check/);
    assert.equal(dbApi.listInbox(PILOT_AGENT, { status: 'pending', limit: 50 }).length, 0, 'nothing left pending');
    assert.equal(dbApi.getTask(sibling)?.creator_mission_id, pilot, 'the series keeps its pilot');

    emit(pilot, { type: 'result', payload: { subtype: 'success', is_error: false, result: 'Handled.' } });
    exitClean(pilot);
    await until(() => !isRunning(pilot), 'the resumed turn to exit');
  } finally {
    stop();
  }
});

test('a repeated child completion delivers its report into the parent exactly once', async () => {
  const pilot = await spawnAgent(PILOT_AGENT, 'Delegate a check.');
  emit(pilot, { type: 'system', payload: { subtype: 'init', session_id: SESSION } });
  emit(pilot, { type: 'result', payload: { subtype: 'success', result: 'Delegated.' } });
  await until(() => oneShotStillExiting(pilot), 'the pilot to finish');
  exitClean(pilot);
  await until(() => !isRunning(pilot), 'the pilot to exit');

  const child = randomUUID();
  dbApi.createMission(child, 'ow.reviewer', 'Check', { channel: 'agent' });
  dbApi.setMissionLineage(child, { parentMissionId: pilot, parentAgent: PILOT_AGENT });
  const report = 'Unique verification report';
  dbApi.insertEvent(child, 'assistant', { message: { role: 'assistant', content: [{ type: 'text', text: report }] } });
  const stop = startWake();
  // The inbox publishes synchronously. Retry while the first enqueue is still on the stack.
  const retry = (event: { kind: string }) => {
    if (event.kind !== 'agent_message') return;
    bus.off('event', retry);
    handleMissionTurnComplete(child);
  };
  bus.on('event', retry);
  try {
    handleMissionTurnComplete(child);
    await until(() => deliveredInto(pilot, report), 'the report in the parent');
    handleMissionTurnComplete(child);
    const messages = dbApi.listInbox(PILOT_AGENT).filter((m) => m.from_mission === child);
    assert.deepEqual(messages.map((m) => [m.to_mission, m.status]), [[pilot, 'picked']]);
    assert.equal(launches.at(-1)!.message.split(report).length - 1, 1);
  } finally {
    bus.off('event', retry);
    stop();
    if (isRunning(pilot)) exitClean(pilot);
  }
});
