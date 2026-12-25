/**
 * A pipeline step's runner through a real dispatcher tick: the launch
 * resolves the runner ONCE from the definition it validates and freezes, and
 * every git decision of that launch (the base check, the worktree, the
 * shared-checkout guard) works in that runner's repository, even when the
 * pipeline is edited while the launch awaits git.
 *
 * Real dispatcher tick, fake agent CLI (it never ends its turn), real git,
 * throwaway TIMON_HOME.
 *
 * `npm test -- src/dispatcher-step-runner.test.ts`
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import '../tests/helpers/no-load-gate.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
process.env.TIMON_MAX_PARALLEL = '4';
process.env.TIMON_DAY_MAX_PARALLEL = '4';

const { getHost } = await import('./host/index.js');
await import('../tests/helpers/claude-provider.js');
const { upsertAgent, killAgent } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { startDispatcher } = await import('./dispatcher.js');
const { createKanbanPipeline, getKanbanPipeline, updateKanbanPipeline } = await import('./kanban-pipelines.js');
const { forceRemoveTestWorktree } = await import('./worktree-fixture.js');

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
const originalExecAsync = host.execAsync;
// Git runs for real (the worktree is cut with a spawn); anything else is the
// agent's CLI, which never ends its turn.
host.spawn = ((command: string, ...rest: unknown[]) => (command === 'git'
  ? (originalSpawn as (...a: unknown[]) => unknown).call(host, command, ...rest)
  : busyChild())) as typeof host.spawn;

const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 8_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await settle(20);
}

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-dispatch-runner-')));
function repo(name: string): string {
  const path = join(scratch, name);
  execFileSync('git', ['init', '-q', '-b', 'main', path]);
  const git = (...args: string[]) => execFileSync('git', ['-C', path, ...args], { stdio: 'pipe' });
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  writeFileSync(join(path, 'README.md'), name);
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  return path;
}
const commonDir = (cwd: string) => realpathSync.native(execFileSync(
  'git', ['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' },
).trim());

const projectRepo = repo('project');
const otherRepo = repo('other');
function agent(name: string, config: Record<string, unknown>): void {
  upsertAgent({
    name, system_prompt: 'witness — does nothing.',
    config: { backend: 'claude', model: 'opus', skills: [], mcp_servers: [], memory_scope: 'NONE', ...config },
  });
}
dbApi.upsertProject('drun', { cwd: projectRepo });
dbApi.upsertProject('drunother', { cwd: otherRepo });
agent('drun.launcher', { project: 'drun', cwd: projectRepo });
agent('drun.coder-a', { project: 'drun', cwd: projectRepo });
agent('drun.coder-b', { project: 'drunother', cwd: otherRepo });

const worktrees: string[] = [];
after(async () => {
  host.spawn = originalSpawn;
  host.execAsync = originalExecAsync;
  for (const t of dbApi.listTasks()) {
    if (t.mission_id) killAgent(t.mission_id, { source: 'test' });
    if (t.worktree_path && existsSync(t.worktree_path) && t.branch_name) {
      await forceRemoveTestWorktree({ taskId: t.id, path: t.worktree_path, branch: t.branch_name, base: t.base_branch ?? 'main', sourceRepo: projectRepo });
    }
  }
  for (const w of worktrees) if (existsSync(w)) rmSync(w, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

/** The folders a git call works in: its `-C` argument, else its cwd. */
function gitPlace(args: readonly string[], opts: { cwd?: string } | undefined): string | null {
  const at = args.indexOf('-C');
  if (at >= 0 && args[at + 1]) return resolve(args[at + 1]!);
  return opts?.cwd ? resolve(opts.cwd) : null;
}

test('an edit of the pipeline during the launch moves neither the base check nor the worktree off the validated runner', async () => {
  const codeStep = (runner: string) => [{ id: 'code', kind: 'code', role: 'code', agent: runner, terminal: true }];
  const def = createKanbanPipeline({ id: 'drun-edit', name: 'drun-edit', steps: codeStep('drun.coder-a') }, null, { checkModels: () => [] }).definition;
  const id = randomUUID();
  dbApi.createTask(id, 'part', 'drun.launcher', { type: 'code', pipeline: def.id, project: 'drun' });

  // The first git read of the launch (the base check asks whether the
  // runner's folder is a repository) lands the edit: the code step now names
  // an agent of another project, in another repository.
  let edited = false;
  const afterEdit: string[] = [];
  // No pass starts after the edit: a new one would read the edited pipeline
  // and block the task at its routing, which is not this test's case. The
  // pass that is launching it goes on.
  let stopTicks = (): void => {};
  host.execAsync = (async (name: string, args: string[], opts?: { cwd?: string }) => {
    if (name === 'git') {
      if (!edited && args.includes('--is-inside-work-tree')) {
        stopTicks();
        updateKanbanPipeline(def.id, { steps: codeStep('drun.coder-b') }, null, { checkModels: () => [] });
        edited = true;
      } else if (edited) {
        const place = gitPlace(args, opts);
        if (place) afterEdit.push(place);
      }
    }
    return originalExecAsync.call(host, name, args, opts as never);
  }) as typeof host.execAsync;

  const stop = startDispatcher(40);
  stopTicks = stop;
  try {
    // Cutting a worktree takes a few seconds on a loaded machine. The task is
    // claimed before its mission exists: wait for the mission, or a refusal.
    await until(() => {
      const t = dbApi.getTask(id);
      return t?.status === 'BLOCKED' || !!(t?.mission_id && dbApi.getMission(t.mission_id));
    }, 60_000);
  } finally {
    stop();
    host.execAsync = originalExecAsync;
  }
  assert.ok(edited, 'the pipeline was edited mid-launch');
  assert.equal(
    getKanbanPipeline(def.id, null)?.definition.steps[0]?.agent,
    'drun.coder-b',
    'the stored pipeline names the new runner',
  );
  const task = dbApi.getTask(id)!;
  assert.equal(task.status, 'IN_PROGRESS', task.blocked_reason ?? '');
  assert.equal(dbApi.getMission(task.mission_id!)?.agent_name, 'drun.coder-a', 'the mission runs on the validated runner');
  const chain = dbApi.chainDefinitionOf(task);
  assert.equal(chain.source, 'frozen');
  assert.equal(chain.source === 'frozen' ? chain.definition.steps[0]!.agent : null, 'drun.coder-a', 'the frozen copy is the validated one');
  assert.ok(task.worktree_path, 'a worktree was prepared');
  worktrees.push(task.worktree_path);
  assert.equal(commonDir(task.worktree_path), commonDir(projectRepo), 'cut from the validated runner\'s repository');
  assert.ok(afterEdit.length > 0, 'the launch read git after the edit');
  const other = realpathSync.native(otherRepo);
  assert.deepEqual(afterEdit.filter((p) => p.startsWith(other)), [], 'no git call of the launch went to the new runner\'s repository');
});
