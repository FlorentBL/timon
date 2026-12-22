/**
 * The verification chain reads a coder's own commits without blocking the
 * daemon's event loop, and still creates one review only.
 *
 * `branchWork` runs three synchronous git calls. The 120 s catch-up runs it on
 * the event loop for each closed code task whose diff is empty, which froze
 * every API call for ~200 ms per task. `branchWorkAsync` gives the same answer
 * while letting the loop run.
 */
import '../tests/helpers/no-load-gate.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const HOME = mkdtempSync(join(tmpdir(), 'timon-branch-work-test-'));
process.env.TIMON_HOME = HOME;
const { dbApi } = await import('./db.js');
await import('../tests/helpers/claude-provider.js');
const { branchWork, branchWorkAsync } = await import('./code-gate.js');
const { runVerificationChain } = await import('./verification-loop.js');

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

function git(repo: string, ...args: string[]): void {
  execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore', env: GIT_ENV });
}

function commit(repo: string, file: string, text: string): void {
  writeFileSync(join(repo, file), text);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', file);
}

/** A task branch with two own commits around a refresh that merged its base in. */
function mkRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'timon-branch-work-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  commit(repo, 'base.txt', 'base\n');
  git(repo, 'checkout', '-qb', 'feat');
  commit(repo, 'one.txt', 'one\n');
  git(repo, 'checkout', '-q', 'main');
  commit(repo, 'other.txt', 'other task\n');
  git(repo, 'checkout', '-q', 'feat');
  git(repo, 'merge', '-q', '--no-edit', '-m', 'refresh', 'main');
  commit(repo, 'two.txt', 'two\n');
  return repo;
}

test('branchWorkAsync gives the same answer as branchWork', async () => {
  const repo = mkRepo();
  const sync = branchWork(repo, 'feat');
  assert.ok(sync?.start && sync.commits.length === 2, JSON.stringify(sync));
  assert.deepEqual(await branchWorkAsync(repo, 'feat'), sync);
  // Fast-forward refresh: the work starts after it.
  git(repo, 'checkout', '-qb', 'ff', 'main');
  git(repo, 'checkout', '-q', 'main');
  commit(repo, 'later.txt', 'later\n');
  git(repo, 'checkout', '-q', 'ff');
  git(repo, 'merge', '-q', 'main');
  commit(repo, 'three.txt', 'three\n');
  const ff = branchWork(repo, 'ff');
  assert.equal(ff?.commits.length, 1, JSON.stringify(ff));
  assert.deepEqual(await branchWorkAsync(repo, 'ff'), ff);
  // Unknown branch, no branch, missing folder.
  assert.equal(await branchWorkAsync(repo, 'nope'), branchWork(repo, 'nope'));
  assert.equal(await branchWorkAsync(repo, null), null);
  assert.equal(await branchWorkAsync(join(repo, 'gone'), 'feat'), null);
});

test('branchWorkAsync lets the event loop run while git works', async () => {
  const repo = mkRepo();
  let ran = false;
  setImmediate(() => { ran = true; });
  await branchWorkAsync(repo, 'feat');
  assert.equal(ran, true, 'a callback queued before the call ran before its answer');

  ran = false;
  setImmediate(() => { ran = true; });
  await Promise.resolve(branchWork(repo, 'feat'));
  assert.equal(ran, false, 'the synchronous version holds the loop for its whole run');
});

test('a review created while the chain waits on git is not doubled', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'timon-branch-work-review-'));
  git(repo, 'init', '-q', '-b', 'main');
  commit(repo, 'base.txt', 'base\n');
  git(repo, 'checkout', '-qb', 'feat');
  commit(repo, 'work.txt', 'work\n');
  const codeId = randomUUID();
  dbApi.createTask(codeId, 'code sample', 'p.coder', { type: 'code', deps: [], project: 'demo' });
  dbApi.setTaskWorktree(codeId, repo, 'feat', 'main');
  dbApi.updateTaskStatus(codeId, 'DONE', { doneComment: 'done' });

  const chain = runVerificationChain(dbApi.getTask(codeId)!);
  // Another path (live chain or catch-up pass) creates the review while this
  // one is reading the diff.
  dbApi.createTask(randomUUID(), 'review sample', 'p.reviewer', { type: 'review', deps: [codeId], project: 'demo' });
  await chain;

  const reviews = dbApi.listTasks().filter((t) => t.type === 'review' && (JSON.parse(t.deps) as string[]).includes(codeId));
  assert.equal(reviews.length, 1);
});
