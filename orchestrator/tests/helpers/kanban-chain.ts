/**
 * Shared fixtures of the Kanban chain safety net (snapshots, end-to-end
 * scenarios, rule pins): a throwaway git repository whose commits are
 * byte-identical on every machine, and small readers of the chain.
 *
 * Import it AFTER `./test-home.js`: it loads `db.ts`, which opens SQLite under
 * `TIMON_HOME` when the module loads. It loads `./isolated-git.js` too; a suite
 * whose daemon code runs git before this module loads imports that one itself.
 */
import './isolated-git.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dbApi, type TaskRow } from '../../src/db.js';
import { agentDir } from '../../src/paths.js';
import { taskDepsGate } from '../../src/task-deps-gate.js';

/** Expected texts of the brief snapshots, next to the suites that read them. */
const SNAPSHOT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', '__fixtures__', 'kanban-briefs');
const UPDATE_SNAPSHOTS = process.env.TIMON_UPDATE_SNAPSHOTS === '1';

export type Swap = [from: string, to: string];

/** Replaces every `from` by its placeholder, longest first: a path is never cut by one of its prefixes. */
export function normalize(text: string, swaps: Swap[]): string {
  let out = text;
  for (const [from, to] of [...swaps].sort((a, b) => b[0].length - a[0].length)) {
    if (from) out = out.split(from).join(to);
  }
  return out;
}

/**
 * Compares `actual` with `__fixtures__/kanban-briefs/<name>.txt`, or writes it
 * when `TIMON_UPDATE_SNAPSHOTS=1`: the diff of the fixture is what a reviewer reads.
 */
export function matchSnapshot(name: string, actual: string): void {
  const file = join(SNAPSHOT_DIR, `${name}.txt`);
  if (UPDATE_SNAPSHOTS) {
    mkdirSync(SNAPSHOT_DIR, { recursive: true });
    writeFileSync(file, actual);
    return;
  }
  assert.ok(existsSync(file), `missing snapshot ${name}.txt — run with TIMON_UPDATE_SNAPSHOTS=1 once`);
  // A Windows checkout may turn the fixture's line endings into CRLF.
  const expected = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(actual, expected, `snapshot ${name} changed`);
}

/** Fixed identity and dates: the same tree gives the same shas everywhere. */
const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
};

export function git(repo: string, ...args: string[]): string {
  return execFileSync('git', ['-C', repo, '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], {
    stdio: 'pipe',
    encoding: 'utf8',
    env: { ...process.env, ...GIT_ENV },
  }).trim();
}

export type FixtureRepo = {
  /** Canonical path of the repository (it doubles as the task's worktree). */
  repo: string;
  /** Full sha of `main` before the branch, and of the branch's own commit. */
  baseSha: string;
  headSha: string;
};

/**
 * `main` with one commit, branch `feat` with one more commit on `a.txt`.
 * `integrated`: the coder already fast-forwarded `main` onto `feat` and the
 * checkout stands on `main`, so `git diff main...HEAD` is empty.
 */
export function fixtureRepo(opts: { integrated?: boolean } = {}): FixtureRepo {
  const repo = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-kanban-chain-repo-')));
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), 'base\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'base');
  const baseSha = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-qb', 'feat');
  writeFileSync(join(repo, 'a.txt'), 'work\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'work on a');
  const headSha = git(repo, 'rev-parse', 'HEAD');
  if (opts.integrated) {
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'merge', '-q', '--ff-only', 'feat');
  }
  return { repo, baseSha, headSha };
}

/** A minimal agent on disk: role and project are what the chain reads. */
export function mkAgent(name: string, cwd: string, role: string, project: string | null): void {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify({ cwd, role, ...(project ? { project } : {}) }));
  writeFileSync(join(agentDir(name), 'system-prompt.md'), 'Fixture agent.');
}

export function depsOf(task: TaskRow): string[] {
  try { return JSON.parse(task.deps) as string[]; } catch { return []; }
}

/**
 * What the scenarios ask of every task they close as an agent: had the
 * dispatcher been running, it would have started it. A step the daemon
 * created that its own dependency gate holds is a chain waiting for itself,
 * which a test closing its task straight away never sees.
 *
 * Not asked of a task no chain created (a root, a task made by hand): a
 * scenario may close those in any order. A person's step never comes here:
 * no dispatcher starts it, its assignee answers a form.
 */
export function assertCanStart(taskId: string): void {
  const task = dbApi.getTask(taskId);
  assert.ok(task, `task ${taskId} exists`);
  if (!task.chain_step_id && !task.parent_task_id) return;
  assert.deepEqual(taskDepsGate(task), { ok: true }, `the dispatcher starts ${task.type} ${task.chain_step_id ?? ''} before it closes`);
}

/** Tasks of `type` that depend on `taskId`. */
export function childrenOf(taskId: string, type: TaskRow['type']): TaskRow[] {
  return dbApi.listTasks().filter((t) => t.type === type && depsOf(t).includes(taskId));
}
