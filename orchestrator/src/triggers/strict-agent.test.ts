/**
 * `strict_agent` on a trigger's task action (TODO #1383): the task the trigger
 * opens runs on the agent the action names, or not at all — roles.json never
 * hands it to the role's holder. The verdict is the dispatcher's own
 * `strictRouting`, the same one a task created by hand gets: an orchestrator of
 * the project named by the trigger runs it, as with a routine.
 */
import { createTestAccount, grantTestPermissions } from '../../tests/helpers/accounts.js';
import '../test-home.js';
import '../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TriggerInput } from './payload.js';
import { actionSchema, type TriggerAction } from './schema.js';
import type { Trigger } from './store.js';

await import('../../tests/helpers/claude-provider.js');
const { dbApi } = await import('../db.js');
const { agentDir } = await import('../paths.js');
const { runActions } = await import('./actions.js');
const { previewTaskRouting } = await import('../dispatcher.js');

const PROJECT = 'trigstrict';
const projectCwd = mkdtempSync(join(tmpdir(), 'timon-trigger-strict-'));
dbApi.upsertProject(PROJECT, { cwd: projectCwd });

function agent(name: string, config: Record<string, unknown>): void {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify(config));
  writeFileSync(join(agentDir(name), 'system-prompt.md'), 'Test agent.');
}
agent('_main', { cwd: projectCwd, role: 'orchestrator' });
agent(`${PROJECT}.main`, { cwd: projectCwd, project: PROJECT, role: 'orchestrator' });
agent(`${PROJECT}.dev`, { cwd: projectCwd, project: PROJECT, role: 'coder' });

const owner = createTestAccount(dbApi, { email: 'trigger-strict@example.com', name: 'Owner', passwordHash: 'x', isSuperadmin: false });
// A trigger re-checks its owner's rights at every run.
grantTestPermissions(dbApi, owner.id, ['kanban:write']);

function trigger(actions: TriggerAction[]): Trigger {
  return {
    id: 'trg-strict-agent', name: 'Nightly check', enabled: true, filter: null, actions, secret: null,
    ownerUserId: owner.id, createdBy: owner.id, creatorAgent: null, actingAgent: null, grants: null,
    lastRunAt: null, nextRunAt: null, createdAt: 0, updatedAt: 0,
    source: 'event', slug: null, config: { event: 'task_done' },
  } as Trigger;
}

const input: TriggerInput = { body: { title: 'flaky test' }, headers: {} };

function code(strict?: boolean, agentName = `${PROJECT}.main`): TriggerAction {
  return {
    type: 'task', agent: agentName, prompt: 'Fix {title}', task_type: 'code', project: PROJECT,
    ...(strict === undefined ? {} : { strict_agent: strict }),
  };
}

function taskOf(outcomes: ReturnType<typeof runActions>): string {
  const last = outcomes.at(-1);
  assert.ok(last?.ok, JSON.stringify(last));
  return String(last.id);
}

test('the schema accepts strict_agent, and only as a boolean', () => {
  assert.equal(actionSchema.safeParse(code(true)).success, true);
  assert.equal(actionSchema.safeParse(code(false)).success, true);
  assert.equal(actionSchema.safeParse({ ...code(), strict_agent: 'yes' }).success, false);
  assert.equal(actionSchema.safeParse({ ...code(), strict_agent: 1 }).success, false);
});

test('a dry run shows the flag, off by default', () => {
  const [strict] = runActions(trigger([code(true)]), input, { dryRun: true });
  assert.ok(strict?.ok);
  assert.equal(strict.preview?.strictAgent, true);
  const [loose] = runActions(trigger([code()]), input, { dryRun: true });
  assert.ok(loose?.ok);
  assert.equal(loose.preview?.strictAgent, false);
});

test('strict_agent: true — the task is stored strict and stays on the agent it names', () => {
  const taskId = taskOf(runActions(trigger([code(true)]), input));
  const task = dbApi.getTask(taskId);
  assert.equal(task?.strict_agent, 1);
  assert.equal(task?.agent_name, `${PROJECT}.main`);
  // The project's orchestrator, chosen by the trigger's author, runs it.
  const routing = previewTaskRouting(task!);
  assert.equal(routing.unroutable, undefined, JSON.stringify(routing));
  assert.equal(routing.agent, `${PROJECT}.main`);
});

test('strict_agent: true on an agent of no project is not handed to another one', () => {
  const taskId = taskOf(runActions(trigger([code(true, '_main')]), input));
  const routing = previewTaskRouting(dbApi.getTask(taskId)!);
  assert.equal(routing.agent, '_main');
  assert.match(routing.unroutable ?? '', /strict agent/);
});

test('strict_agent absent or false — the role system reroutes the task as before', () => {
  for (const flag of [undefined, false]) {
    const taskId = taskOf(runActions(trigger([code(flag)]), input));
    const task = dbApi.getTask(taskId)!;
    assert.equal(task.strict_agent, 0, `flag ${String(flag)}`);
    assert.equal(previewTaskRouting(task).agent, `${PROJECT}.dev`, `flag ${String(flag)}`);
  }
});
