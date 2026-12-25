/**
 * Full-text snapshots of the first message the dispatcher sends to a task's
 * mission, as assembled at launch: `TASK_ID`, the brief, the attachments, then
 * `pipelineDirective` + `worktreeDirective`, with the place (`sourceRepo`, the
 * branch the main checkout stands on) the dispatcher reads itself.
 * `kanban-chain-briefs.test.ts` pins each piece on its own; only this suite
 * proves how the pieces are put together, and the notes the worktree refresh
 * adds before an iteration starts.
 *
 * Pinned:
 *   - a `full` code task on its fresh worktree;
 *   - a `code-self` code task (the checkout stands on the base);
 *   - a review, on the worktree of the code task it reviews;
 *   - a chained merge, on its own `timon/merge/<id>` worktree;
 *   - a code iteration whose worktree was brought up to date (the note), left
 *     with open conflicts (the conflict section) or not refreshed at all (the
 *     failure section, git's own words replaced by a placeholder).
 *
 * Real dispatcher tick, real git repositories, fake host (a CLI that never
 * ends its turn), throwaway TIMON_HOME. The prompt is read back from the
 * mission's first `user` event. Regenerate the fixtures with
 * `TIMON_UPDATE_SNAPSHOTS=1 npm test -- src/kanban-dispatch-briefs.test.ts`.
 *
 * `npm test -- src/kanban-dispatch-briefs.test.ts`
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
// Every task of the suite starts in the same tick: no parallelism or live
// mission cap may hold one back, day or night profile.
process.env.TIMON_MAX_PARALLEL = '12';
process.env.TIMON_DAY_MAX_PARALLEL = '12';
process.env.TIMON_MAX_LIVE_MISSIONS = '12';
process.env.TIMON_DAY_MAX_LIVE_MISSIONS = '12';

const { getHost } = await import('./host/index.js');
await import('../tests/helpers/claude-provider.js');
const { upsertAgent, killAgent } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { startDispatcher } = await import('./dispatcher.js');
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
// Only the agent CLI is faked: the daemon's own git calls (worktree creation,
// refresh) go through the same host and must really run.
host.spawn = ((name: string, args: string[], opts?: Parameters<typeof originalSpawn>[2]) =>
  /^git(\.exe)?$/i.test(basename(name)) ? originalSpawn.call(host, name, args, opts) : busyChild()) as typeof host.spawn;
after(() => { host.spawn = originalSpawn; });

const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Fixed task ids: the snapshots name them by a label. */
const ID = {
  codeFull: '00000000-0000-4000-8000-000000000101',
  codeSelf: '00000000-0000-4000-8000-000000000102',
  reviewed: '00000000-0000-4000-8000-000000000103',
  review: '00000000-0000-4000-8000-000000000104',
  merge: '00000000-0000-4000-8000-000000000105',
  refreshed: '00000000-0000-4000-8000-000000000106',
  conflicted: '00000000-0000-4000-8000-000000000107',
  stale: '00000000-0000-4000-8000-000000000108',
};

/**
 * One repository per agent, so no lock or shared worktree couples two cases:
 * `main` with `a.txt`. The local identity lets the daemon's own refresh merge
 * commit on a machine with no global git identity.
 */
function repo(label: string): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), `timon-dispatch-${label}-`)));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Fixture');
  git(dir, 'config', 'user.email', 'fixture@example.invalid');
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

/** A worktree of `source` on branch `branch`, one commit on `file` ahead of `main`. */
function iterationWorktree(source: string, branch: string, file: string): string {
  const wt = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-dispatch-wt-'))), 'wt');
  git(source, 'worktree', 'add', '-q', '-b', branch, wt, 'main');
  writeFileSync(join(wt, file), 'branch work\n');
  git(wt, 'add', '-A');
  git(wt, 'commit', '-qm', `work on ${file}`);
  return wt;
}

/** `main` of `source` moves on: one commit writing `file`. */
function advanceMain(source: string, file: string): void {
  git(source, 'checkout', '-q', 'main');
  writeFileSync(join(source, file), 'main moved\n');
  git(source, 'add', '-A');
  git(source, 'commit', '-qm', `main: ${file}`);
}

/** The first message the mission of `taskId` received. */
function firstPrompt(taskId: string): string {
  const missionId = dbApi.getTask(taskId)?.mission_id;
  assert.ok(missionId, `task ${taskId} has a mission`);
  const event = dbApi.listEvents(missionId).find((e) => e.type === 'user');
  assert.ok(event, `mission of ${taskId} logged its first message`);
  const payload = JSON.parse(event.payload) as { message: { content: unknown } };
  assert.equal(typeof payload.message.content, 'string');
  return payload.message.content as string;
}

const repos = {
  full: repo('full'),
  self: repo('self'),
  review: repo('review'),
  merge: repo('merge'),
  refreshed: repo('refreshed'),
  conflicted: repo('conflicted'),
  stale: repo('stale'),
};
agent('disp.coder-full', repos.full, 'coder');
agent('disp.coder-self', repos.self, 'coder');
agent('disp.coder-review', repos.review, 'coder');
agent('disp.reviewer', repos.review, 'reviewer');
agent('disp.merger', repos.merge, 'merger');
agent('disp.coder-refreshed', repos.refreshed, 'coder');
agent('disp.coder-conflicted', repos.conflicted, 'coder');
agent('disp.coder-stale', repos.stale, 'coder');

// A `full` code task and a `code-self` one, both on a fresh worktree.
dbApi.createTask(ID.codeFull, 'Add the exporter', 'disp.coder-full', {
  type: 'code', description: 'Add a CSV exporter.', pipeline: 'full', baseBranch: 'main',
});
dbApi.createTask(ID.codeSelf, 'Quick fix', 'disp.coder-self', {
  type: 'code', description: 'Fix the typo.', pipeline: 'code-self', baseBranch: 'main',
});

// A review: its code task is DONE on a worktree with one commit.
const reviewedWt = iterationWorktree(repos.review, 'timon/task/reviewed', 'b.txt');
dbApi.createTask(ID.reviewed, 'Build the parser', 'disp.coder-review', { type: 'code', baseBranch: 'main' });
dbApi.setTaskWorktree(ID.reviewed, reviewedWt, 'timon/task/reviewed', 'main');
dbApi.updateTaskStatus(ID.reviewed, 'DONE', { doneComment: 'parser built' });
dbApi.createTask(ID.review, 'review iter:1 — Build the parser', 'disp.reviewer', {
  type: 'review', deps: [ID.reviewed], description: 'Review the parser.',
});
dbApi.setTaskVerificationMeta(ID.review, 1, ID.reviewed);

// A chained merge: it gets its own worktree on `main`.
dbApi.createTask(ID.merge, 'merge — Ship the exporter', 'disp.merger', {
  type: 'merge', description: 'Integrate the exporter branch.', baseBranch: 'main',
});

// Three iterations whose worktree predates a move of `main`.
const refreshedWt = iterationWorktree(repos.refreshed, 'timon/task/refreshed', 'b.txt');
advanceMain(repos.refreshed, 'c.txt');
// Both sides rewrite `a.txt`: the refresh stops on a conflict.
const conflictedWt = iterationWorktree(repos.conflicted, 'timon/task/conflicted', 'a.txt');
advanceMain(repos.conflicted, 'a.txt');
// `main` adds `c.txt`, which the worktree holds untracked: git refuses to
// overwrite it, with no conflict to list, so the refresh fails.
const staleWt = iterationWorktree(repos.stale, 'timon/task/stale', 'b.txt');
advanceMain(repos.stale, 'c.txt');
writeFileSync(join(staleWt, 'c.txt'), 'untracked\n');
for (const [id, wt, agentName, branch] of [
  [ID.refreshed, refreshedWt, 'disp.coder-refreshed', 'timon/task/refreshed'],
  [ID.conflicted, conflictedWt, 'disp.coder-conflicted', 'timon/task/conflicted'],
  [ID.stale, staleWt, 'disp.coder-stale', 'timon/task/stale'],
] as const) {
  dbApi.createTask(id, 'Build the parser [iter:2]', agentName, {
    type: 'code', description: 'Address the review.', pipeline: 'full', baseBranch: 'main',
  });
  dbApi.setTaskWorktree(id, wt, branch, 'main');
}

const ALL = Object.values(ID).filter((id) => id !== ID.reviewed);
// One pass only: a second tick overlapping the first one (git work is slow)
// would race it on the same worktrees.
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

const idSwaps: Swap[] = Object.entries(ID).map(([label, id]) => [id, `<${label}>`] as Swap);

/** The prompt of `taskId`, its machine paths swapped for placeholders. */
function promptOf(taskId: string, extra: Swap[] = []): string {
  const task = dbApi.getTask(taskId)!;
  return normalize(firstPrompt(taskId), [
    ...idSwaps,
    ...(task.worktree_path ? [[task.worktree_path, '<worktree>'] as Swap] : []),
    ...Object.entries(repos).map(([label, dir]) => [dir, `<repo-${label}>`] as Swap),
    ...extra,
  ]);
}

test('dispatched prompt: full code task on its fresh worktree', () => {
  assert.equal(dbApi.getTask(ID.codeFull)?.branch_name, `timon/task/${ID.codeFull}`);
  matchSnapshot('dispatch-code-full', promptOf(ID.codeFull));
});

test('dispatched prompt: code-self code task, the checkout standing on its base', () => {
  matchSnapshot('dispatch-code-self', promptOf(ID.codeSelf));
});

test('dispatched prompt: review on the worktree of the code task it reviews', () => {
  assert.equal(dbApi.getTask(ID.review)?.worktree_path, reviewedWt, 'the review inherits the coder worktree');
  matchSnapshot('dispatch-review', promptOf(ID.review));
});

test('dispatched prompt: chained merge on its own merge worktree', () => {
  assert.equal(dbApi.getTask(ID.merge)?.branch_name, `timon/merge/${ID.merge}`);
  matchSnapshot('dispatch-merge', promptOf(ID.merge));
});

test('dispatched prompt: iteration whose worktree was brought up to date', () => {
  assert.equal(git(refreshedWt, 'merge-base', '--is-ancestor', 'main', 'HEAD'), '', 'the refresh merged main');
  matchSnapshot('dispatch-refresh-merged', promptOf(ID.refreshed));
});

test('dispatched prompt: iteration left with open conflicts by the refresh', () => {
  assert.match(git(conflictedWt, 'diff', '--name-only', '--diff-filter=U'), /^a\.txt$/);
  matchSnapshot('dispatch-refresh-conflict', promptOf(ID.conflicted));
});

test('dispatched prompt: iteration whose refresh failed, git output replaced', () => {
  const text = promptOf(ID.stale);
  // git words its refusal differently from one version to the next: only the
  // daemon's text around it is pinned.
  const reason = /```text\n([\s\S]*?)\n```/.exec(text);
  assert.ok(reason, 'the failure section quotes git');
  assert.match(reason[1]!, /c\.txt/, 'git names the file it would overwrite');
  matchSnapshot('dispatch-refresh-failed', text.replace(reason[0], '```text\n<git output>\n```'));
});
