/**
 * One end-to-end chain per pipeline mode, as it runs today, on a throwaway
 * TIMON_HOME and a real git repository.
 *
 * Agents act the way a real one does: they commit in their own worktree, the
 * merger and the `code-self` coder land their merge on `main` by reference
 * (`git push . HEAD:refs/heads/main`), and every task closes through
 * `POST /api/tasks/close`, the route behind `timon task done` and
 * `kanban_mark_as_done`. That route runs the close checks (sha in the base,
 * merge proven by git, code gate annotation) before the transition; the
 * `task_done` event then reaches the post-close chain (`startTaskChain`). The
 * scenarios assert the exact set of tasks the daemon created, their links,
 * their statuses, and where `main` ended up. It is the only proof that the
 * "custom Kanban pipelines" refactor leaves the built-in modes unchanged:
 *   - `full`: code → review pass → merge → doc (with a librarian);
 *   - `full` with `changes_requested` up to the iteration cap, then BLOCKED;
 *   - `code-self`: no review, no merge, no doc;
 *   - `code-group`: parts → grouped merge (created by the pilot) → doc;
 *   - `full` in a project folder outside git: no review, the doc directly.
 *
 * `npm test -- src/kanban-chain-scenarios.test.ts`
 */
import './test-home.js';
import '../tests/helpers/isolated-git.js';
import '../tests/helpers/no-load-gate.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { CHAIN_DONE, dbApi, type TaskRow } from './db.js';
import { writeRoles } from './projects.js';
import { startTaskChain } from './task-chain.js';
import { VERIFICATION_MAX_ITERATIONS } from './verification-loop.js';
import { decodeDaemonMessage } from './daemon-message.js';
import { registerRoutes } from './plugins-bundled/kanban/routes.js';
import { createDaemonAuthMiddleware } from './plugins-bundled/http/auth.js';
import { assertCanStart, childrenOf, depsOf, git, mkAgent } from '../tests/helpers/kanban-chain.js';
await import('../tests/helpers/claude-provider.js');

// ── The project: one real repository, its main checkout detached so a merger
// can move `main` by reference, as the merger directive tells it to. ──
const PROJECT = 'flow';
const REPO = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-kanban-flow-')));
const WT_ROOT = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-kanban-flow-wt-')));
git(REPO, 'init', '-q', '-b', 'main');
writeFileSync(join(REPO, 'README.md'), 'flow\n');
git(REPO, 'add', '-A');
git(REPO, 'commit', '-qm', 'base');
git(REPO, 'checkout', '-q', '--detach');

writeRoles(PROJECT, {
  review: { agent: 'flow.reviewer', backend: 'claude', model: 'sonnet' },
  merge: { agent: 'flow.merger', backend: 'claude', model: 'sonnet' },
});
mkAgent('flow.coder', REPO, 'coder', PROJECT);
mkAgent('flow.reviewer', REPO, 'reviewer', PROJECT);
mkAgent('flow.merger', REPO, 'merger', PROJECT);
mkAgent('flow.librarian', REPO, 'librarian', PROJECT);

// ── A project whose folder is not a git repository. ──
const NOTES = 'notes';
const NOTES_DIR = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-kanban-notes-')));
mkAgent('notes.coder', NOTES_DIR, 'coder', NOTES);
mkAgent('notes.librarian', NOTES_DIR, 'librarian', NOTES);

// ── The close route, behind the daemon token, as the CLI and MCP reach it. ──
const app = express();
app.use((_req, res, next) => { res.setHeader('connection', 'close'); next(); });
app.use(express.json());
app.use(createDaemonAuthMiddleware({ token: 'flow-test', required: true }));
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const stopChain = startTaskChain();
after(() => { stopChain(); server.close(); });

const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Closes a task DONE as an agent does, asserts the route accepted it, then
 * waits for its post-close chain to finish.
 */
/** A task that ran had a mission: since upstream 2e90dbbb a task closed with
 *  none (moved to DONE by hand) gets no doc, so the fixtures give each one. */
function ranMission(taskId: string): void {
  if (dbApi.getTask(taskId)?.mission_id) return;
  const missionId = randomUUID();
  dbApi.createMission(missionId, dbApi.getTask(taskId)?.agent_name ?? 'flow.coder', 'exec', { channel: 'dispatcher' });
  dbApi.assignTaskMission(taskId, missionId);
}

async function close(id: string, comment: string, mergedSha?: string): Promise<TaskRow> {
  assertCanStart(id);
  ranMission(id);
  const r = await fetch(`${api}/api/tasks/close`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer flow-test' },
    body: JSON.stringify({ id, outcome: 'done', comment, ...(mergedSha ? { merged_sha: mergedSha } : {}) }),
  });
  const body = await r.json() as { error?: string };
  assert.equal(r.status, 200, `close of ${id} refused: ${body.error ?? ''}`);
  const end = Date.now() + 10_000;
  while (dbApi.getTask(id)?.chain_ran !== CHAIN_DONE && Date.now() < end) await settle(20);
  const task = dbApi.getTask(id)!;
  assert.equal(task.chain_ran, CHAIN_DONE, `chain of ${id} finished`);
  return task;
}

/** A code task with its own worktree on `timon/task/<id>`, cut from `main`. */
function mkCode(title: string, opts: { pipeline?: string; groupId?: string } = {}): { id: string; wt: string; branch: string } {
  const id = randomUUID();
  dbApi.createTask(id, title, 'flow.coder', {
    type: 'code',
    description: `Brief of ${title}.`,
    project: PROJECT,
    pipeline: opts.pipeline ?? 'full',
    groupId: opts.groupId ?? null,
    baseBranch: 'main',
  });
  const branch = `timon/task/${id}`;
  const wt = join(WT_ROOT, id);
  git(REPO, 'worktree', 'add', '-q', '-b', branch, wt, 'main');
  dbApi.setTaskWorktree(id, wt, branch, 'main');
  return { id, wt, branch };
}

/** One commit in `wt`, unique content: two tasks never share a sha. */
function commitWork(wt: string, label: string): string {
  writeFileSync(join(wt, `${label.replace(/\W+/g, '-')}.txt`), `${label} ${randomUUID()}\n`);
  git(wt, 'add', '-A');
  git(wt, 'commit', '-qm', `work: ${label}`);
  return git(wt, 'rev-parse', 'HEAD');
}

/**
 * Lands `branches` on `main` as the directives say: a merge on a detached copy
 * of `main` in `wt`, then `main` moved by reference. Returns main's new tip.
 */
function landOnMain(wt: string, branches: string[]): string {
  git(wt, 'checkout', '-q', '--detach', 'main');
  for (const b of branches) git(wt, 'merge', '-q', '--no-ff', '-m', 'merge: integrate the task branch into main', b);
  git(wt, 'push', '-q', '.', 'HEAD:refs/heads/main');
  const tip = git(REPO, 'rev-parse', 'main');
  assert.equal(tip, git(wt, 'rev-parse', 'HEAD'), 'main moved to the merge');
  return tip;
}

/** A merger's own worktree, detached on `main`. */
function mergerWorktree(): string {
  const wt = join(WT_ROOT, `merge-${randomUUID()}`);
  git(REPO, 'worktree', 'add', '-q', '--detach', wt, 'main');
  return wt;
}

const isAncestor = (rev: string, of: string): boolean => {
  try { git(REPO, 'merge-base', '--is-ancestor', rev, of); return true; } catch { return false; }
};

/** Every task downstream of `roots` through `deps`, roots excluded. */
function descendants(roots: string[]): TaskRow[] {
  const seen = new Set(roots);
  const out: TaskRow[] = [];
  for (let grew = true; grew;) {
    grew = false;
    for (const t of dbApi.listTasks()) {
      if (seen.has(t.id) || !depsOf(t).some((d) => seen.has(d))) continue;
      seen.add(t.id);
      out.push(t);
      grew = true;
    }
  }
  return out;
}

const only = (rows: TaskRow[], label: string): TaskRow => {
  assert.equal(rows.length, 1, `exactly one ${label}`);
  return rows[0]!;
};

test('full: code → review pass → merge → doc, landed on main, and nothing else', async () => {
  const code = mkCode('Add the exporter');
  const head = commitWork(code.wt, 'exporter');
  const closed = await close(code.id, 'exporter added');
  assert.equal(closed.done_comment, 'exporter added', 'committed work: the code gate adds no annotation');
  assert.equal(isAncestor(head, 'main'), false, 'the coder does not land in full');

  const review = only(childrenOf(code.id, 'review'), 'review on the code task');
  assert.equal(childrenOf(code.id, 'doc').length, 0, 'the code task is not terminal: no doc');
  assert.equal(review.verification_root_id, code.id);
  assert.equal(review.iteration, 1);
  assert.equal(review.agent_name, 'flow.reviewer');
  // The review inherits the coder worktree at dispatch (`resolveWorktree`),
  // not at creation: its row carries none until then.
  assert.equal(review.worktree_path, null);

  await close(review.id, 'verdict: pass');
  const merge = only(childrenOf(review.id, 'merge'), 'merge on the review');
  assert.equal(childrenOf(review.id, 'doc').length, 0);
  assert.equal(merge.agent_name, 'flow.merger');
  assert.equal(merge.base_branch, 'main');

  const tip = landOnMain(mergerWorktree(), [code.branch]);
  const merged = await close(merge.id, 'merged into main', tip);
  assert.equal(merged.merged_commit_sha, tip);
  assert.ok(isAncestor(head, 'main'), 'the coder commit is on main');
  const doc = only(childrenOf(merge.id, 'doc'), 'doc on the merge');
  assert.equal(doc.agent_name, 'flow.librarian');

  await close(doc.id, 'nothing worth recording');
  assert.deepEqual(
    descendants([code.id]).map((t) => t.type).sort(),
    ['doc', 'merge', 'review'],
    'the whole chain is three tasks after the code task',
  );
  assert.deepEqual(descendants([code.id]).map((t) => t.status).sort(), ['DONE', 'DONE', 'DONE']);
});

test('full: a merge closed before main carries the branch is refused by the close route', async () => {
  const code = mkCode('Add the importer');
  commitWork(code.wt, 'importer');
  await close(code.id, 'importer added');
  const review = only(childrenOf(code.id, 'review'), 'review');
  await close(review.id, 'verdict: pass');
  const merge = only(childrenOf(review.id, 'merge'), 'merge');
  const stale = git(REPO, 'rev-parse', 'main');
  const r = await fetch(`${api}/api/tasks/close`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer flow-test' },
    body: JSON.stringify({ id: merge.id, outcome: 'done', comment: 'merged', merged_sha: stale }),
  });
  assert.equal(r.status, 409);
  assert.equal(((await r.json()) as { code?: string }).code, 'merge_not_proven');
  assert.equal(dbApi.getTask(merge.id)?.status, 'PENDING');
  assert.equal(childrenOf(merge.id, 'doc').length, 0, 'no doc for an unproven merge');
});

test('full: changes_requested up to the cap → the root goes BLOCKED, no fourth iteration', async () => {
  const root = mkCode('Build the parser');
  commitWork(root.wt, 'parser');
  let current = await close(root.id, 'parser built');
  const feedbacks = ['Handle empty input.', 'Handle comments.', 'Handle tabs.'];
  const reviews: TaskRow[] = [];
  for (let iter = 1; iter <= VERIFICATION_MAX_ITERATIONS; iter++) {
    const review = only(childrenOf(current.id, 'review'), `review of iteration ${iter}`);
    assert.equal(review.iteration, iter);
    assert.equal(review.verification_root_id, root.id);
    reviews.push(review);
    await close(review.id, `verdict: changes_requested\n{"suggested_fixes":"${feedbacks[iter - 1]}"}`);
    if (iter === VERIFICATION_MAX_ITERATIONS) break;
    const next = only(childrenOf(review.id, 'code'), `iteration ${iter + 1}`);
    assert.equal(next.iteration, iter + 1);
    assert.equal(next.verification_root_id, root.id);
    assert.equal(next.worktree_path, root.wt, 'same worktree as the root');
    assert.equal(next.branch_name, root.branch, 'same branch as the root');
    commitWork(root.wt, `parser iteration ${iter + 1}`);
    current = await close(next.id, `iteration ${iter + 1} done`);
  }

  const last = reviews[reviews.length - 1]!;
  assert.equal(childrenOf(last.id, 'code').length, 0, 'no iteration past the cap');
  assert.equal(childrenOf(last.id, 'merge').length, 0);
  const blocked = dbApi.getTask(root.id)!;
  assert.equal(blocked.status, 'BLOCKED', 'the ROOT carries the escalation');
  assert.equal(decodeDaemonMessage(blocked.blocked_reason_code)?.code, 'verification_cap_reached');
  assert.match(blocked.blocked_reason ?? '', /Handle tabs\./);
  assert.equal(isAncestor(root.branch, 'main'), false, 'nothing landed');

  // Exact chain: three reviews, two iterations, and no doc: a review is never
  // documented, capped or not (upstream 2e90dbbb, #319).
  const types = descendants([root.id]).map((t) => `${t.type}:${t.iteration}`).sort();
  assert.deepEqual(types, ['code:2', 'code:3', 'review:1', 'review:2', 'review:3']);
  assert.equal(childrenOf(last.id, 'doc').length, 0, 'no doc on the capped review');
});

test('code-self: the coder lands on main and closes with the sha; no review, no merge, no doc', async () => {
  const code = mkCode('Quick fix', { pipeline: 'code-self' });
  const head = commitWork(code.wt, 'quick fix');
  const tip = landOnMain(code.wt, [code.branch]);
  git(code.wt, 'checkout', '-q', code.branch);
  const closed = await close(code.id, 'merged into main myself', tip);
  assert.equal(closed.status, 'DONE');
  assert.equal(closed.merged_commit_sha, tip);
  assert.equal(closed.done_comment, 'merged into main myself', 'sha in the base: the code gate adds no warning');
  assert.ok(isAncestor(head, 'main'));
  assert.deepEqual(descendants([code.id]), [], 'code-self creates nothing after the code task');
});

test('code-self DONE without a sha through the route is BLOCKED as a missing sha, not as an abbreviated one', async () => {
  const code = mkCode('Quick fix without sha', { pipeline: 'code-self' });
  commitWork(code.wt, 'quick fix without sha');
  const r = await fetch(`${api}/api/tasks/close`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer flow-test' },
    body: JSON.stringify({ id: code.id, outcome: 'done', comment: 'done, forgot the sha' }),
  });
  assert.equal(r.status, 200, 'the route accepts the call; the database guard degrades it');
  const task = dbApi.getTask(code.id)!;
  assert.equal(task.status, 'BLOCKED');
  // The route prefixes the comment with `No merged_sha declared for code-self
  // task timon/task/<id>`: the hex blocks of that branch name are no short sha.
  const message = decodeDaemonMessage(task.blocked_reason_code);
  assert.equal(message?.code, 'merge_sha_missing');
});

test('code-group: parts of one repository → grouped merge created by the pilot → doc of the grouped merge', async () => {
  const groupId = randomUUID();
  const partA = mkCode('Part A', { pipeline: 'code-group', groupId });
  const partB = mkCode('Part B', { pipeline: 'code-group', groupId });
  // The pilot runs the plan's grouped-merge command: the daemon never creates it.
  const mergeId = randomUUID();
  dbApi.createTask(mergeId, 'Grouped merge — Parts', 'flow.merger', {
    type: 'merge', deps: [partA.id, partB.id], project: PROJECT, groupId, baseBranch: 'main',
  });

  const headA = commitWork(partA.wt, 'part A');
  const headB = commitWork(partB.wt, 'part B');
  await close(partA.id, 'part A committed');
  await close(partB.id, 'part B committed');
  for (const part of [partA.id, partB.id]) {
    assert.equal(childrenOf(part, 'review').length, 0, 'no review on a code-group part');
    assert.equal(childrenOf(part, 'doc').length, 0, 'no doc on a code-group part');
  }
  assert.equal(dbApi.isGroupNotified(groupId), false, 'the batch waits for its grouped merge');
  assert.equal(isAncestor(headA, 'main') || isAncestor(headB, 'main'), false, 'a part never lands by itself');

  const tip = landOnMain(mergerWorktree(), [partA.branch, partB.branch]);
  const merge = await close(mergeId, 'parts merged into main', tip);
  assert.equal(merge.merged_commit_sha, tip);
  assert.ok(isAncestor(headA, 'main') && isAncestor(headB, 'main'), 'both parts landed');
  assert.equal(merge.pipeline, null, 'the grouped merge carries no pipeline');
  const doc = only(childrenOf(mergeId, 'doc'), 'doc on the grouped merge');
  assert.equal(doc.group_id, null, 'the doc stays out of the batch');
  assert.equal(dbApi.isGroupNotified(groupId), true, 'the batch recap leaves at the grouped merge');
  assert.deepEqual(descendants([partA.id, partB.id]).map((t) => t.type).sort(), ['doc', 'merge']);
});

test('full in a project folder outside git: no worktree → no review, the code task gets its doc directly', async () => {
  const codeId = randomUUID();
  dbApi.createTask(codeId, 'Edit the notes', 'notes.coder', {
    type: 'code', description: 'Brief of Edit the notes.', project: NOTES, pipeline: 'full', baseBranch: 'main',
  });
  writeFileSync(join(NOTES_DIR, 'notes.md'), 'edited\n');
  const code = await close(codeId, 'notes edited');
  assert.equal(code.worktree_path, null);
  assert.equal(code.chain_ran, CHAIN_DONE);
  assert.equal(childrenOf(codeId, 'review').length, 0);
  const doc = only(childrenOf(codeId, 'doc'), 'doc on the code task');
  assert.equal(doc.agent_name, 'notes.librarian');
  assert.deepEqual(descendants([codeId]).map((t) => t.type), ['doc']);
});
