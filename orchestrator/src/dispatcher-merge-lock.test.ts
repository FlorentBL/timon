/**
 * DP-02: one `merge` in progress per repository, pinned before the "custom
 * Kanban pipelines" refactor touches the dispatcher.
 *
 * Every merge converges on the same base: two mergers at once in one repo
 * step on each other (2,800 lines erased on 2026-08-20). The dispatcher holds a
 * second merge PENDING (never BLOCKED) while another is IN_PROGRESS on the same
 * repository, keyed by its canonical Git identity (the agent's cwd outside
 * Git), and lets a merge of another repository through.
 *
 * Real dispatcher tick, fake host (a CLI that never ends its turn), throwaway
 * TIMON_HOME.
 *
 * `npm test -- src/dispatcher-merge-lock.test.ts`
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import '../tests/helpers/no-load-gate.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
// Room for the running merge plus two launches, day or night profile: a
// parallelism cap must never be what holds a merge back here.
process.env.TIMON_MAX_PARALLEL = '4';
process.env.TIMON_DAY_MAX_PARALLEL = '4';

const { getHost } = await import('./host/index.js');
await import('../tests/helpers/claude-provider.js');
const { upsertAgent, killAgent } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { mergeLockKey, startDispatcher } = await import('./dispatcher.js');

type FakeChild = ChildProcessWithoutNullStreams;

/** A CLI in its first turn: it never writes a `result`. */
function busyChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  (child as { pid: number }).pid = process.pid;
  (child as { exitCode: number | null }).exitCode = null;
  (child as { signalCode: NodeJS.Signals | null }).signalCode = null;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = ((signal?: NodeJS.Signals | number) => {
    const name = (typeof signal === 'string' ? signal : 'SIGTERM') as NodeJS.Signals;
    setImmediate(() => {
      (child as { signalCode: NodeJS.Signals | null }).signalCode = name;
      child.emit('exit', null, name);
      child.emit('close', null, name);
    });
    return true;
  }) as FakeChild['kill'];
  return child;
}

const host = getHost();
const originalSpawn = host.spawn;
host.spawn = (() => busyChild()) as typeof host.spawn;
after(() => { host.spawn = originalSpawn; });

const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 4_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await settle(20);
}

/** A merger working in `cwd` (a fresh plain folder by default): the lock key is that cwd. */
function merger(name: string, cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-merge-lock-')))): string {
  upsertAgent({
    name,
    system_prompt: 'witness — does nothing.',
    config: { backend: 'claude', model: 'opus', cwd, skills: [], mcp_servers: [], memory_scope: 'NONE' },
  });
  return cwd;
}

function mkMerge(agent: string, title: string): string {
  const id = randomUUID();
  dbApi.createTask(id, title, agent, { type: 'merge' });
  return id;
}

test('DP-02: a second merge on the same repository waits PENDING, even on another agent; a merge of another repository starts', async () => {
  // Three agents: the running merge and the waiting one share repository A
  // under two different names, so a lock keyed by the agent would let the
  // waiting merge through; the third agent works in repository B.
  const repoA = merger('lock.merger-a');
  merger('lock.merger-a2', repoA);
  merger('lock.merger-b');

  // A merge already running on repository A (as if dispatched earlier).
  const running = mkMerge('lock.merger-a', 'merge running on A');
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'lock.merger-a', 'merge running on A', { channel: 'dispatcher' });
  dbApi.assignTaskMission(running, missionId);
  assert.equal(dbApi.getTask(running)?.status, 'IN_PROGRESS');

  const sameRepo = mkMerge('lock.merger-a2', 'second merge on A, another agent');
  const otherRepo = mkMerge('lock.merger-b', 'merge on B');

  const waits: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]): void => {
    const line = args.map(String).join(' ');
    if (line.includes('a merge is already in progress')) waits.push(line);
    log(...args);
  };
  const stop = startDispatcher(40);
  try {
    // The dispatcher reserves a task (IN_PROGRESS) before it creates the
    // mission: wait for the mission, not for the status.
    await until(() => dbApi.getTask(otherRepo)?.mission_id != null);
    await until(() => waits.some((l) => l.includes(sameRepo)));
    await settle(200);
    const launched = dbApi.getTask(otherRepo)!;
    assert.equal(launched.status, 'IN_PROGRESS', 'another repository is not held by the lock');
    assert.ok(launched.mission_id, 'and its merge got a mission');
    assert.equal(dbApi.getMission(launched.mission_id)?.agent_name, 'lock.merger-b');
    assert.equal(dbApi.getTask(sameRepo)?.status, 'PENDING', 'held, not BLOCKED');
    assert.equal(dbApi.getTask(sameRepo)?.mission_id, null, 'no mission launched');
    assert.ok(waits.some((l) => l.includes(sameRepo) && l.includes(repoA)), 'the wait names the repository key');
    assert.ok(!waits.some((l) => l.includes(otherRepo)));

    // The running merge ends (blocked here: a DONE merge needs a proven sha):
    // the lock lifts at the next tick.
    dbApi.updateTaskStatus(running, 'BLOCKED', { blockedReason: 'stopped for the test' });
    await until(() => dbApi.getTask(sameRepo)?.mission_id != null);
    const released = dbApi.getTask(sameRepo)!;
    assert.equal(released.status, 'IN_PROGRESS', 'released once no merge runs on A');
    assert.ok(released.mission_id);
    assert.equal(dbApi.getMission(released.mission_id)?.agent_name, 'lock.merger-a2');
  } finally {
    stop();
    console.log = log;
    for (const t of [running, sameRepo, otherRepo]) {
      const m = dbApi.getTask(t)?.mission_id;
      if (m) killAgent(m, { source: 'test' });
    }
  }
});

test('two cwds of one Git repository (a subfolder, a linked worktree) share one merge lock', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-merge-lock-git-')));
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  writeFileSync(join(root, 'README.md'), 'lock');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  const sub = join(root, 'packages', 'app');
  mkdirSync(sub, { recursive: true });
  const linked = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-merge-lock-wt-'))), 'wt');
  git('worktree', 'add', '-q', '--detach', linked);
  merger('lock.git-root', root);
  merger('lock.git-sub', sub);
  merger('lock.git-linked', linked);

  const running = mkMerge('lock.git-root', 'merge running at the root');
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'lock.git-root', 'merge running at the root', { channel: 'dispatcher' });
  dbApi.assignTaskMission(running, missionId);
  const fromSub = mkMerge('lock.git-sub', 'merge from a subfolder');
  const fromLinked = mkMerge('lock.git-linked', 'merge from a linked worktree');
  const key = mergeLockKey(dbApi.getTask(running)!);
  assert.equal(mergeLockKey(dbApi.getTask(fromSub)!), key);
  assert.equal(mergeLockKey(dbApi.getTask(fromLinked)!), key);

  const waits: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]): void => {
    const line = args.map(String).join(' ');
    if (line.includes('a merge is already in progress')) waits.push(line);
    log(...args);
  };
  const stop = startDispatcher(40);
  try {
    await until(() => waits.some((l) => l.includes(fromSub)) && waits.some((l) => l.includes(fromLinked)));
    await settle(200);
    for (const id of [fromSub, fromLinked]) {
      assert.equal(dbApi.getTask(id)?.status, 'PENDING', 'held behind the merge at the root');
      assert.equal(dbApi.getTask(id)?.mission_id, null);
    }
  } finally {
    stop();
    console.log = log;
    for (const t of [running, fromSub, fromLinked]) {
      const m = dbApi.getTask(t)?.mission_id;
      if (m) killAgent(m, { source: 'test' });
      if (dbApi.getTask(t)?.status !== 'DONE') dbApi.updateTaskStatus(t, 'BLOCKED', { blockedReason: 'end of test' });
    }
  }
});
