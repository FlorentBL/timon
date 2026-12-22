/**
 * A routine names the agent that runs it, an orchestrator included. The
 * `chore` pin in roles.json and the "an orchestrator is no worker" rule used to
 * send the nightly routine of `timon.main` to the ops agent, whose `kanban_add`
 * to the coder was then refused. A pilot that names itself on an ordinary task
 * is still rerouted; a strict task named on an orchestrator is accepted.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

await import('../tests/helpers/claude-provider.js');
const { dbApi } = await import('./db.js');
const { agentDir } = await import('./paths.js');
const { previewTaskRouting, resolveTaskRouting } = await import('./dispatcher.js');
const { previewRoleAgent } = await import('./agent-seed.js');
const { writeRoles } = await import('./projects.js');
type TaskRow = import('./db.js').TaskRow;

const PROJECT = 'pilotco';
const projectCwd = mkdtempSync(join(tmpdir(), 'timon-routine-orch-'));
dbApi.upsertProject(PROJECT, { cwd: projectCwd });

function agent(name: string, config: Record<string, unknown>): void {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify(config));
  writeFileSync(join(agentDir(name), 'system-prompt.md'), 'Test agent.');
}

agent('pilotco.main', { cwd: projectCwd, project: PROJECT, role: 'orchestrator' });
agent('pilotco.ops', { cwd: projectCwd, project: PROJECT, role: 'ops' });
agent('pilotco.dev', { cwd: projectCwd, project: PROJECT, role: 'coder' });
// Chore is pinned to the ops agent, as on the maintainers' install.
writeRoles(PROJECT, { chore: { agent: 'pilotco.ops' } });

function task(named: string, opts: { routine?: boolean; strict?: boolean; creatorAgent?: string } = {}): TaskRow {
  const id = randomUUID();
  let creator: string | undefined;
  if (opts.creatorAgent) {
    creator = randomUUID();
    dbApi.createMission(creator, opts.creatorAgent, 'pilot', { channel: 'test' });
  }
  dbApi.createTask(id, 'chore task', named, {
    type: 'chore', project: PROJECT, strictAgent: opts.strict === true, creatorMissionId: creator,
  });
  if (opts.routine) dbApi.setTaskRoutine(id, randomUUID());
  return dbApi.getTask(id)!;
}

test('a routine chore task named on the project orchestrator runs as that orchestrator, pin or not', () => {
  const row = task('pilotco.main', { routine: true });
  for (const routing of [previewTaskRouting(row), resolveTaskRouting(row)]) {
    assert.equal(routing.agent, 'pilotco.main');
    assert.equal(routing.source, 'named');
    assert.equal(routing.refusal, undefined);
    assert.equal(routing.unroutable, undefined);
  }
});

test('an ordinary chore task the orchestrator names on itself is still rerouted to the role holder', () => {
  const row = task('pilotco.main', { creatorAgent: 'pilotco.main' });
  const routing = resolveTaskRouting(row);
  assert.equal(routing.agent, 'pilotco.ops');
  assert.equal(routing.refusal, 'pinned');
  assert.equal(previewTaskRouting(task('pilotco.main')).agent, 'pilotco.ops');
});

test('a routine task named on a worker still follows the pin', () => {
  const routing = previewTaskRouting(task('pilotco.dev', { routine: true }));
  assert.equal(routing.agent, 'pilotco.ops');
  assert.equal(routing.refusal, 'pinned');
});

test('a strict task named on an orchestrator of the project is accepted', () => {
  const routing = resolveTaskRouting(task('pilotco.main', { strict: true }));
  assert.equal(routing.agent, 'pilotco.main');
  assert.equal(routing.unroutable, undefined);
  // Its own creator, an orchestrator, may name itself too.
  assert.equal(resolveTaskRouting(task('pilotco.main', { strict: true, creatorAgent: 'pilotco.main' })).unroutable, undefined);
});

test('a strict task a worker names on itself stays refused', () => {
  const routing = resolveTaskRouting(task('pilotco.dev', { strict: true, creatorAgent: 'pilotco.dev' }));
  assert.match(routing.unroutable ?? '', /orchestrator or the task's creator/);
});

test('the preview flag only lifts an orchestrator, never another agent', () => {
  const opts = { named: 'pilotco.dev', avoid: ['pilotco.dev'], orchestratorRuns: true };
  assert.equal(previewRoleAgent(PROJECT, 'ops', { agent: 'pilotco.ops' }, opts)?.refusal, 'pinned');
  assert.equal(previewRoleAgent(PROJECT, 'ops', undefined, opts)?.refusal, 'orchestrator');
  const orch = previewRoleAgent(PROJECT, 'ops', { agent: 'pilotco.ops' }, { named: 'pilotco.main', orchestratorRuns: true });
  assert.equal(orch?.agent, 'pilotco.main');
  assert.equal(orch?.source, 'named');
});
