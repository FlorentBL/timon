/**
 * The remote origin of a mission: written by the daemon from the call path
 * alone, never from what a client sends; inherited by what a remote mission
 * starts; its Timon token capped to reading and notifying; and a refused
 * launch never reaches a process, its task going BLOCKED with the cause. Real
 * `spawnAgent`, the official providers mounted, a recording host.
 */
import { createTestAccount } from '../tests/helpers/accounts.js';
import './test-home.js';
import '../tests/helpers/paid-license.js';
import '../tests/helpers/no-load-gate.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const BIN = mkdtempSync(join(tmpdir(), 'timon-remote-bin-'));
writeFileSync(join(BIN, process.platform === 'win32' ? 'claude.cmd' : 'claude'), '', { mode: 0o755 });
process.env.PATH = `${BIN}${delimiter}${process.env.PATH ?? ''}`;
const PROJECT = mkdtempSync(join(tmpdir(), 'timon-remote-project-'));
process.on('exit', () => {
  for (const dir of [BIN, PROJECT]) rmSync(dir, { recursive: true, force: true });
});

const { mountOfficialProviders } = await import('../tests/helpers/official-providers.js');
const { getHost } = await import('./host/index.js');
const { spawnAgent, upsertAgent } = await import('./agent.js');
const { db, dbApi } = await import('./db.js');
const { sendAgentMessage } = await import('./agent-messages.js');
const { startWake } = await import('./wake.js');
const { recordRequestDelivery, requestDeliveryBatch } = await import('./agent-request-replies.js');
const { config, setConfig } = await import('./config/load.js');
const { MissionRemoteExecutionRefusedError } = await import('./resources.js');
const { blockOnRemoteExecutionRefusal } = await import('./dispatcher.js');
const { issueMissionApiToken, hashApiToken } = await import('./users/api-tokens.js');
const {
  REMOTE_ORIGIN_META_KEY, REMOTE_MISSION_TOKEN_PERMISSIONS, capRemoteMissionPermissions, parseRemoteOrigin,
  readStoredRemoteOrigin, remoteOriginOfSourceMeta, sourceMetaWithRemoteOrigin,
} = await import('./remote-origin.js');

const owner = createTestAccount(dbApi, { email: 'remote@example.test', name: 'Owner', passwordHash: 'unused', isSuperadmin: true });
await mountOfficialProviders();
upsertAgent({
  name: 'claude.worker',
  system_prompt: 'worker — does nothing.',
  config: { backend: 'claude', cwd: PROJECT, skills: [], memory_scope: 'NONE', permission_mode: 'default' },
});

type FakeChild = ChildProcessWithoutNullStreams & { killed: boolean };
function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.pid = 4932;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.kill = ((signal?: NodeJS.Signals | number) => {
    child.killed = true;
    child.emit('exit', 0, signal ?? null);
    child.emit('close', 0, signal ?? null);
    return true;
  }) as ChildProcessWithoutNullStreams['kill'];
  return child;
}

type Launched = { spawned: boolean; missionId: string; error?: Error };
async function launch(source: { channel: string; meta?: unknown } | undefined, opts: Parameters<typeof spawnAgent>[3] = {}): Promise<Launched> {
  const host = getHost();
  const original = host.spawn;
  const child = fakeChild();
  const missionId = randomUUID();
  const seen: Launched = { spawned: false, missionId };
  host.spawn = (() => { seen.spawned = true; return child; }) as typeof host.spawn;
  try {
    await spawnAgent('claude.worker', 'ping', source, { missionId, ownerUserId: owner.id, ...opts });
    return seen;
  } catch (error) {
    return { ...seen, error: error as Error };
  } finally {
    host.spawn = original;
    if (!child.killed) child.kill();
  }
}

/** Isolation turned off: a remote mission is refused whatever fence this test machine has. */
async function withIsolationOff<T>(run: () => Promise<T>): Promise<T> {
  const live = config();
  setConfig({ ...live, host: { ...live.host, isolation: { ...live.host.isolation, filesystem: 'off' } } });
  try {
    return await run();
  } finally {
    setConfig(live);
  }
}

const STUDIO = { machine: 'studio-mac' };

test('agent messages inherit the sender lineage and never share a digest with local work', () => {
  const send = (peer: typeof STUDIO | null) => {
    const parent = randomUUID(), sender = randomUUID();
    dbApi.createMission(parent, 'source', 'parent', { channel: 'plugin', meta: sourceMetaWithRemoteOrigin({}, peer) }, owner.id);
    dbApi.createMission(sender, 'source', 'child', undefined, owner.id);
    dbApi.setMissionLineage(sender, { parentMissionId: parent });
    const row = sendAgentMessage({ id: randomUUID(), fromMission: sender, fromAgent: 'source',
      toAgent: 'claude.worker', kind: 'notification', payload: JSON.stringify({ kind: 'mission_complete', remote: { machine: 'forged' } }) });
    dbApi.pickMessage(row.id);
    return dbApi.getMessage(row.id)!;
  };
  const local = send(null), remote = send(STUDIO), other = send({ machine: 'second' });
  assert.deepEqual(requestDeliveryBatch([local, remote, other]), [local]);
  assert.deepEqual(requestDeliveryBatch([remote, local, other]), [remote]);
  assert.equal(local.remote_origin, null);
  assert.deepEqual(readStoredRemoteOrigin(remote.remote_origin), STUDIO);
});

test('a remote request cannot start a local wake process when isolation is off', { timeout: 15000 }, async () => {
  await withIsolationOff(async () => {
    const host = getHost(), original = host.spawn;
    const children: FakeChild[] = [];
    host.spawn = (() => { const child = fakeChild(); children.push(child); return child; }) as typeof host.spawn;
    let stop: (() => void) | undefined;
    try {
      // The recipient already has an idle local conversation eligible for reuse.
      const local = await spawnAgent('claude.worker', 'Local work', undefined, { ownerUserId: owner.id });
      const previous = dbApi.enqueueMessage({ id: randomUUID(), fromMission: local, fromAgent: 'source',
        toAgent: 'claude.worker', kind: 'request', payload: 'Earlier question' });
      dbApi.pickMessage(previous.id);
      recordRequestDelivery(local, dbApi.listEvents(local).find((event) => event.type === 'user')!.id, [previous.id]);
      children[0]!.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'result', subtype: 'success', result: 'Done' }) + '\n'));
      const sender = randomUUID();
      dbApi.createMission(sender, 'source', 'remote', { channel: 'plugin', meta: sourceMetaWithRemoteOrigin({}, STUDIO) }, owner.id);
      const send = (toMission?: string) => sendAgentMessage({ id: randomUUID(), fromMission: sender, fromAgent: 'source',
        toAgent: 'claude.worker', toMission, kind: 'request', payload: 'Check the schedule.' });
      const pinned = send(local);
      const request = send();
      // Simulate a message queued before the migration and drained at boot.
      db.prepare('UPDATE agent_messages SET remote_origin = NULL WHERE id = ?').run(request.id);
      stop = startWake();
      const wake = () => dbApi.listMissions(50, ['claude.worker']).find((m) => m.source_channel === 'wake');
      const deadline = Date.now() + 10000;
      while (!wake() || (children.length === 1 && wake()?.status === 'running')) {
        assert.ok(Date.now() < deadline, 'wake did not finish its launch attempt');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(children.length, 1, 'only the original local process ran');
      assert.equal(dbApi.listEvents(local).filter((event) => event.type === 'user').length, 1);
      assert.equal(dbApi.getMessage(pinned.id)?.status, 'pending');
      assert.deepEqual(dbApi.missionRemoteOrigin(wake()!.id), STUDIO);
      assert.notEqual(dbApi.getMessage(request.id)?.status, 'picked');
      dbApi.expirePendingMessages([request.id, pinned.id]);
    } finally {
      stop?.();
      host.spawn = original;
      for (const child of children) child.kill();
    }
  });
});

test('the origin is checked: one printable line, at most 200 characters', () => {
  assert.deepEqual(parseRemoteOrigin({ machine: '  studio-mac ' }), STUDIO);
  for (const bad of [null, 'studio', {}, { machine: '' }, { machine: 'a\nb' }, { machine: 'x'.repeat(201) }, { machine: 3 }]) {
    assert.equal(parseRemoteOrigin(bad), null, JSON.stringify(bad));
  }
  // A stored mark that cannot be read stays remote: it never turns local.
  assert.deepEqual(readStoredRemoteOrigin('{not json'), { machine: 'unknown machine' });
  assert.deepEqual(readStoredRemoteOrigin(''), { machine: 'unknown machine' });
  assert.deepEqual(remoteOriginOfSourceMeta(JSON.stringify({ [REMOTE_ORIGIN_META_KEY]: 'x' })), { machine: 'unknown machine' });
  assert.equal(readStoredRemoteOrigin(null), null);
});

test('the source meta keeps the caller\'s fields, drops any mark it carried, adds the daemon\'s', () => {
  assert.deepEqual(sourceMetaWithRemoteOrigin({ job: 'j', [REMOTE_ORIGIN_META_KEY]: { machine: 'forged' } }, null), { job: 'j' });
  assert.deepEqual(sourceMetaWithRemoteOrigin({ job: 'j' }, STUDIO), { job: 'j', [REMOTE_ORIGIN_META_KEY]: STUDIO });
  assert.deepEqual(sourceMetaWithRemoteOrigin(undefined, STUDIO), { [REMOTE_ORIGIN_META_KEY]: STUDIO });
  assert.equal(sourceMetaWithRemoteOrigin('x', null), 'x');
});

test('a client cannot write the mark: a route\'s source meta carrying it starts a local mission', async () => {
  const run = await launch({ channel: 'api', meta: { [REMOTE_ORIGIN_META_KEY]: { machine: 'forged' }, note: 'kept' } });
  assert.equal(run.error, undefined);
  assert.ok(run.spawned);
  const row = dbApi.getMission(run.missionId);
  assert.deepEqual(JSON.parse(row?.source_meta ?? '{}'), { note: 'kept' });
  assert.equal(dbApi.missionRemoteOrigin(run.missionId), null);
});

test('a remote mission this machine cannot fence never reaches a process; a local one starts as before', async () => {
  await withIsolationOff(async () => {
    const remote = await launch({ channel: 'plugin:acme-fleet', meta: { job: 'j' } }, { remoteOrigin: STUDIO });
    assert.equal(remote.spawned, false);
    assert.ok(remote.error instanceof MissionRemoteExecutionRefusedError, String(remote.error));
    assert.equal((remote.error as InstanceType<typeof MissionRemoteExecutionRefusedError>).reason, 'off');
    assert.deepEqual(dbApi.missionRemoteOrigin(remote.missionId), STUDIO);

    const local = await launch({ channel: 'api' });
    assert.equal(local.error, undefined);
    assert.ok(local.spawned);
  });
});

test('what a remote mission starts is remote: a child, a fork, its task and the chain after it', async () => {
  await withIsolationOff(async () => {
    const parent = await launch({ channel: 'plugin:acme-fleet' }, { remoteOrigin: STUDIO });
    // A child named through the spawn options inherits before its first launch.
    const child = await launch({ channel: 'agent' }, { parentMissionId: parent.missionId });
    assert.equal(child.spawned, false);
    assert.ok(child.error instanceof MissionRemoteExecutionRefusedError);
    // A child named only in its source meta (the HTTP route's lineage) reads as remote too.
    const viaMeta = randomUUID();
    dbApi.createMission(viaMeta, 'claude.worker', 'x', { channel: 'agent', meta: { parent_mission_id: parent.missionId } }, owner.id);
    assert.deepEqual(dbApi.missionRemoteOrigin(viaMeta), STUDIO);
    const forked = randomUUID();
    dbApi.createMission(forked, 'claude.worker', 'x', { channel: 'fork' }, owner.id);
    dbApi.setForkedFrom(forked, parent.missionId);
    assert.deepEqual(dbApi.missionRemoteOrigin(forked), STUDIO);
  });

  const taskId = randomUUID();
  dbApi.createTask(taskId, 'placed', 'claude.worker', { type: 'code' });
  dbApi.setTaskRemoteOrigin(taskId, STUDIO);
  dbApi.setTaskRemoteOrigin(taskId, { machine: 'other' });
  const review = randomUUID();
  dbApi.createTask(review, 'review', 'claude.worker', { type: 'review', parentTaskId: taskId });
  // The dispatcher's mission names its task in the source meta before the row links it.
  for (const id of [taskId, review]) {
    const mission = randomUUID();
    dbApi.createMission(mission, 'claude.worker', 'x', { channel: 'task', meta: { task_id: id } }, owner.id);
    assert.deepEqual(dbApi.missionRemoteOrigin(mission), STUDIO, 'never cleared nor replaced');
  }
  const local = randomUUID();
  dbApi.createTask(local, 'local', 'claude.worker', { type: 'code' });
  const localMission = randomUUID();
  dbApi.createMission(localMission, 'claude.worker', 'x', { channel: 'task', meta: { task_id: local } }, owner.id);
  assert.equal(dbApi.missionRemoteOrigin(localMission), null);
});

test('a remote mission\'s token reads and notifies, its owner a superadmin notwithstanding', () => {
  const remote = randomUUID();
  dbApi.createMission(remote, 'claude.worker', 'x', { channel: 'plugin:acme-fleet', meta: { [REMOTE_ORIGIN_META_KEY]: STUDIO } }, owner.id);
  const local = randomUUID();
  dbApi.createMission(local, 'claude.worker', 'x', { channel: 'api' }, owner.id);
  const remoteLive = dbApi.getLiveApiToken(hashApiToken(issueMissionApiToken(remote)));
  const localLive = dbApi.getLiveApiToken(hashApiToken(issueMissionApiToken(local)));
  assert.ok(remoteLive && localLive);
  assert.equal(remoteLive.isSuperadmin, false);
  for (const permission of remoteLive.permissions ?? []) assert.ok(REMOTE_MISSION_TOKEN_PERMISSIONS.includes(permission), permission);
  for (const refused of ['kanban:write', 'agents:manage', 'triggers:manage', 'mcp:manage', 'skills:manage', 'secrets:create', 'missions:spawn']) {
    assert.equal(remoteLive.permissions?.includes(refused), false, refused);
  }
  assert.ok((localLive.permissions ?? []).includes('kanban:write'), 'a local mission keeps its cap');
  assert.deepEqual(capRemoteMissionPermissions(['*']), [...REMOTE_MISSION_TOKEN_PERMISSIONS]);
  assert.deepEqual(capRemoteMissionPermissions(undefined), []);
});

test('a placed task the launch refuses goes BLOCKED with the cause, for a person to read', () => {
  const taskId = randomUUID();
  dbApi.createTask(taskId, 'placed', 'claude.worker', { type: 'chore' });
  const task = dbApi.getTask(taskId)!;
  blockOnRemoteExecutionRefusal(task, new MissionRemoteExecutionRefusedError('windows', 'Windows has no mission fence.', 'studio-mac'));
  const after = dbApi.getTask(taskId)!;
  assert.equal(after.status, 'BLOCKED');
  assert.match(after.blocked_reason ?? '', /another machine \(studio-mac\)/);
  assert.deepEqual(JSON.parse(after.blocked_reason_code ?? '{}'), { code: 'task_remote_execution_refused', params: { reason: 'windows', machine: 'studio-mac' } });
});
