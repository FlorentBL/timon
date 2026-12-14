/**
 * Who a dispatched task reports to (`taskOrchestrator`).
 *
 * The mission that created the task pilots its Kanban series: its agent is the
 * orchestrator, whatever the project of the task's own agent says. Incident of
 * 2026-10-01: `TIMON.librarian` has no project on purpose, so its doc tasks
 * resolved to `_main` while their series was piloted by `timon.main`, and the
 * wake-loop ping-ponged the series between the two agents.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dbApi } from './db.js';
import { agentDir } from './paths.js';
import { taskOrchestrator } from './dispatcher.js';
import { setRole } from './projects.js';
import { projectOrchestratorName } from './main-agent.js';
await import('../tests/helpers/claude-provider.js');


function agent(name: string, config: Record<string, unknown>): void {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify(config));
  writeFileSync(join(agentDir(name), 'system-prompt.md'), 'Test agent.');
}

// No project, cwd outside every project: the shape of the librarian.
const vault = join(process.env.TIMON_HOME!, 'vault');
mkdirSync(vault, { recursive: true });
agent('_main', { cwd: process.env.TIMON_HOME, role: 'orchestrator' });
agent('timon.main', { cwd: process.env.TIMON_HOME, role: 'orchestrator', project: 'timon' });
agent('TIMON.librarian', { cwd: vault });
agent('acme.coder', { cwd: process.env.TIMON_HOME, project: 'acme' });
agent('acme-lead', { cwd: process.env.TIMON_HOME, project: 'acme', role: 'orchestrator' });

function task(agentName: string, type: 'code' | 'doc', creatorMissionId: string | null = null) {
  const id = randomUUID();
  dbApi.createTask(id, `${type} task`, agentName, { type, creatorMissionId });
  return dbApi.getTask(id)!;
}

test('the creator mission names the orchestrator, even for a project-less agent', () => {
  const pilot = randomUUID();
  dbApi.createMission(pilot, 'timon.main', 'pilot the series');
  const doc = task('TIMON.librarian', 'doc', pilot);
  assert.deepEqual(taskOrchestrator(doc), { agent: 'timon.main', missionId: pilot });
});

test('the creator mission wins over the project orchestrator of the task agent', () => {
  const pilot = randomUUID();
  dbApi.createMission(pilot, 'timon.main', 'pilot a cross-project series');
  const code = task('acme.coder', 'code', pilot);
  assert.deepEqual(taskOrchestrator(code), { agent: 'timon.main', missionId: pilot });
});

test('without a creator, the project orchestrator of the task agent is used', () => {
  const code = task('acme.coder', 'code');
  assert.equal(taskOrchestrator(code).agent, 'acme-lead');
});

test('without a creator nor a project, the cross-project orchestrator is used', () => {
  const doc = task('TIMON.librarian', 'doc');
  assert.equal(taskOrchestrator(doc).agent, '_main');
});

test('a creator id that names no mission falls back to the whole project deduction', () => {
  // Forge the dangling id as a legacy row would carry it.
  const dangling = { ...task('acme.coder', 'code'), creator_mission_id: randomUUID() };
  // No acme-lead mission yet: the phantom id is not kept as a stand-in.
  assert.deepEqual(taskOrchestrator(dangling), { agent: 'acme-lead', missionId: null });

  const lead = randomUUID();
  dbApi.createMission(lead, 'acme-lead', 'lead acme');
  assert.deepEqual(taskOrchestrator(dangling), { agent: 'acme-lead', missionId: lead });
});

// A coder and a reviewer made with `timon agent create`: no role was given, so
// both were stamped `orchestrator`, and the project's roles.json pins them.
agent('beta-coder', { cwd: process.env.TIMON_HOME, project: 'beta', role: 'orchestrator' });
agent('beta-reviewer', { cwd: process.env.TIMON_HOME, project: 'beta', role: 'orchestrator' });
setRole('beta', 'code', { agent: 'beta-coder' });
setRole('beta', 'review', { agent: 'beta-reviewer' });

test('an agent pinned to a task type is a worker, never the project pilot its stamped role claims', () => {
  assert.equal(projectOrchestratorName('beta'), null);
  // No pilot in the project: the return of a task created from a terminal goes
  // to the main agent, not to the reviewer.
  assert.equal(taskOrchestrator(task('beta-coder', 'code')).agent, '_main');
});

test('an orchestrator the roles.json does not pin still pilots its project, the same one every time', () => {
  agent('beta-zed', { cwd: process.env.TIMON_HOME, project: 'beta', role: 'orchestrator' });
  agent('beta-lead', { cwd: process.env.TIMON_HOME, project: 'beta', role: 'orchestrator' });
  assert.equal(projectOrchestratorName('beta'), 'beta-lead');
  assert.equal(taskOrchestrator(task('beta-coder', 'code')).agent, 'beta-lead');
  // The seeded name wins over the alphabet.
  agent('beta.main', { cwd: process.env.TIMON_HOME, project: 'beta', role: 'orchestrator' });
  assert.equal(projectOrchestratorName('beta'), 'beta.main');
});

// A task given to the orchestrator agent itself, created outside any mission
// (a routine, the app): the dispatcher spawns its mission BEFORE writing the
// lineage, so that mission is the orchestrator's most recent running one.
agent('gamma-lead', { cwd: process.env.TIMON_HOME, project: 'gamma', role: 'orchestrator' });

test('the mission being linked is never its own parent through the orchestrator fallback', () => {
  const triage = task('gamma-lead', 'doc');
  const own = randomUUID();
  dbApi.createMission(own, 'gamma-lead', 'triage the ideas');
  // Its only mission is the one being linked: no parent rather than itself.
  assert.deepEqual(taskOrchestrator(triage, own), { agent: 'gamma-lead', missionId: null });

  const earlier = randomUUID();
  dbApi.createMission(earlier, 'gamma-lead', 'pilot gamma');
  assert.deepEqual(taskOrchestrator(triage, own), { agent: 'gamma-lead', missionId: earlier });
});

test('a creator that is the mission being linked is not kept as its parent', () => {
  const own = randomUUID();
  dbApi.createMission(own, 'gamma-lead', 'self-created');
  const forged = { ...task('gamma-lead', 'doc'), creator_mission_id: own };
  assert.notEqual(taskOrchestrator(forged, own).missionId, own);
});

test('the lineage writer drops a mission named as its own parent', () => {
  const id = randomUUID();
  dbApi.createMission(id, 'gamma-lead', 'loop');
  dbApi.setMissionLineage(id, { parentMissionId: id, parentAgent: 'gamma-lead' });
  const row = dbApi.getMission(id)!;
  assert.equal(row.parent_mission_id, null);
  // The rest of the lineage is still written.
  assert.equal(row.parent_agent, 'gamma-lead');
});
