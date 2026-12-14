import './test-home.js';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

await import('../tests/helpers/claude-provider.js');
const { getAgent, loadConfig } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { agentDir } = await import('./paths.js');
const { blockIfSharedCheckout, previewTaskRouting, resolveTaskRouting, resolveWorktree } = await import('./dispatcher.js');
const { forceRemoveTestWorktree } = await import('./worktree-fixture.js');
type WorktreeInfo = import('./worktree.js').WorktreeInfo;

const root = mkdtempSync(join(tmpdir(), 'timon-role-seed-cwd-'));
const worktrees: WorktreeInfo[] = [];
after(async () => {
  for (const wt of worktrees) await forceRemoveTestWorktree(wt);
  rmSync(root, { recursive: true, force: true });
});

/** A folder that is no repository, as a project-less lead's often is. */
function plainFolder(name: string): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function repository(name: string): string {
  const dir = plainFolder(name);
  execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main']);
  execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'Initial commit']);
  return dir;
}

function agent(name: string, config: Record<string, unknown>): void {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify(config));
  writeFileSync(join(agentDir(name), 'system-prompt.md'), 'Test');
}

function task(project: string, type: 'research' | 'chore' | 'code' | 'merge', named: string) {
  const id = randomUUID();
  dbApi.createTask(id, 'Lead hands work to a project', named, { project, type, base: 'main' });
  return dbApi.getTask(id)!;
}

test('a role agent seeded for a project-less lead works in the project folder, whatever the task type', () => {
  const projectCwd = plainFolder('seeded-project');
  dbApi.upsertProject('seeded', { cwd: projectCwd });
  agent('seed-lead', { cwd: plainFolder('seed-lead-home') });
  for (const [type, seeded] of [['research', 'seeded.researcher'], ['chore', 'seeded.ops']] as const) {
    const row = task('seeded', type, 'seed-lead');
    assert.equal(previewTaskRouting(row).agent, seeded);
    assert.equal(previewTaskRouting(row).unroutable, undefined);
    assert.equal(resolveTaskRouting(row).agent, seeded);
    assert.equal(loadConfig(seeded).cwd, projectCwd, `${type}: never the lead's folder`);
  }
});

test('with no project folder, a lead outside the project gets a clear refusal and nothing is seeded', () => {
  dbApi.upsertProject('homeless', {});
  agent('homeless-lead', { cwd: plainFolder('homeless-lead-home') });
  const row = task('homeless', 'research', 'homeless-lead');
  const preview = previewTaskRouting(row);
  assert.match(preview.unroutable ?? '', /Project "homeless" has no registered folder.*homeless-lead does not work in that project/);
  const routing = resolveTaskRouting(row);
  assert.equal(routing.agent, 'homeless-lead');
  assert.match(routing.unroutable ?? '', /no registered folder/);
  assert.equal(getAgent('homeless.researcher'), null);

  // An agent of the project still runs its own task as before.
  agent('homeless.member', { project: 'homeless', cwd: plainFolder('homeless-member-home') });
  const own = resolveTaskRouting(task('homeless', 'research', 'homeless.member'));
  assert.equal(own.unroutable, undefined);
  assert.equal(own.agent, 'homeless.member');
});

test('a code task named after a project-less lead gets a worktree of the project repository', async () => {
  const repo = repository('worktree-project');
  dbApi.upsertProject('wtproj', { cwd: repo });
  // The lead has no folder of its own, so the task is accepted at creation and
  // rerouted to the project's coder.
  agent('wt-lead', {});
  const row = task('wtproj', 'code', 'wt-lead');
  const routing = resolveTaskRouting(row);
  assert.equal(routing.agent, 'wtproj.coder');
  assert.equal(loadConfig('wtproj.coder').cwd, repo);
  const wt = await resolveWorktree(row, routing.agent);
  assert.ok(wt, 'the worktree comes from the running agent, not the named lead');
  worktrees.push(wt);
  assert.equal(realpathSync(wt.sourceRepo), realpathSync(repo));
  assert.equal(await blockIfSharedCheckout(row, wt, routing.agent), false);
});

test('a role agent seeded in a wrong folder before the fix still gets a worktree of its project', async () => {
  const repo = repository('legacy-project');
  dbApi.upsertProject('legacy', { cwd: repo });
  const leadHome = plainFolder('legacy-lead-home');
  agent('legacy.coder', { project: 'legacy', role: 'coder', cwd: leadHome });
  for (const type of ['code', 'merge'] as const) {
    const row = task('legacy', type, 'legacy.coder');
    const wt = await resolveWorktree(row, 'legacy.coder');
    assert.ok(wt, `${type}: cut from the project's root`);
    worktrees.push(wt);
    assert.equal(realpathSync(wt.sourceRepo), realpathSync(repo));
  }
});

test('a git task of a repository project never starts without a worktree, even when both agents sit outside it', async () => {
  const repo = repository('guarded-project');
  dbApi.upsertProject('guarded', { cwd: repo });
  agent('guard-lead', { cwd: plainFolder('guard-lead-home') });
  agent('guard-runner', { cwd: plainFolder('guard-runner-home') });
  const row = task('guarded', 'code', 'guard-lead');
  assert.equal(await blockIfSharedCheckout(row, null, 'guard-runner'), true);
  const blocked = dbApi.getTask(row.id)!;
  assert.equal(blocked.status, 'BLOCKED');
  assert.match(blocked.blocked_reason ?? '', /No worktree for this code task/);
});
