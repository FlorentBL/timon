/**
 * Which tasks stand for a step of a user pipeline (`userPipelineStepOf`): the
 * steps the daemon created for the chain, and nothing else. A dependency on a
 * user chain locates its definition, but a review or merge created by hand,
 * or the merge that lands a job, runs as an ordinary task: no step
 * instructions, no contract, no step models.
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
await import('../tests/helpers/claude-provider.js');
const { upsertAgent } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { createKanbanPipeline } = await import('./kanban-pipelines.js');
const { userPipelineStepOf, userStepLlmOf } = await import('./user-pipeline-step.js');

upsertAgent({ name: 'member.dev', system_prompt: 'witness', config: { cwd: process.cwd(), skills: [], mcp_servers: [], memory_scope: 'NONE' } });

const flow = createKanbanPipeline({
  id: 'member-flow',
  name: 'Member flow',
  steps: [
    { id: 'build', kind: 'code', role: 'code', on: { pass: 'check' } },
    {
      id: 'check', kind: 'review', role: 'review', instructions: 'Check the API.',
      output: { decision: { type: 'enum', values: ['approve', 'rework'] } },
      proof: [{ id: 'review_verdict', field: 'decision', equals: 'approve' }],
      on: { pass: 'land', fail: 'build' },
    },
    {
      id: 'land', kind: 'merge', role: 'merge', terminal: true, model: 'sonnet',
      output: { merged_sha: { type: 'git_sha' } }, proof: [{ id: 'merged_sha', field: 'merged_sha' }],
    },
  ],
}, null, { checkModels: () => [] }).definition;

/** A started root of the pipeline: its chain carries the frozen copy. */
function startedRoot(): string {
  const id = randomUUID();
  dbApi.createTask(id, 'feature', 'member.dev', { type: 'code', pipeline: flow.id });
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'member.dev', 'feature');
  dbApi.assignTaskMission(id, missionId);
  return id;
}

function task(type: 'review' | 'merge' | 'doc', deps: string[], opts: { parent?: string; landing?: 'pr' | 'local'; root?: string } = {}) {
  const id = randomUUID();
  dbApi.createTask(id, `${type} of it`, 'member.dev', {
    type, deps, parentTaskId: opts.parent ?? null, ...(opts.landing ? { landing: opts.landing } : {}),
  });
  if (opts.root) dbApi.setTaskVerificationMeta(id, 1, opts.root);
  return dbApi.getTask(id)!;
}

test('the steps the daemon chained stand for their pipeline steps', () => {
  const rootId = startedRoot();
  assert.equal(userPipelineStepOf(dbApi.getTask(rootId)!)?.step.id, 'build');
  const review = task('review', [rootId], { parent: rootId, root: rootId });
  assert.equal(userPipelineStepOf(review)?.step.id, 'check');
  const merge = task('merge', [review.id], { parent: review.id });
  assert.equal(userPipelineStepOf(merge)?.step.id, 'land');
  assert.equal(userStepLlmOf(merge)?.model, 'sonnet');
  const doc = task('doc', [merge.id], { parent: merge.id });
  assert.equal(userPipelineStepOf(doc), null, 'no doc step in this pipeline');
});

test('a landing merge depending on a user chain is no step of it', () => {
  const rootId = startedRoot();
  const landing = task('merge', [rootId], { landing: 'pr' });
  assert.equal(userPipelineStepOf(landing), null);
  assert.equal(userStepLlmOf(landing), null, 'nor does it take the merge step\'s models');
  const localLanding = task('merge', [rootId], { landing: 'local', parent: rootId });
  assert.equal(userPipelineStepOf(localLanding), null);
});

test('a review or merge created by hand under a user chain is no step of it', () => {
  const rootId = startedRoot();
  assert.equal(userPipelineStepOf(task('review', [rootId])), null);
  assert.equal(userPipelineStepOf(task('merge', [rootId])), null);
  // A merge chained by hand after a review the daemon did not create.
  const manualReview = task('review', [rootId]);
  assert.equal(userPipelineStepOf(task('merge', [manualReview.id], { parent: manualReview.id })), null);
});
