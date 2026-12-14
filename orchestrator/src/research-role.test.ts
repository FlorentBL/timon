import './test-home.js';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';

await import('../tests/helpers/claude-provider.js');
const { buildPromptSegments, getAgent, loadConfig, upsertAgent } = await import('./agent.js');
const { createRole, updateRole } = await import('./agent-roles.js');
const { getBackend } = await import('./backends/index.js');
const { dbApi } = await import('./db.js');
const { previewTaskRouting, resolveTaskRouting } = await import('./dispatcher.js');

const cwd = process.env.TIMON_HOME!;

function task(project: string, type: 'research' | 'code' = 'research', named = `${project}.main`) {
  dbApi.upsertProject(project, { cwd });
  const id = randomUUID();
  dbApi.createTask(id, 'Check the project', named, { project, type });
  return dbApi.getTask(id)!;
}

function agent(name: string, project: string, role: string) {
  upsertAgent({ name, system_prompt: 'Investigate the question.', config: { project, cwd, role } });
}

function roleSegment(name: string) {
  return buildPromptSegments(name, loadConfig(name), getBackend('claude')).find(({ id }) => id === 'role');
}

test('a research task seeds the built-in role and injects its directives', () => {
  const row = task('fresh');
  assert.equal(previewTaskRouting(row).agent, 'fresh.researcher');
  assert.equal(getAgent('fresh.researcher'), null);
  assert.equal(resolveTaskRouting(row).agent, 'fresh.researcher');
  assert.equal(loadConfig('fresh.researcher').role, 'research');
  const role = roleSegment('fresh.researcher');
  assert.equal(role?.role?.id, 'research');
  assert.match(role?.text ?? '', /Cite every source/);
});

test('a project agent with the Research role receives the task without a duplicate', () => {
  agent('Scout', 'configured', 'research');
  const row = task('configured');
  assert.equal(previewTaskRouting(row).agent, 'Scout');
  assert.equal(resolveTaskRouting(row).agent, 'Scout');
  assert.equal(getAgent('configured.researcher'), null);
  assert.equal(resolveTaskRouting(task('configured', 'code', 'Scout')).refusal, 'other_role');
});

test('legacy researchers keep their routing and receive the current Research directives', () => {
  agent('existing.researcher', 'existing', 'researcher');
  agent('Scout2', 'existing', 'research');
  const row = task('existing');
  assert.equal(previewTaskRouting(row).agent, 'existing.researcher');
  assert.equal(resolveTaskRouting(row).agent, 'existing.researcher');
  assert.equal(resolveTaskRouting(task('existing', 'research', 'existing.researcher')).source, 'named');
  assert.equal(resolveTaskRouting(task('existing', 'code', 'existing.researcher')).refusal, 'other_role');
  updateRole('research', { default_directives: 'Include a primary source.' });
  assert.match(roleSegment('existing.researcher')?.text ?? '', /Include a primary source/);
  assert.equal(loadConfig('existing.researcher').role, 'researcher');
});

test('an explicitly defined researcher role keeps its own directives and routing', () => {
  createRole({
    id: 'researcher', label: 'Custom researcher', iconName: 'Telescope', iconSvg: '<circle cx="12" cy="12" r="3"/>',
    color: '#06b6d4', default_directives: 'Read the project archive.',
  });
  agent('Archivist', 'custom-role', 'researcher');
  assert.equal(resolveTaskRouting(task('custom-role')).agent, 'Archivist');
  const role = roleSegment('Archivist');
  assert.equal(role?.role?.id, 'researcher');
  assert.match(role?.text ?? '', /Read the project archive/);
});
