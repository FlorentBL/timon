/**
 * The doc task of a landed chain quotes, in its own brief, what the coder
 * reported and the commits of its branch (subject and body). The librarian of
 * an unattended mission used to get only the merger's comment and closed empty
 * when reading the code task was refused (TODO #1318).
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dbApi, type TaskRow } from './db.js';
import { writeRoles } from './projects.js';
import { agentDir } from './paths.js';
import { runVerificationChain } from './verification-loop.js';
import { maybeCreateDocTask } from './doc-task.js';
await import('../tests/helpers/claude-provider.js');

const PROJECT = 'acme';
writeRoles(PROJECT, {
  review: { agent: 'acme.reviewer', backend: 'claude', model: 'sonnet' },
  merge: { agent: 'acme.merger', backend: 'claude', model: 'sonnet' },
  doc: { agent: 'acme.librarian', backend: 'claude', model: 'sonnet' },
});
for (const [name, role] of [['acme.reviewer', 'reviewer'], ['acme.merger', 'merger'], ['acme.librarian', 'librarian']] as const) {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify({ role, project: PROJECT }));
  writeFileSync(join(agentDir(name), 'system-prompt.md'), role);
}

/** A repository whose task branch carries two commits with a body each. */
function repoWithCommits(branch: string): { dir: string; git: (...args: string[]) => string } {
  const dir = mkdtempSync(join(tmpdir(), 'timon-doc-brief-repo-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, stdio: 'pipe' }).toString();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', branch);
  writeFileSync(join(dir, 'b.txt'), 'b\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'feat(api): add the widget route', '-m', 'The route answers 404 for an unknown widget.');
  writeFileSync(join(dir, 'c.txt'), 'c\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'test(api): cover the widget route', '-m', 'An anonymous request is refused.');
  return { dir, git };
}

function ranMission(taskId: string): void {
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'acme.worker', 'exec', { channel: 'dispatcher' });
  dbApi.assignTaskMission(taskId, missionId);
}

function child(parentId: string, type: TaskRow['type']): TaskRow | undefined {
  return dbApi.listTasks().find((t) => t.type === type && t.deps.includes(parentId));
}

/** code → review (pass) → merge DONE, then its doc task. */
async function landedChain(branch: string, dir: string, beforeLanding: () => void = () => {}): Promise<{ code: TaskRow; doc: TaskRow }> {
  const id = randomUUID();
  dbApi.createTask(id, 'widget route', 'acme.coder', { type: 'code', project: PROJECT, pipeline: 'full' });
  dbApi.setTaskWorktree(id, dir, branch, 'main');
  ranMission(id);
  dbApi.updateTaskStatus(id, 'DONE', { doneComment: 'Added GET /api/widgets/:id; the route checks the account first.' });
  const code = dbApi.getTask(id)!;

  await runVerificationChain(code);
  const review = child(code.id, 'review');
  assert.ok(review, 'review created');
  dbApi.updateTaskStatus(review.id, 'DONE', { doneComment: 'verdict: pass' });
  await runVerificationChain(dbApi.getTask(review.id)!);
  const merge = child(review.id, 'merge');
  assert.ok(merge, 'merge created');

  beforeLanding();
  ranMission(merge.id);
  dbApi.updateTaskStatus(merge.id, 'DONE', { doneComment: `merged ${'a'.repeat(40)}, tsc OK` });
  await maybeCreateDocTask(dbApi.getTask(merge.id)!);
  const doc = child(merge.id, 'doc');
  assert.ok(doc, 'doc created');
  return { code, doc };
}

test('the doc brief of a merge quotes the coder report and the commits, subject and body', async () => {
  const branch = `timon/task/${randomUUID()}`;
  const { dir } = repoWithCommits(branch);
  const { code, doc } = await landedChain(branch, dir);
  const brief = doc.description ?? '';

  assert.match(brief, /, tsc OK/, 'the merger comment stays');
  assert.ok(brief.includes(code.id), 'names the code task');
  assert.match(brief, /Added GET \/api\/widgets\/:id; the route checks the account first\./, 'carries the coder done_comment');
  const first = brief.indexOf('feat(api): add the widget route');
  const second = brief.indexOf('test(api): cover the widget route');
  assert.ok(first > 0 && second > first, 'both commits, oldest first');
  assert.match(brief, /The route answers 404 for an unknown widget\./, 'carries the commit body');
  assert.match(brief, /An anonymous request is refused\./);
  assert.doesNotMatch(brief, /- `[0-9a-f]{12}` base\b/, 'the base commit is not the coder work');
});

test('a branch deleted before the landing is named, without failing the doc', async () => {
  const branch = `timon/task/${randomUUID()}`;
  const { dir, git } = repoWithCommits(branch);
  const { doc } = await landedChain(branch, dir, () => {
    git('checkout', '-q', 'main');
    git('branch', '-q', '-D', branch);
  });
  const brief = doc.description ?? '';

  assert.match(brief, /Added GET \/api\/widgets\/:id/, 'the coder report is still there');
  assert.match(brief, /can no longer be read/);
});
