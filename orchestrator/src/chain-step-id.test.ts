/**
 * The step a chain task stands for (`tasks.chain_step_id`, db.ts): inferred
 * once, from the frozen copy and the task's type, for the chains running when
 * the column appears; read by `chainStepOf` before anything else since.
 *
 * The database is opened in a temporary TIMON_HOME: the imports are therefore
 * dynamic, AFTER the environment is set.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-chain-step-id-test-'));

const { db, dbApi, inferChainStepIds } = await import('./db.js');
const { createKanbanPipeline } = await import('./kanban-pipelines.js');
const { pipelineDefinitionSchema, stepsLeadingToTerminal } = await import('./pipeline-definition.js');
const { nextStep } = await import('./pipeline-evaluator.js');

const noCatalogue = { checkModels: () => [] };
const merged = { merged_sha: { type: 'git_sha' } };
const mergedProof = [{ id: 'merged_sha', field: 'merged_sha' }];

const ROUND = createKanbanPipeline({
  id: 'round-trip',
  name: 'Round trip',
  steps: [
    { id: 'build', kind: 'code', role: 'code', on: { pass: 'check' } },
    {
      id: 'check', kind: 'review', role: 'review',
      output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } },
      proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
      on: { pass: 'land', fail: 'build' },
    },
    { id: 'land', kind: 'merge', role: 'merge', terminal: true, output: merged, proof: mergedProof, on: { pass: 'notes' } },
    { id: 'notes', kind: 'doc', role: 'doc' },
  ],
}, null, noCatalogue).definition.id;

function start(taskId: string): void {
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'tester', 'chain step id');
  dbApi.assignTaskMission(taskId, missionId);
}

/**
 * A chain as the daemon linked it before step ids: no task carries one.
 * `frozen`: the copy its root froze, as an earlier version stored it, instead
 * of the pipeline's current definition.
 */
function legacyChain(pipeline: string, frozen?: Record<string, unknown>) {
  const ids = {
    code: randomUUID(), review1: randomUUID(), iter2: randomUUID(), review2: randomUUID(),
    merge: randomUUID(), doc: randomUUID(), byHand: randomUUID(),
  };
  dbApi.createTask(ids.code, 'root', 'tester', { type: 'code', pipeline });
  if (frozen) {
    db.prepare('INSERT INTO chain_pipelines (root_task_id, pipeline_id, version, definition, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(ids.code, frozen.id, frozen.version, JSON.stringify(frozen), Date.now());
  }
  start(ids.code);
  dbApi.createTask(ids.review1, 'review 1', 'tester', { type: 'review', deps: [ids.code], parentTaskId: ids.code });
  dbApi.setTaskVerificationMeta(ids.review1, 1, ids.code);
  dbApi.createTask(ids.iter2, 'root [iter:2]', 'tester', { type: 'code', deps: [ids.review1], pipeline, parentTaskId: ids.review1 });
  dbApi.setTaskVerificationMeta(ids.iter2, 2, ids.code);
  dbApi.createTask(ids.review2, 'review 2', 'tester', { type: 'review', deps: [ids.iter2], parentTaskId: ids.iter2 });
  dbApi.setTaskVerificationMeta(ids.review2, 2, ids.code);
  dbApi.createTask(ids.merge, 'merge', 'tester', { type: 'merge', deps: [ids.review2], parentTaskId: ids.review2 });
  dbApi.createTask(ids.doc, 'doc', 'tester', { type: 'doc', deps: [ids.merge], parentTaskId: ids.merge });
  // A review someone created by hand on the root: it stands for no step.
  dbApi.createTask(ids.byHand, 'second opinion', 'tester', { type: 'review', deps: [ids.code] });
  return ids;
}

const stepOf = (id: string) => (db.prepare('SELECT chain_step_id FROM tasks WHERE id = ?').get(id) as { chain_step_id: string | null }).chain_step_id;

test('the migration infers each running chain task\'s step from the frozen copy and its type', () => {
  const user = legacyChain(ROUND);
  const builtin = legacyChain('full');
  inferChainStepIds();

  assert.equal(stepOf(user.code), null, 'the root stands for the entry step without a stamp');
  assert.equal(stepOf(user.review1), 'check');
  assert.equal(stepOf(user.iter2), 'build');
  assert.equal(stepOf(user.review2), 'check');
  assert.equal(stepOf(user.merge), 'land');
  assert.equal(stepOf(user.doc), 'notes');
  assert.equal(stepOf(user.byHand), null, 'a review created by hand stands for no step');

  assert.equal(stepOf(builtin.review1), 'review');
  assert.equal(stepOf(builtin.iter2), 'code');
  assert.equal(stepOf(builtin.merge), 'merge');
  assert.equal(stepOf(builtin.doc), 'doc');

  // A user pipeline's merge and doc carry the round they were created in;
  // a built-in's rows keep theirs.
  assert.equal(dbApi.getTask(user.merge)?.iteration, 2);
  assert.equal(dbApi.getTask(user.doc)?.iteration, 2);
  assert.equal(dbApi.getTask(builtin.merge)?.iteration, 1);
  assert.equal(dbApi.getTask(builtin.doc)?.iteration, 1);
});

/**
 * A copy frozen before the free graph: its doc step had no transition, it
 * followed whatever ended the chain. The graph rules of today refuse it.
 */
const PRE_SLICE = {
  id: 'pre-slice', name: 'Pre slice', version: 1, builtin: false,
  steps: [
    { id: 'build', kind: 'code', role: 'code', on: { pass: 'check' } },
    {
      id: 'check', kind: 'review', role: 'review',
      output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } },
      proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
      on: { pass: 'land', fail: 'build' },
    },
    { id: 'land', kind: 'merge', role: 'merge', terminal: true, output: merged, proof: mergedProof },
    { id: 'notes', kind: 'doc', role: 'doc' },
  ],
};

test('a chain frozen before the free graph keeps its copy, its implicit doc step and its step ids', () => {
  assert.equal(pipelineDefinitionSchema.safeParse(PRE_SLICE).success, false, 'the fixture predates the graph rules');
  const ids = legacyChain(PRE_SLICE.id, PRE_SLICE);
  inferChainStepIds();

  const chain = dbApi.chainDefinitionOf(dbApi.getTask(ids.code)!);
  assert.equal(chain.source, 'frozen', 'the copy is still followed, not the full fallback');
  assert.equal(chain.definition.id, 'pre-slice');
  assert.equal(stepOf(ids.review2), 'check');
  assert.equal(stepOf(ids.merge), 'land');
  assert.equal(stepOf(ids.doc), 'notes', 'the doc stands for the doc step');
  assert.equal(dbApi.getTask(ids.merge)?.iteration, 2);

  // The previous doc rule: the doc follows the terminal step.
  const after = nextStep(chain.definition, { step: 'land', outcome: 'pass', iteration: 2 });
  assert.equal(after.kind, 'spawned');
  assert.equal(after.kind === 'spawned' && after.step.id, 'notes');
  assert.equal(stepsLeadingToTerminal(chain.definition).has('notes'), false, 'it documents the end of the chain');
});

test('the inference never overwrites a recorded step, and a second run changes nothing', () => {
  const ids = legacyChain(ROUND);
  db.prepare('UPDATE tasks SET chain_step_id = ? WHERE id = ?').run('land', ids.review1);
  inferChainStepIds();
  const once = db.prepare('SELECT id, chain_step_id FROM tasks ORDER BY id').all();
  inferChainStepIds();
  assert.deepEqual(db.prepare('SELECT id, chain_step_id FROM tasks ORDER BY id').all(), once);
  assert.equal(stepOf(ids.review1), 'land');
});

test('chainStepOf reads the recorded step first, the entry step for the root', () => {
  const ids = legacyChain(ROUND);
  inferChainStepIds();
  const root = dbApi.getTask(ids.code)!;
  const chain = dbApi.chainDefinitionOf(root);
  assert.equal(chain.source, 'frozen');
  assert.equal(dbApi.chainStepOf(root, chain.definition, chain.rootId)?.id, 'build');
  const review = dbApi.getTask(ids.review2)!;
  assert.equal(dbApi.chainStepOf(review, chain.definition, chain.rootId)?.id, 'check');
  // A step id the definition does not have stands for no step, never another.
  db.prepare('UPDATE tasks SET chain_step_id = ? WHERE id = ?').run('gone', ids.review2);
  assert.equal(dbApi.chainStepOf(dbApi.getTask(ids.review2)!, chain.definition, chain.rootId), undefined);
});

test('chainCountsOf counts the tasks of each step, the root for the entry step', () => {
  const ids = legacyChain(ROUND);
  inferChainStepIds();
  const root = dbApi.getTask(ids.code)!;
  const { visits } = dbApi.chainCountsOf(ids.code, dbApi.chainDefinitionOf(root).definition);
  assert.equal(visits('build'), 2);
  assert.equal(visits('check'), 2);
  assert.equal(visits('land'), 1);
  assert.equal(visits('nowhere'), 0);
});

test('createTask records the chain step the daemon passes', () => {
  const id = randomUUID();
  dbApi.createTask(id, 'review', 'tester', { type: 'review', chainStepId: 'check' });
  assert.equal(dbApi.getTask(id)?.chain_step_id, 'check');
  const plain = randomUUID();
  dbApi.createTask(plain, 'chore', 'tester', { type: 'chore' });
  assert.equal(dbApi.getTask(plain)?.chain_step_id, null);
});
