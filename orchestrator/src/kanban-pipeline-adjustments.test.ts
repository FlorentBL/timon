/**
 * Project adjustments of a Kanban pipeline (slice 11b): a per-step patch
 * stored per (project, pipeline), only the changed fields; the rest follows
 * the pipeline; the arrows and the agent type are refused; the adjusted
 * result is judged like a pipeline and against the project; a patch the
 * pipeline no longer fits is kept, reported and blocks the root; a chain root
 * freezes its project's adjusted definition; and the precedence reads
 * agent < pipeline step < project adjustment < series plan < task.
 *
 * `npm test -- src/kanban-pipeline-adjustments.test.ts`
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
await import('../tests/helpers/claude-provider.js');
const { dbApi } = await import('./db.js');
const { createKanbanPipeline, updateKanbanPipeline, KanbanPipelineError } = await import('./kanban-pipelines.js');
const {
  deleteProjectAdjustment, getAdjustment, listProjectAdjustments, putProjectAdjustment, readProjectAdjustment, unfitAdjustments,
} = await import('./kanban-pipeline-adjustments.js');
const { pendingRootDefinitionOf, pendingRootOf } = await import('./user-pipeline-step.js');
const { blockIfPipelineUnresolved, resolveRoleSpec } = await import('./dispatcher.js');
const { decodeDaemonMessage } = await import('./daemon-message.js');
const { mkAgent } = await import('../tests/helpers/kanban-chain.js');

const noCatalogue = { checkModels: () => [] };
const verdict = { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } };

const SHOP = 'shop';
const SHOP_DIR = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-adjust-shop-')));
dbApi.upsertProject(SHOP, { cwd: SHOP_DIR });
mkAgent('shop.coder', SHOP_DIR, 'coder', SHOP);
mkAgent('shop.reviewer', SHOP_DIR, 'reviewer', SHOP);
// A project with a coder but no reviewer, and one with both and no adjustment.
const SOLO = 'solo';
const SOLO_DIR = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-adjust-solo-')));
dbApi.upsertProject(SOLO, { cwd: SOLO_DIR });
mkAgent('solo.coder', SOLO_DIR, 'coder', SOLO);
const PLAIN = 'plain';
const PLAIN_DIR = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-adjust-plain-')));
dbApi.upsertProject(PLAIN, { cwd: PLAIN_DIR });
mkAgent('plain.coder', PLAIN_DIR, 'coder', PLAIN);
mkAgent('plain.reviewer', PLAIN_DIR, 'reviewer', PLAIN);

const steps = [
  { id: 'write', agentType: 'coder', repository: 'writes_worktree', instructions: 'Write it.', backend: 'claude', model: 'sonnet', on: { pass: 'polish' } },
  { id: 'polish', agentType: 'coder', repository: 'writes_worktree', instructions: 'Polish it.', on: { pass: 'read' } },
  {
    id: 'read', agentType: 'reviewer', repository: 'reads_worktree', output: verdict, terminal: true,
    passWhen: { rule: 'decision', field: 'verdict', passing: ['pass'] }, on: { fail: 'write' },
  },
];
const FLOW = createKanbanPipeline({ id: 'flow', name: 'Flow', steps }, null, noCatalogue).definition;

function refused(fn: () => unknown, code: string, pattern?: RegExp): string {
  try { fn(); } catch (error) {
    assert.ok(error instanceof KanbanPipelineError, String(error));
    assert.equal(error.code, code, error.message);
    const text = `${error.message} ${error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`;
    if (pattern) assert.match(text, pattern);
    return text;
  }
  assert.fail('expected a refusal');
}

const put = (project: string, body: unknown) => putProjectAdjustment(project, FLOW.id, body, null, noCatalogue);

function root(agent: string, project: string, extra: { seriesId?: string } = {}) {
  const id = randomUUID();
  dbApi.createTask(id, 'part', agent, { type: 'code', pipeline: FLOW.id, project, seriesId: extra.seriesId ?? null });
  return dbApi.getTask(id)!;
}

function start(id: string): void {
  const task = dbApi.getTask(id)!;
  const missionId = randomUUID();
  dbApi.createMission(missionId, task.agent_name, 'part');
  dbApi.assignTaskMission(id, missionId, undefined, pendingRootDefinitionOf(task));
}

test('only the changed fields are stored, the rest follows the pipeline, and a field resets by leaving it out', () => {
  const saved = put(SHOP, { steps: { write: { instructions: 'Write it in French.', model: 'sonnet' }, polish: { instructions: 'Polish it.' } } });
  // The model and the polish instructions equal the pipeline's: not stored.
  assert.deepEqual(saved.steps, { write: { instructions: 'Write it in French.' } });
  assert.deepEqual(getAdjustment(SHOP, FLOW.id)?.steps, { write: { instructions: 'Write it in French.' } });
  const write = saved.effective.steps.find((s) => s.id === 'write')!;
  assert.deepEqual([write.instructions, write.model, write.agentType], ['Write it in French.', 'sonnet', 'coder']);
  // Another project follows the pipeline.
  assert.equal(readProjectAdjustment(PLAIN, FLOW.id, null).effective?.steps[0]?.instructions, 'Write it.');
  // `null` removes the pipeline's value for the project; leaving a field out resets it.
  const cleared = put(SHOP, { steps: { write: { instructions: 'Write it in French.', model: null } } });
  assert.equal(cleared.effective.steps[0]!.model, undefined);
  assert.deepEqual(put(SHOP, { steps: { write: { instructions: 'Write it in French.' } } }).effective.steps[0]!.model, 'sonnet');
  // Nothing left: the adjustment is gone.
  put(SHOP, { steps: { write: {} } });
  assert.equal(getAdjustment(SHOP, FLOW.id), null);
  assert.deepEqual(listProjectAdjustments(SHOP, null), []);
});

test('the arrows, the agent type and who runs a step are refused by field; an unknown field is counted, never named', () => {
  for (const [field, value, pattern] of [
    ['on', { pass: 'read' }, /steps\.write\.on.*the arrows are the pipeline's/],
    ['terminal', true, /steps\.write\.terminal.*the arrows/],
    ['agentType', 'reviewer', /steps\.write\.agentType.*agent type that runs a step is the pipeline's/],
    ['role', 'code', /steps\.write\.role/],
    ['agent', 'shop.coder', /steps\.write\.agent/],
    ['kind', 'review', /steps\.write\.kind/],
  ] as const) {
    refused(() => put(SHOP, { steps: { write: { [field]: value } } }), 'invalid', pattern);
  }
  const text = refused(() => put(SHOP, { steps: { write: { sk_live_secret: 'x' } } }), 'invalid', /one field a project does not adjust/);
  assert.doesNotMatch(text, /sk_live_secret/);
  refused(() => put(SHOP, { steps: { ghost: { instructions: 'x' } } }), 'invalid', /steps\.ghost.*no step of this id/);
  refused(() => putProjectAdjustment(SHOP, 'full', { steps: {} }, null, noCatalogue), 'forbidden', /built-in pipeline: duplicate it/);
  refused(() => putProjectAdjustment(SHOP, 'nowhere', { steps: {} }, null, noCatalogue), 'not_found');
  refused(() => put(SHOP, { steps: {}, extra: 1 }), 'invalid');
  // The landing is the pipeline's: a project never adjusts it, and is told why.
  for (const landing of [{ branch: 'job', finish: 'keep' }, null]) {
    refused(() => put(SHOP, { steps: {}, landing }), 'invalid', /landing: not adjusted per project: the landing is the pipeline's/);
  }
  assert.equal(getAdjustment(SHOP, FLOW.id), null);
});

test('the adjusted pipeline is judged like a pipeline, and against the project', () => {
  // A field's own rule.
  refused(() => put(SHOP, { steps: { read: { maxVisits: 99 } } }), 'invalid', /steps\.read\.maxVisits/);
  // A decision on a field the step does not hand over.
  refused(() => put(SHOP, { steps: { read: { passWhen: { rule: 'decision', field: 'nope', passing: ['pass'] } } } }), 'invalid', /steps\.read\.passWhen\.field/);
  // A reviewer that passes on its contract never fails: its fail arrow no longer fits.
  refused(() => put(SHOP, { steps: { read: { passWhen: { rule: 'contract' } } } }), 'invalid', /steps\.read\.on\.fail/);
  // A new pass rule compiles its own proof.
  const two = put(SHOP, { steps: { read: { passWhen: { rule: 'decision', field: 'verdict', passing: ['pass', 'changes_requested'] } } } });
  assert.deepEqual(two.effective.steps[2]!.proof, [{ id: 'review_verdict', field: 'verdict', equals: 'pass', passing: ['pass', 'changes_requested'] }]);
  deleteProjectAdjustment(SHOP, FLOW.id, null);
  // A project without a reviewer agent: the pipeline does not run there.
  refused(() => put(SOLO, { steps: { write: { instructions: 'Solo.' } } }), 'invalid', /no reviewer agent in this project/);
});

test('a root freezes its project\'s adjusted pipeline; another project\'s root the pipeline as it is', () => {
  put(SHOP, { steps: { write: { instructions: 'Write it for the shop.' } } });
  const shop = root('shop.coder', SHOP);
  const plain = root('plain.coder', PLAIN);
  assert.equal(pendingRootDefinitionOf(shop)?.steps[0]?.instructions, 'Write it for the shop.');
  start(shop.id);
  start(plain.id);
  const frozen = (id: string) => JSON.parse(dbApi.getChainPipeline(id)!.definition) as typeof FLOW;
  assert.equal(frozen(shop.id).steps[0]!.instructions, 'Write it for the shop.');
  assert.equal(frozen(plain.id).steps[0]!.instructions, 'Write it.');
  // A later change of the adjustment leaves the started chain as it froze.
  put(SHOP, { steps: { write: { instructions: 'Changed since.' } } });
  assert.equal(frozen(shop.id).steps[0]!.instructions, 'Write it for the shop.');
  deleteProjectAdjustment(SHOP, FLOW.id, null);
});

test('agent < pipeline step < project adjustment < series plan < task', () => {
  put(SHOP, { steps: { write: { model: 'haiku' } } });
  const task = root('shop.coder', SHOP);
  start(task.id);
  const started = dbApi.getTask(task.id)!;
  assert.equal(resolveRoleSpec(started).model, 'haiku', 'the project\'s adjustment wins over the pipeline step');
  assert.equal(resolveRoleSpec(root('plain.coder', PLAIN), pendingRootDefinitionOf(root('plain.coder', PLAIN))).model, 'sonnet');

  const seriesId = randomUUID();
  dbApi.setSeriesRole(seriesId, 'code', null, 'opus');
  const planned = root('shop.coder', SHOP, { seriesId });
  start(planned.id);
  assert.equal(resolveRoleSpec(dbApi.getTask(planned.id)!).model, 'opus', 'the series plan wins over the adjustment');
  dbApi.updateTask(planned.id, { modelOverride: 'sonnet' });
  assert.equal(resolveRoleSpec(dbApi.getTask(planned.id)!).model, 'sonnet', 'the task\'s own wins over all');
  deleteProjectAdjustment(SHOP, FLOW.id, null);
});

test('a pipeline change the adjustment no longer fits: kept, reported, and the root is blocked rather than started without it', () => {
  put(SHOP, { steps: { polish: { instructions: 'Polish it for the shop.' } } });
  const v2 = updateKanbanPipeline(FLOW.id, {
    steps: [{ ...steps[0], on: { pass: 'read' } }, steps[2]],
  }, null, noCatalogue).definition;
  const unfit = unfitAdjustments(v2);
  assert.equal(unfit.length, 1);
  assert.equal(unfit[0]!.project, SHOP);
  assert.match(JSON.stringify(unfit[0]!.issues), /steps.*polish.*no step of this id any more/);
  // Never dropped: still stored, and listed with why.
  assert.deepEqual(getAdjustment(SHOP, FLOW.id)?.steps, { polish: { instructions: 'Polish it for the shop.' } });
  assert.equal(listProjectAdjustments(SHOP, null)[0]!.issues.length, 1);
  assert.equal(readProjectAdjustment(SHOP, FLOW.id, null).effective, null);

  const blocked = root('shop.coder', SHOP);
  const pending = pendingRootOf(blocked);
  assert.ok(pending && 'unresolvedPipelineId' in pending);
  assert.equal(pending.adjustmentProject, SHOP);
  blockIfPipelineUnresolved(blocked, pending.unresolvedPipelineId, pending.templateStep, pending.adjustmentProject);
  const row = dbApi.getTask(blocked.id)!;
  assert.equal(row.status, 'BLOCKED');
  assert.equal(decodeDaemonMessage(row.blocked_reason_code)?.code, 'kanban_pipeline_adjustment_unfit');
  // Another project starts on v2 as usual.
  assert.equal(pendingRootDefinitionOf(root('plain.coder', PLAIN))?.version, 2);
  // Resetting the adjustment lets the project follow the pipeline again.
  deleteProjectAdjustment(SHOP, FLOW.id, null);
  assert.equal(pendingRootDefinitionOf(root('shop.coder', SHOP))?.version, 2);
});

test('a pipeline\'s own landing stays under a project\'s step patch, and freezes with the root', () => {
  createKanbanPipeline({ id: 'kept', name: 'Kept', steps, landing: { branch: 'job', finish: 'keep' } }, null, noCatalogue);
  const adjusted = putProjectAdjustment(SHOP, 'kept', { steps: { write: { instructions: 'Mine.' } } }, null, noCatalogue);
  assert.deepEqual(adjusted.effective.landing, { branch: 'job', finish: 'keep' });
  const id = randomUUID();
  dbApi.createTask(id, 'part', 'shop.coder', { type: 'code', pipeline: 'kept', project: SHOP });
  start(id);
  const frozen = JSON.parse(dbApi.getChainPipeline(id)!.definition) as { landing?: unknown; steps: { instructions: string }[] };
  assert.deepEqual([frozen.landing, frozen.steps[0]!.instructions], [{ branch: 'job', finish: 'keep' }, 'Mine.']);
  // A built-in root freezes the built-in as it is: no landing.
  const builtin = randomUUID();
  dbApi.createTask(builtin, 'part', 'shop.coder', { type: 'code', pipeline: 'full', project: SHOP });
  start(builtin);
  assert.equal('landing' in JSON.parse(dbApi.getChainPipeline(builtin)!.definition), false);
});

test('deleting a pipeline removes every project\'s adjustment of it', () => {
  createKanbanPipeline({ id: 'gone', name: 'Gone', steps: [{ id: 'write', agentType: 'coder', repository: 'writes_worktree', terminal: true }] }, null, noCatalogue);
  putProjectAdjustment(SHOP, 'gone', { steps: { write: { instructions: 'Mine.' } } }, null, noCatalogue);
  assert.ok(getAdjustment(SHOP, 'gone'));
  dbApi.deleteKanbanPipeline('gone');
  assert.equal(getAdjustment(SHOP, 'gone'), null);
});
