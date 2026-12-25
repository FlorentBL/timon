/**
 * The first message the dispatcher sends to the mission of a user pipeline
 * step: what the previous step handed over follows the brief as data, the
 * step's instructions sit between it and the closing rules,
 * the closing rules are read from the step's contract, and the workspace rules
 * follow unchanged. A built-in step's prompt never carries any of it (its
 * snapshots are `kanban-dispatch-briefs.test.ts`, unchanged).
 *
 * Real dispatcher tick, real git repositories, fake host (a CLI that never
 * ends its turn), throwaway TIMON_HOME. Regenerate the fixtures with
 * `TIMON_UPDATE_SNAPSHOTS=1 npm test -- src/kanban-user-pipeline-dispatch.test.ts`.
 */
import './test-home.js';
import '../tests/helpers/isolated-git.js';
import '../tests/helpers/paid-license.js';
import '../tests/helpers/no-load-gate.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
process.env.TIMON_MAX_PARALLEL = '12';
process.env.TIMON_DAY_MAX_PARALLEL = '12';
process.env.TIMON_MAX_LIVE_MISSIONS = '12';
process.env.TIMON_DAY_MAX_LIVE_MISSIONS = '12';

const { getHost } = await import('./host/index.js');
await import('../tests/helpers/claude-provider.js');
const { upsertAgent, killAgent } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { startDispatcher } = await import('./dispatcher.js');
const { createKanbanPipeline } = await import('./kanban-pipelines.js');
const { git, matchSnapshot, normalize } = await import('../tests/helpers/kanban-chain.js');
type Swap = import('../tests/helpers/kanban-chain.js').Swap;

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
host.spawn = ((name: string, args: string[], opts?: Parameters<typeof originalSpawn>[2]) =>
  /^git(\.exe)?$/i.test(basename(name)) ? originalSpawn.call(host, name, args, opts) : busyChild()) as typeof host.spawn;
after(() => { host.spawn = originalSpawn; });

const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const ID = {
  code: '00000000-0000-4000-8000-000000000201',
  reviewed: '00000000-0000-4000-8000-000000000202',
  review: '00000000-0000-4000-8000-000000000203',
};

function repo(label: string): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), `timon-user-dispatch-${label}-`)));
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'base\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'base');
  return dir;
}

function agent(name: string, cwd: string, role: string): void {
  upsertAgent({
    name,
    system_prompt: 'witness — does nothing.',
    config: { backend: 'claude', model: 'opus', cwd, role, skills: [], mcp_servers: [], memory_scope: 'NONE' },
  });
}

const repos = { code: repo('code'), review: repo('review') };
agent('ud.coder', repos.code, 'coder');
agent('ud.coder-review', repos.review, 'coder');
agent('ud.reviewer', repos.review, 'reviewer');

// A user pipeline with instructions on both agent steps and a contract of its own.
const flow = createKanbanPipeline({
  id: 'ui-flow',
  name: 'UI change',
  steps: [
    {
      id: 'build', kind: 'code', role: 'code', on: { pass: 'check' },
      instructions: 'Attach a screenshot of every screen you change, light and dark.',
      output: { summary: { type: 'markdown', required: false }, screenshots: { type: 'file_list' } },
    },
    {
      id: 'check', kind: 'review', role: 'review', maxIterations: 2, terminal: true,
      instructions: 'Look at the screenshots before the diff.',
      output: { decision: { type: 'enum', values: ['approve', 'reject'] }, notes: { type: 'markdown', required: false } },
      proof: [{ id: 'review_verdict', field: 'decision', equals: 'approve' }],
      on: { fail: 'build' },
    },
  ],
}, null, { checkModels: () => [] }).definition;

// The root code task of a user chain, about to start (no frozen copy yet).
dbApi.createTask(ID.code, 'Restyle the settings page', 'ud.coder', {
  type: 'code', description: 'Make the settings page match the new design.', pipeline: flow.id, baseBranch: 'main',
});

// A review of a user chain: its root started (copy frozen) and is DONE.
const wt = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-user-dispatch-wt-'))), 'wt');
git(repos.review, 'worktree', 'add', '-q', '-b', 'timon/task/reviewed', wt, 'main');
writeFileSync(join(wt, 'b.txt'), 'work\n');
git(wt, 'add', '-A');
git(wt, 'commit', '-qm', 'work on b');
dbApi.createTask(ID.reviewed, 'Restyle the profile page', 'ud.coder-review', { type: 'code', pipeline: flow.id, baseBranch: 'main' });
dbApi.createMission('root-mission', 'ud.coder-review', 'root');
dbApi.assignTaskMission(ID.reviewed, 'root-mission');
dbApi.setTaskWorktree(ID.reviewed, wt, 'timon/task/reviewed', 'main');
dbApi.setTaskStepOutput(ID.reviewed, 'build', { summary: 'Restyled; see ```the shots```.', screenshots: ['shots/profile-light.png', 'shots/profile-dark.png'] });
dbApi.updateTaskStatus(ID.reviewed, 'DONE', { doneComment: 'restyled' });
dbApi.createTask(ID.review, 'review iter:1 — Restyle the profile page', 'ud.reviewer', {
  type: 'review', deps: [ID.reviewed], description: 'Automatic review of the profile page.', parentTaskId: ID.reviewed,
});
dbApi.setTaskVerificationMeta(ID.review, 1, ID.reviewed);

const ALL = [ID.code, ID.review];
const stop = startDispatcher(60_000);
after(() => {
  stop();
  for (const id of ALL) {
    const m = dbApi.getTask(id)?.mission_id;
    if (m) killAgent(m, { source: 'test' });
  }
});
const end = Date.now() + 20_000;
while (ALL.some((id) => !dbApi.getTask(id)?.mission_id) && Date.now() < end) await settle(40);

function firstPrompt(taskId: string): string {
  const missionId = dbApi.getTask(taskId)?.mission_id;
  assert.ok(missionId, `task ${taskId} has a mission`);
  const event = dbApi.listEvents(missionId).find((e) => e.type === 'user');
  assert.ok(event, `mission of ${taskId} logged its first message`);
  return (JSON.parse(event.payload) as { message: { content: string } }).message.content;
}

function promptOf(taskId: string): string {
  const task = dbApi.getTask(taskId)!;
  return normalize(firstPrompt(taskId), [
    ...Object.entries(ID).map(([label, id]) => [id, `<${label}>`] as Swap),
    ...(task.worktree_path ? [[task.worktree_path, '<worktree>'] as Swap] : []),
    ...Object.entries(repos).map(([label, dir]) => [dir, `<repo-${label}>`] as Swap),
  ]);
}

/** Positions of `needles` in `text`, each one present. */
function order(text: string, needles: string[]): number[] {
  return needles.map((n) => {
    const at = text.indexOf(n);
    assert.ok(at >= 0, `prompt contains ${JSON.stringify(n)}`);
    return at;
  });
}

test('a user code step: brief, then its instructions, then its contract, then the workspace rules', () => {
  const text = promptOf(ID.code);
  const at = order(text, [
    'Make the settings page match the new design.',
    'Attach a screenshot of every screen you change, light and dark.',
    'STEP CONTRACT: this task is step `build` (code)',
    '- `screenshots` (file_list): required',
  ]);
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'brief → instructions → closing rules');
  assert.equal(dbApi.getChainPipeline(ID.code)?.pipeline_id, flow.id, 'the root froze its pipeline when it started');
  matchSnapshot('dispatch-user-code', text);
});

test('a user review step: the code step\'s output as data, its own verdict values, never the built-in verdict format', () => {
  const text = promptOf(ID.review);
  const at = order(text, [
    'Automatic review of the profile page.',
    '## Output of the previous step `build`',
    '"shots/profile-dark.png"',
    'Look at the screenshots before the diff.',
    '- `decision` (one of: approve | reject): required; `approve` passes the step',
  ]);
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'brief → previous output → instructions → closing rules');
  assert.ok(text.includes('````json\n'), 'a fence longer than the backticks of the values');
  assert.ok(!text.includes('FIRST LINE MANDATORY'), 'no built-in review format');
  matchSnapshot('dispatch-user-review', text);
});
