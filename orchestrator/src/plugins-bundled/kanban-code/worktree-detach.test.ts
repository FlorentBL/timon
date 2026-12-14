/**
 * TIM-0113 — "Detach the worktree": the folder goes, the branch and its
 * commits stay, and the next worktree of the task reattaches to them. Refused
 * to an anonymous caller, on a running task, and on a dirty worktree without
 * explicit discard.
 */
import '../../test-home.js';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test, after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import express from 'express';
import { db, dbApi } from '../../db.js';
import { createWorktree } from '../../worktree.js';
import { detachTaskWorktree } from '../../worktree-service.js';
import { registerRoutes } from './routes.js';
import { createDaemonAuthMiddleware } from '../http/auth.js';
import { registerRoutes as registerTaskRoutes } from '../kanban/routes.js';

const app = express();
app.use(express.json());
app.use(createDaemonAuthMiddleware({ token: 'detach-test', required: true }));
registerRoutes(app);
registerTaskRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
after(() => server.close());
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

function detach(id: string, authenticated = true, body?: unknown) {
  return fetch(`${base}/api/tasks/${id}/worktree/detach`, {
    method: 'POST',
    headers: {
      ...(authenticated ? { Authorization: 'Bearer detach-test' } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function cli(...args: string[]) {
  const bin = fileURLToPath(new URL('../../../bin/timon', import.meta.url));
  return promisify(execFile)(process.execPath, [bin, ...args], {
    env: { ...process.env, TIMON_API: base, TIMON_API_TOKEN: 'detach-test' },
    timeout: 10_000,
  });
}

const repo = join(process.env.TIMON_HOME!, `repo-${randomUUID()}`);
mkdirSync(repo, { recursive: true });
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
git(repo, 'init', '-q', '-b', 'main');
git(repo, 'config', 'user.email', 't@example.com');
git(repo, 'config', 'user.name', 'T');
writeFileSync(join(repo, 'a'), '1');
git(repo, 'add', 'a');
git(repo, 'commit', '-q', '-m', 'one');

/** A blocked task with a worktree holding one unmerged commit. */
async function taskWithWorktree(review?: string): Promise<{ id: string; path: string; branch: string; commit: string }> {
  const id = randomUUID();
  // An agent that does not exist: the gesture must not need its cwd (TIM-0113).
  dbApi.createTask(id, 'feature', 'no-such-agent', review
    ? { type: 'merge', deps: [review], landing: 'local' }
    : { type: 'code' });
  const info = await createWorktree(id, repo, 'main', review ? `timon/merge/${id}` : undefined);
  dbApi.setTaskWorktree(id, info.path, info.branch, info.base);
  writeFileSync(join(info.path, 'b'), '2');
  git(info.path, 'add', 'b');
  git(info.path, 'commit', '-q', '-m', 'unmerged work');
  db.prepare("UPDATE tasks SET status = 'BLOCKED' WHERE id = ?").run(id);
  return { id, path: info.path, branch: info.branch, commit: git(info.path, 'rev-parse', 'HEAD') };
}

test('an anonymous caller is refused and the worktree stays', async () => {
  const t = await taskWithWorktree();
  assert.equal((await detach(t.id, false)).status, 401);
  assert.equal((await detach(t.id, false, { discard: true })).status, 401);
  assert.ok(existsSync(t.path));
  assert.equal(dbApi.getTask(t.id)?.worktree_path, t.path);
});

test('a running task is refused: its agent works in that folder', async () => {
  const t = await taskWithWorktree();
  db.prepare("UPDATE tasks SET status = 'IN_PROGRESS' WHERE id = ?").run(t.id);
  const response = await detach(t.id);
  assert.equal(response.status, 409);
  assert.equal((await response.json() as { code: string }).code, 'worktree_busy');
  assert.equal((await detach(t.id, true, { discard: true })).status, 409);
  assert.ok(existsSync(t.path));
});

test('a running task sharing the folder protects it even from confirmed discard', async () => {
  const t = await taskWithWorktree();
  const review = randomUUID();
  dbApi.createTask(review, 'review', 'no-such-agent', { type: 'review', deps: [t.id] });
  dbApi.setTaskWorktree(review, t.path, t.branch, 'main');
  dbApi.updateTaskStatus(review, 'IN_PROGRESS');
  writeFileSync(join(t.path, 'dirty'), 'work in progress');

  assert.equal((await detach(t.id)).status, 409);
  assert.equal((await detach(t.id, true, { discard: true })).status, 409);
  assert.ok(existsSync(join(t.path, 'dirty')));
  assert.equal(dbApi.getTask(review)?.worktree_path, t.path);
  assert.equal(dbApi.getTask(t.id)?.worktree_path, t.path);
});

test('a pending task may detach a clean worktree but cannot discard changes', async () => {
  const t = await taskWithWorktree();
  dbApi.updateTaskStatus(t.id, 'PENDING');
  assert.equal((await detach(t.id, true, { discard: true })).status, 409);
  assert.equal((await detach(t.id)).status, 200);
});

test('a concurrent detach or an intervening task launch cannot discard the worktree', async () => {
  const t = await taskWithWorktree();
  const file = join(t.path, 'dirty');
  writeFileSync(file, 'work in progress');
  const task = dbApi.getTask(t.id)!;
  const first = assert.rejects(detachTaskWorktree(task, { discard: true }), /is running in this worktree/);
  const second = assert.rejects(detachTaskWorktree(task, { discard: true }), /already being detached/);
  dbApi.updateTaskStatus(t.id, 'IN_PROGRESS');
  await Promise.all([first, second]);
  assert.ok(existsSync(file));
  assert.equal(dbApi.getTask(t.id)?.worktree_path, t.path);
});

test('a worktree with uncommitted changes is kept', async () => {
  const t = await taskWithWorktree();
  writeFileSync(join(t.path, 'dirty'), 'not committed');
  const response = await detach(t.id);
  assert.equal(response.status, 500);
  assert.ok(existsSync(join(t.path, 'dirty')));
  assert.equal(dbApi.getTask(t.id)?.worktree_path, t.path);
});

test('the folder goes, the branch and its commit stay, and a new worktree reattaches to them', async () => {
  const t = await taskWithWorktree();
  const response = await detach(t.id);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, detached: true });
  assert.equal(existsSync(t.path), false);
  const task = dbApi.getTask(t.id)!;
  assert.equal(task.worktree_path, null);
  assert.equal(task.branch_name, t.branch, 'the branch stays recorded');
  assert.equal(git(repo, 'rev-parse', t.branch), t.commit, 'the unmerged commit is kept');

  const again = await createWorktree(t.id, repo, 'main');
  assert.equal(git(again.path, 'rev-parse', 'HEAD'), t.commit);

  assert.equal((await detach(randomUUID())).status, 404);
});

test('CLI detach ignores generated caches and clears all inactive references to the folder', async () => {
  const t = await taskWithWorktree();
  const review = randomUUID();
  dbApi.createTask(review, 'review', 'no-such-agent', { type: 'review', deps: [t.id] });
  dbApi.setTaskWorktree(review, t.path, t.branch, 'main');
  dbApi.updateTaskStatus(review, 'DONE');
  const cache = join(t.path, 'src', '__pycache__');
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, 'module.pyc'), 'generated');
  mkdirSync(join(t.path, 'node_modules'));
  writeFileSync(join(t.path, 'node_modules', 'dependency.js'), 'generated');
  assert.match((await cli('worktree', 'detach', t.id)).stdout, /detached \(branch kept\)/);
  assert.equal(dbApi.getTask(review)?.worktree_path, null);
  assert.equal(dbApi.getTask(t.id)?.worktree_path, null);
  assert.equal(git(repo, 'rev-parse', t.branch), t.commit);
  assert.equal(existsSync(t.path), false);
});

test('a staged file in a cache directory still protects the worktree', async () => {
  const t = await taskWithWorktree();
  const cache = join(t.path, '.grepai');
  mkdirSync(cache);
  writeFileSync(join(cache, 'config.yaml'), 'settings to commit');
  git(t.path, 'add', '-f', '.grepai');
  await assert.rejects(cli('worktree', 'detach', t.id), /changes never committed/);
  assert.ok(existsSync(join(cache, 'config.yaml')));
  assert.equal(dbApi.getTask(t.id)?.worktree_path, t.path);
});

test('confirmed CLI detach lets a blocked local merge be deleted with its verification chain', async () => {
  const root = randomUUID();
  const review = randomUUID();
  dbApi.createTask(root, 'code', 'no-such-agent', { type: 'code' });
  dbApi.createTask(review, 'review', 'no-such-agent', { type: 'review', deps: [root] });
  dbApi.setTaskVerificationMeta(review, 1, root);
  dbApi.updateTaskStatus(root, 'DONE');
  dbApi.updateTaskStatus(review, 'DONE', { doneComment: 'verdict: pass' });
  const t = await taskWithWorktree(review);
  const untracked = join(t.path, 'notes.txt');
  writeFileSync(untracked, 'uncommitted notes');
  writeFileSync(join(t.path, 'a'), 'uncommitted tracked edit');

  await assert.rejects(cli('task', 'delete', root, '--chain'), new RegExp(`Chain task ${t.id}.*worktree detach ${t.id}`));
  await assert.rejects(cli('worktree', 'detach', t.id), /changes never committed/);
  await assert.rejects(cli('worktree', 'detach', t.id, '--discard'), /Permanently discard all uncommitted changes[\s\S]*rerun with --yes/);
  assert.ok(existsSync(untracked));
  assert.equal(dbApi.getTask(t.id)?.worktree_path, t.path);

  assert.match((await cli('worktree', 'detach', t.id, '--discard', '--yes')).stdout, /detached \(branch kept\)/);
  assert.equal(existsSync(t.path), false);
  assert.equal(git(repo, 'rev-parse', t.branch), t.commit);
  assert.equal(dbApi.getTask(t.id)?.status, 'BLOCKED');
  assert.equal(dbApi.getTask(t.id)?.merged_commit_sha, null);
  assert.match((await cli('task', 'delete', root, '--chain')).stdout, /and 2 chain task\(s\) deleted/);
  for (const id of [root, review, t.id]) assert.equal(dbApi.getTask(id), undefined);
  assert.equal(git(repo, 'rev-parse', t.branch), t.commit);
});

test('discard preserves a detached HEAD commit until it is saved on a branch', async () => {
  const t = await taskWithWorktree();
  git(t.path, 'checkout', '--detach');
  git(t.path, 'commit', '--allow-empty', '-q', '-m', 'detached work');
  const tip = git(t.path, 'rev-parse', 'HEAD');
  assert.equal((await detach(t.id, true, { discard: true })).status, 500);
  assert.equal(git(t.path, 'rev-parse', 'HEAD'), tip);
  const rescued = `saved-${t.id}`;
  git(t.path, 'branch', rescued);
  assert.equal((await detach(t.id, true, { discard: true })).status, 200);
  assert.equal(git(repo, 'rev-parse', rescued), tip);
});

test('a malformed body on the worktree and sha routes carries the detail the board translates', async () => {
  const id = randomUUID();
  for (const path of [`/api/tasks/${id}/worktree`, `/api/tasks/${id}/worktree/detach`, `/api/tasks/${id}/merged-sha`]) {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { Authorization: 'Bearer detach-test', 'content-type': 'application/json' },
      body: JSON.stringify({ unexpected: 1 }),
    });
    assert.equal(res.status, 400, path);
    const body = await res.json() as { error?: string; code?: string; params?: Record<string, unknown> };
    assert.equal(body.code, 'task_body_invalid', path);
    assert.ok(body.error, path);
    assert.deepEqual(body.params, { detail: body.error }, path);
  }
});
