/**
 * Tests of the user Kanban pipelines' storage and core operations
 * (kanban-pipelines.ts): create, update (versioned), duplicate, delete, list,
 * get, the user-only checks, ownership and visibility, `definitionFor`
 * reading a stored pipeline, and a chain in flight keeping its frozen copy.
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

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-kanban-pipelines-test-'));

const { db, dbApi } = await import('./db.js');
const { definitionFor, isSelfMergePipeline } = await import('./pipeline-modes.js');
const {
  KanbanPipelineError, catalogueModelCheck, createKanbanPipeline, deleteKanbanPipeline, duplicateKanbanPipeline,
  getKanbanPipeline, listKanbanPipelines, updateKanbanPipeline, validateUserPipeline,
} = await import('./kanban-pipelines.js');
const { evaluateDeps } = await import('./merge-gate.js');
const { pipelineDefinitionSchema } = await import('./pipeline-definition.js');
const { backendCatalog, catalogClaimsModel } = await import('./backends/catalog.js');
type Viewer = import('./db.js').DbViewer;

const alice: Viewer = { id: 'alice', isSuperadmin: false, permissions: [] };
const bob: Viewer = { id: 'bob', isSuperadmin: false, permissions: [] };
const auditor: Viewer = { id: 'auditor', isSuperadmin: false, permissions: ['tasks:read:all'] };
const admin: Viewer = { id: 'admin', isSuperadmin: true };

/** Accepts any LLM id: the catalogue of a test home is not the point here. */
const anyModel = () => [];

/** code → review (2 rounds) → merge, no doc. */
function steps(): unknown[] {
  return [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
    {
      id: 'review', kind: 'review', role: 'review', maxIterations: 2,
      output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } },
      proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
      on: { pass: 'merge', fail: 'code' },
    },
    {
      id: 'merge', kind: 'merge', role: 'merge', terminal: true,
      output: { merged_sha: { type: 'git_sha' } }, proof: [{ id: 'merged_sha', field: 'merged_sha' }],
    },
  ];
}

function refused(fn: () => unknown, code: string, pattern?: RegExp): InstanceType<typeof KanbanPipelineError> {
  try { fn(); } catch (error) {
    assert.ok(error instanceof KanbanPipelineError, String(error));
    assert.equal(error.code, code, error.message);
    if (pattern) assert.match(error.message, pattern);
    return error;
  }
  assert.fail(`expected a ${code} refusal`);
}

function reset(): void {
  db.exec('DELETE FROM kanban_pipelines');
}

test('list starts with the three built-ins, read-only copies', () => {
  reset();
  const list = listKanbanPipelines(alice);
  assert.deepEqual(list.map((p) => [p.definition.id, p.builtin]), [['full', true], ['code-self', true], ['code-group', true]]);
  // A copy: changing it cannot alter the shared, frozen built-in.
  list[0]!.definition.name = 'changed';
  assert.equal(definitionFor('full').name, 'Code, review, merge, doc');
  assert.equal(getKanbanPipeline('code-self', bob)?.builtin, true);
});

test('create stores a version 1 owned by the creator, readable through get, list and definitionFor', () => {
  reset();
  const created = createKanbanPipeline({ id: 'no-doc', name: 'No doc', steps: steps() }, alice, { checkModels: anyModel, now: () => 1000 });
  assert.equal(created.definition.version, 1);
  assert.equal(created.definition.builtin, false);
  assert.equal(created.owner_user_id, 'alice');
  assert.equal(created.definition.steps[1]!.maxIterations, 2);
  // Defaults are applied before storing.
  assert.equal(created.definition.steps[0]!.instructions, '');

  const row = dbApi.getKanbanPipeline('no-doc')!;
  assert.deepEqual([row.name, row.version, row.owner_user_id, row.created_at, row.updated_at], ['No doc', 1, 'alice', 1000, 1000]);
  assert.deepEqual(getKanbanPipeline('no-doc', alice)?.definition, created.definition);
  assert.deepEqual(listKanbanPipelines(alice).map((p) => p.definition.id), ['full', 'code-self', 'code-group', 'no-doc']);
  assert.deepEqual(definitionFor('no-doc'), created.definition);
  assert.equal(isSelfMergePipeline('no-doc'), false);
});

test('an id is derived from the name when absent, and never reuses a taken one', () => {
  reset();
  const a = createKanbanPipeline({ name: 'My Flow!', steps: steps() }, alice, { checkModels: anyModel });
  const b = createKanbanPipeline({ name: 'my flow', steps: steps() }, alice, { checkModels: anyModel });
  assert.equal(a.definition.id, 'my-flow');
  assert.equal(b.definition.id, 'my-flow-2');
  // A name that would derive a built-in id gets a free one instead.
  assert.equal(createKanbanPipeline({ name: 'Full', steps: steps() }, alice, { checkModels: anyModel }).definition.id, 'full-2');
  refused(() => createKanbanPipeline({ id: 'my-flow', name: 'Again', steps: steps() }, bob, { checkModels: anyModel }), 'conflict', /already taken/);
});

test('the user-only checks: no built-in id, known roles, LLM ids, and the schema path is named', () => {
  reset();
  const builtinId = refused(() => createKanbanPipeline({ id: 'code-self', name: 'X', steps: steps() }, alice, { checkModels: anyModel }), 'invalid');
  assert.deepEqual(builtinId.issues[0]!.path, ['id']);

  const badRole = steps();
  (badRole[1] as { role: string }).role = 'auditor';
  const role = refused(() => createKanbanPipeline({ id: 'r', name: 'R', steps: badRole }, alice, { checkModels: anyModel }), 'invalid', /steps\.1\.role: unknown role \(expected:/);
  assert.deepEqual(role.issues[0]!.path, ['steps', 1, 'role']);
  assert.doesNotMatch(role.message, /auditor/, 'the refused role is never repeated');

  // A doc runs on the librarian, and only a doc does.
  const docRole = steps();
  (docRole[1] as { role: string }).role = 'doc';
  refused(() => createKanbanPipeline({ id: 'd', name: 'D', steps: docRole }, alice, { checkModels: anyModel }), 'invalid', /steps\.1\.role: only a doc step has the doc role/);
  // A doc step runs on the librarian by default, or on another post.
  const docOnPost = [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'doc' }, terminal: true },
    { id: 'doc', kind: 'doc', role: 'research' },
  ];
  assert.equal(createKanbanPipeline({ id: 'doc-post', name: 'Doc post', steps: docOnPost }, alice, { checkModels: anyModel }).definition.steps[1]!.role, 'research');
  // Another task type's role is fine on any non-doc step.
  const research = steps();
  (research[1] as { role: string }).role = 'research';
  assert.equal(createKanbanPipeline({ id: 'audited', name: 'Audited', steps: research }, alice, { checkModels: anyModel }).definition.steps[1]!.role, 'research');

  const badShape = steps();
  (badShape[2] as { output: unknown }).output = {};
  refused(() => createKanbanPipeline({ id: 's', name: 'S', steps: badShape }, alice, { checkModels: anyModel }), 'invalid', /steps\.2\.proof\.0\.field: proof on a field missing/);

  // The body itself is strict: a version or a built-in flag is the store's to set.
  refused(() => createKanbanPipeline({ id: 'v', name: 'V', version: 7, steps: steps() }, alice), 'invalid', /version/);
  refused(() => createKanbanPipeline({ id: 'Not A Slug', name: 'V', steps: steps() }, alice), 'invalid', /^invalid pipeline: id:/);

  // The model check reports the step and the field.
  const withModel = steps();
  (withModel[1] as Record<string, unknown>).model = 'm1';
  const model = refused(() => createKanbanPipeline({ id: 'm', name: 'M', steps: withModel }, alice, {
    checkModels: (step) => (step.model ? [{ path: ['model'], message: 'not served' }] : []),
  }), 'invalid', /steps\.1\.model: not served/);
  assert.deepEqual(model.issues[0]!.path, ['steps', 1, 'model']);
  assert.equal(dbApi.getKanbanPipeline('m'), undefined);
});

test('the catalogue check refuses an unknown backend, and leaves a model with no backend to task creation', () => {
  const def = validateUserPipeline({ id: 'ok', name: 'Ok', version: 1, builtin: false, steps: steps() });
  const step = { ...def.steps[0]! };
  assert.deepEqual(catalogueModelCheck({ ...step, model: 'some-model' }), []);
  assert.deepEqual(catalogueModelCheck({ ...step, fallbackBackend: 'none' }), []);
  const issues = catalogueModelCheck({ ...step, backend: 'no-such-backend', model: 'x' });
  assert.deepEqual(issues.map((i) => i.path), [['backend']]);
  assert.deepEqual(catalogueModelCheck({ ...step, fallbackBackend: 'no-such-backend' }).map((i) => i.path), [['fallbackBackend']]);
});

test('update increments the version, keeps what is not sent, and refuses a stale version', () => {
  reset();
  createKanbanPipeline({ id: 'flow', name: 'Flow', steps: steps() }, alice, { checkModels: anyModel, now: () => 1 });
  const renamed = updateKanbanPipeline('flow', { name: 'Flow 2' }, alice, { checkModels: anyModel, now: () => 2 });
  assert.equal(renamed.definition.version, 2);
  assert.equal(renamed.definition.name, 'Flow 2');
  assert.equal(renamed.definition.steps.length, 3);
  assert.equal(renamed.created_at, 1);
  assert.equal(renamed.updated_at, 2);

  const twoSteps = [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'doc' }, terminal: true, instructions: 'Keep commits small.' },
    { id: 'doc', kind: 'doc', role: 'doc' },
  ];
  const changed = updateKanbanPipeline('flow', { steps: twoSteps, version: 2 }, alice, { checkModels: anyModel });
  assert.equal(changed.definition.version, 3);
  assert.equal(changed.definition.name, 'Flow 2');
  assert.equal(changed.definition.steps[0]!.instructions, 'Keep commits small.');
  assert.equal(definitionFor('flow').version, 3);

  refused(() => updateKanbanPipeline('flow', { name: 'Late', version: 2 }, alice, { checkModels: anyModel }), 'conflict', /version 3, not 2/);
  // An invalid change leaves the stored version untouched.
  refused(() => updateKanbanPipeline('flow', { steps: [] }, alice, { checkModels: anyModel }), 'invalid', /steps/);
  assert.equal(dbApi.getKanbanPipeline('flow')!.version, 3);
  refused(() => updateKanbanPipeline('flow', { id: 'other' }, alice), 'invalid');
});

test('the built-ins are read-only: update and delete are refused, duplicate is the way', () => {
  reset();
  refused(() => updateKanbanPipeline('full', { name: 'Mine' }, admin), 'forbidden', /duplicate it/);
  refused(() => deleteKanbanPipeline('code-group', admin), 'forbidden');
  const copy = duplicateKanbanPipeline('full', {}, alice, { checkModels: anyModel });
  assert.equal(copy.definition.id, 'full-copy');
  assert.equal(copy.definition.name, 'Code, review, merge, doc (copy)');
  assert.equal(copy.definition.version, 1);
  assert.equal(copy.definition.builtin, false);
  assert.equal(copy.owner_user_id, 'alice');
  assert.deepEqual(copy.definition.steps, definitionFor('full').steps);
  assert.equal(duplicateKanbanPipeline('full', undefined, alice, { checkModels: anyModel }).definition.id, 'full-copy-2');
  // The grouped built-in, with its pilot-made job step, passes the user checks as it is.
  assert.equal(duplicateKanbanPipeline('code-group', { id: 'parts', name: 'Parts' }, bob, { checkModels: anyModel }).definition.steps.length, 2);
});

test('a pipeline\'s landing is stored, kept by an update that does not send it, removed by null, and copied by a duplicate', () => {
  reset();
  const opts = { checkModels: anyModel };
  const created = createKanbanPipeline({ id: 'flow', name: 'Flow', steps: steps(), landing: { branch: 'job', finish: 'keep' } }, alice, opts);
  assert.deepEqual(created.definition.landing, { branch: 'job', finish: 'keep' });
  assert.deepEqual(getKanbanPipeline('flow', alice)!.definition.landing, { branch: 'job', finish: 'keep' });
  assert.deepEqual(updateKanbanPipeline('flow', { name: 'Flow 2' }, alice, opts).definition.landing, { branch: 'job', finish: 'keep' });
  assert.deepEqual(duplicateKanbanPipeline('flow', { id: 'flow-b' }, alice, opts).definition.landing, { branch: 'job', finish: 'keep' });
  assert.deepEqual(updateKanbanPipeline('flow', { landing: { branch: 'target' } }, alice, opts).definition.landing, { branch: 'target' });
  assert.equal('landing' in updateKanbanPipeline('flow', { landing: null }, alice, opts).definition, false);
  // A refusal is located, and leaves the stored version untouched.
  const error = refused(() => updateKanbanPipeline('flow', { landing: { branch: 'target', finish: 'merge' } }, alice, opts), 'invalid');
  assert.deepEqual(error.issues.map((i) => i.path.join('.')), ['landing.finish']);
  const notes = [{ id: 'note', agentType: 'coder', repository: 'none', terminal: true }];
  const none = refused(() => createKanbanPipeline({ name: 'Notes', steps: notes, landing: { branch: 'job' } }, alice, opts), 'invalid');
  assert.deepEqual(none.issues.map((i) => i.path.join('.')), ['landing']);
  // A dry run answers it too, as a proposal shows it.
  assert.deepEqual(createKanbanPipeline({ name: 'Dry', steps: steps(), landing: { branch: 'job' } }, alice, { ...opts, dryRun: true }).definition.landing, { branch: 'job' });
});

test('duplicate of a user pipeline: a new id, version 1, owned by whoever duplicates it', () => {
  reset();
  createKanbanPipeline({ id: 'flow', name: 'Flow', steps: steps() }, alice, { checkModels: anyModel });
  updateKanbanPipeline('flow', { name: 'Flow v2' }, alice, { checkModels: anyModel });
  const copy = duplicateKanbanPipeline('flow', { id: 'flow-b' }, admin, { checkModels: anyModel });
  assert.equal(copy.definition.version, 1);
  assert.equal(copy.definition.name, 'Flow v2 (copy)');
  assert.equal(copy.owner_user_id, 'admin');
  refused(() => duplicateKanbanPipeline('flow', { id: 'code-self' }, alice), 'invalid');
  // A pipeline the caller cannot see cannot be duplicated either.
  refused(() => duplicateKanbanPipeline('flow', {}, bob), 'not_found');
});

test('ownership: the owner reads and writes, another account sees nothing, tasks:read:all reads only', () => {
  reset();
  createKanbanPipeline({ id: 'private', name: 'Private', steps: steps() }, alice, { checkModels: anyModel });

  assert.equal(getKanbanPipeline('private', bob), null);
  assert.equal(listKanbanPipelines(bob).some((p) => p.definition.id === 'private'), false);
  refused(() => updateKanbanPipeline('private', { name: 'Mine now' }, bob), 'not_found');
  refused(() => deleteKanbanPipeline('private', bob), 'not_found');

  assert.equal(getKanbanPipeline('private', auditor)?.owner_user_id, 'alice');
  assert.equal(listKanbanPipelines(auditor).some((p) => p.definition.id === 'private'), true);
  refused(() => updateKanbanPipeline('private', { name: 'Audited' }, auditor), 'forbidden', /another account/);
  refused(() => deleteKanbanPipeline('private', auditor), 'forbidden');

  // A superadmin, and an internal unscoped caller, may change it.
  assert.equal(updateKanbanPipeline('private', { name: 'By admin' }, admin, { checkModels: anyModel }).definition.version, 2);
  assert.equal(updateKanbanPipeline('private', { name: 'By daemon' }, null, { checkModels: anyModel }).owner_user_id, 'alice');

  // A row created by an unscoped caller has no owner: only "see all" shows it.
  createKanbanPipeline({ id: 'system', name: 'System', steps: steps() }, null, { checkModels: anyModel });
  assert.equal(getKanbanPipeline('system', alice), null);
  assert.equal(getKanbanPipeline('system', auditor)?.owner_user_id, null);
  refused(() => deleteKanbanPipeline('system', auditor), 'forbidden');

  deleteKanbanPipeline('private', alice);
  assert.equal(getKanbanPipeline('private', alice), null);
  refused(() => deleteKanbanPipeline('private', alice), 'not_found');
});

test('a stored row that no longer passes the schema is not trusted', () => {
  reset();
  createKanbanPipeline({ id: 'flow', name: 'Flow', steps: steps() }, alice, { checkModels: anyModel });
  db.prepare(`UPDATE kanban_pipelines SET definition = ? WHERE id = 'flow'`).run('{"id":"flow","steps":[]}');
  assert.equal(getKanbanPipeline('flow', alice), null);
  assert.equal(listKanbanPipelines(alice).length, 3);
  assert.equal(definitionFor('flow').id, 'full');
  // Its owner can repair it by sending the steps again, not by renaming it.
  refused(() => updateKanbanPipeline('flow', { name: 'Renamed' }, alice), 'invalid', /send the steps again/);
  assert.equal(updateKanbanPipeline('flow', { steps: steps() }, alice, { checkModels: anyModel }).definition.version, 2);
  assert.equal(definitionFor('flow').id, 'flow');

  // A row claiming another id, or a built-in, never resolves.
  const forged = { ...definitionFor('flow'), id: 'elsewhere' };
  db.prepare(`UPDATE kanban_pipelines SET definition = ? WHERE id = 'flow'`).run(JSON.stringify(forged));
  assert.equal(definitionFor('flow').id, 'full');
});

test('deleting or changing a pipeline leaves a started chain on its frozen copy', () => {
  reset();
  createKanbanPipeline({ id: 'flow', name: 'Flow', steps: steps() }, alice, { checkModels: anyModel });

  const root = randomUUID();
  dbApi.createTask(root, 'root', 'tester', { type: 'code', pipeline: 'flow' });
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'tester', 'kanban pipelines');
  dbApi.assignTaskMission(root, missionId);
  const copy = dbApi.getChainPipeline(root);
  assert.equal(copy?.pipeline_id, 'flow');
  assert.equal(copy?.version, 1);

  updateKanbanPipeline('flow', { name: 'Flow v2', steps: steps().slice(0, 1).map((s) => ({ ...(s as object), on: {}, terminal: true })) }, alice, { checkModels: anyModel });
  deleteKanbanPipeline('flow', alice);
  assert.equal(definitionFor('flow').id, 'full');

  const chain = dbApi.chainDefinitionOf(dbApi.getTask(root)!);
  assert.equal(chain.source, 'frozen');
  assert.equal(chain.definition.id, 'flow');
  assert.equal(chain.definition.version, 1);
  assert.deepEqual(chain.definition.steps.map((s) => s.id), ['code', 'review', 'merge']);
  assert.equal(chain.definition.steps[1]!.maxIterations, 2);
});

test('the dependency gate keeps its built-in lookup: editing or deleting a user pipeline never moves it', () => {
  reset();
  const PASS = 'verdict: pass';
  const codeDep = (pipeline: string) => ({
    id: 'c1', type: 'code' as const, status: 'DONE' as const, done_comment: 'done', pipeline,
    branch_name: 'timon/task/c1', worktree_path: '/wt/c1', merged_commit_sha: null, verification_root_id: null,
  });
  const review = { id: 'r1', type: 'review' as const, status: 'DONE' as const, done_comment: PASS, iteration: 1, verification_root_id: 'c1' };
  const merge = { id: 'm1', type: 'merge' as const, status: 'DONE' as const, done_comment: null, deps: '["r1"]', verification_root_id: 'c1' };
  const gate = (pipeline: string, ...chain: object[]) => {
    const dep = codeDep(pipeline);
    return evaluateDeps({ type: 'chore', deps: '["c1"]' }, (id) => (id === 'c1' ? dep : undefined), () => [dep, ...chain] as never);
  };
  const solo = () => [{ id: 'code', kind: 'code', role: 'code', terminal: true }];

  createKanbanPipeline({ id: 'flow', name: 'Flow', steps: steps() }, alice, { checkModels: anyModel });
  // `definitionFor` follows the live row; the gate does not.
  assert.equal(definitionFor('flow').id, 'flow');
  assert.equal(gate('flow').ok, false, 'waits for the merge');
  assert.equal(gate('flow', review).ok, false, 'a passing review is not the merge');
  assert.deepEqual(gate('flow', review, merge), { ok: true });

  // Edited into a code-only pipeline: had the gate followed it, DONE alone
  // would release the dependent before any merge.
  updateKanbanPipeline('flow', { steps: solo() }, alice, { checkModels: anyModel });
  assert.equal(definitionFor('flow').steps.length, 1);
  assert.equal(gate('flow').ok, false, 'still waits after the edit');
  assert.deepEqual(gate('flow', review, merge), { ok: true });

  deleteKanbanPipeline('flow', alice);
  assert.equal(gate('flow').ok, false, 'still waits after the delete');
  assert.deepEqual(gate('flow', review, merge), { ok: true });

  // A user pipeline created code-only is held the same way in this part.
  createKanbanPipeline({ id: 'solo', name: 'Solo', steps: solo() }, alice, { checkModels: anyModel });
  assert.equal(gate('solo').ok, false);

  // The built-ins are unchanged: code-self and code-group release on DONE,
  // full waits for the merge.
  assert.deepEqual(gate('code-self'), { ok: true });
  assert.deepEqual(gate('code-group'), { ok: true });
  assert.equal(gate('full').ok, false);
  assert.deepEqual(gate('full', review, merge), { ok: true });
});

/** code (self-merge, merged_sha proof) as the only step. */
function selfMergeSteps(): unknown[] {
  return [{
    id: 'code', kind: 'code', role: 'code', terminal: true,
    output: { merged_sha: { type: 'git_sha' } }, proof: [{ id: 'merged_sha', field: 'merged_sha' }],
  }];
}

/** A root code task naming `pipeline`, started (so its copy is frozen) unless told otherwise. */
function rootTask(pipeline: string, started = true): string {
  const id = randomUUID();
  dbApi.createTask(id, 'root', 'tester', { type: 'code', pipeline });
  if (started) {
    const missionId = randomUUID();
    dbApi.createMission(missionId, 'tester', 'kanban pipelines');
    dbApi.assignTaskMission(id, missionId);
  }
  return id;
}

test('closing a root follows its frozen copy: editing or deleting the pipeline never moves the sha guard', () => {
  reset();
  // A self-merging user pipeline: its started roots need their own merge sha.
  createKanbanPipeline({ id: 'self', name: 'Self', steps: selfMergeSteps() }, alice, { checkModels: anyModel });
  const editedAway = rootTask('self');
  const deletedAway = rootTask('self');
  // A pipeline that lands through a merge step: its started roots close without one.
  createKanbanPipeline({ id: 'flow', name: 'Flow', steps: steps() }, alice, { checkModels: anyModel });
  const editedInto = rootTask('flow');

  // Edited after the roots started: self stops asking for the sha, flow starts.
  updateKanbanPipeline('self', { steps: steps() }, alice, { checkModels: anyModel });
  updateKanbanPipeline('flow', { steps: selfMergeSteps() }, alice, { checkModels: anyModel });

  dbApi.updateTaskStatus(editedAway, 'DONE', { doneComment: 'done' });
  assert.equal(dbApi.getTask(editedAway)?.status, 'BLOCKED', 'the frozen self-merge still needs the sha');
  dbApi.updateTaskStatus(editedInto, 'DONE', { doneComment: 'done' });
  assert.equal(dbApi.getTask(editedInto)?.status, 'DONE', 'the frozen flow lands through its merge step');

  deleteKanbanPipeline('self', alice);
  dbApi.updateTaskStatus(deletedAway, 'DONE', { doneComment: 'done' });
  assert.equal(dbApi.getTask(deletedAway)?.status, 'BLOCKED', 'deleting the pipeline does not drop the guard');
  const sha = 'a'.repeat(40);
  dbApi.updateTaskStatus(deletedAway, 'DONE', { doneComment: `merged ${sha}` });
  assert.equal(dbApi.getTask(deletedAway)?.status, 'DONE');
  assert.equal(dbApi.getTask(deletedAway)?.merged_commit_sha, sha);
});

test('closing a row with no frozen copy never reads a user pipeline\'s live row', () => {
  reset();
  createKanbanPipeline({ id: 'self', name: 'Self', steps: selfMergeSteps() }, alice, { checkModels: anyModel });
  // Not started: no copy. The legacy guard reads the built-ins only, so a
  // user id is held like `full` (no own sha), whatever its row says now.
  assert.equal(isSelfMergePipeline('self'), false);
  const notStarted = rootTask('self', false);
  assert.equal(dbApi.getChainPipeline(notStarted), undefined);
  dbApi.updateTaskStatus(notStarted, 'DONE', { doneComment: 'done' });
  assert.equal(dbApi.getTask(notStarted)?.status, 'DONE');
  const chain = dbApi.chainDefinitionOf(dbApi.getTask(notStarted)!);
  assert.deepEqual([chain.source, chain.definition.id], ['fallback', 'full']);
});

test('a user pipeline is a free graph: branches, forward fails, loops and two steps of a kind are stored', () => {
  reset();
  const opts = { checkModels: anyModel };
  // review: pass → merge but timeout → doc, two forward targets.
  const divergent = [...steps(), { id: 'doc', kind: 'doc', role: 'doc' }];
  (divergent[2] as Record<string, unknown>).on = { pass: 'doc' };
  (divergent[1] as { on: Record<string, string> }).on.timeout = 'doc';
  createKanbanPipeline({ id: 'split', name: 'Split', steps: divergent }, alice, opts);

  // review: fail goes forward, to the doc.
  const failForward = [...steps(), { id: 'doc', kind: 'doc', role: 'doc' }];
  (failForward[2] as Record<string, unknown>).on = { pass: 'doc' };
  (failForward[1] as { on: Record<string, string> }).on = { pass: 'merge', fail: 'doc' };
  createKanbanPipeline({ id: 'ff', name: 'FF', steps: failForward }, alice, opts);

  // Two reviews, the second one's pass leading back to the first, bounded by a visit budget.
  const [code, review, merge] = steps() as Record<string, unknown>[];
  const twice = createKanbanPipeline({ id: 'twice', name: 'Twice', steps: [
    { ...code, maxVisits: 4, on: { pass: 'review-a' } },
    { ...review, id: 'review-a', on: { pass: 'review-b', fail: 'code' } },
    { ...review, id: 'review-b', on: { pass: 'merge', fail: 'review-a' } },
    merge,
  ] }, alice, opts);
  assert.deepEqual(twice.definition.steps.map((s) => s.kind), ['code', 'review', 'review', 'merge']);
  assert.equal(twice.definition.steps[0]!.maxVisits, 4);

  for (const id of ['full', 'code-self', 'code-group']) {
    assert.equal(pipelineDefinitionSchema.safeParse(definitionFor(id)).success, true, id);
    // Every built-in duplicates into a user pipeline the checks accept.
    assert.equal(duplicateKanbanPipeline(id, {}, alice, opts).builtin, false, id);
  }
});

test('a user pipeline must be walkable and keep its kinds\' behaviours; each refusal names its step', () => {
  reset();
  const opts = { checkModels: anyModel };
  // code has no pass: the review and the terminal merge are never reached.
  const stalled = steps();
  (stalled[0] as Record<string, unknown>).on = {};
  const missing = refused(() => createKanbanPipeline({ id: 'stall', name: 'Stall', steps: stalled }, alice, opts), 'invalid',
    /steps\.1\.id: no transition leads to this step from the entry step/);
  assert.deepEqual(missing.issues.map((i) => i.path), [['steps', 0, 'on'], ['steps', 1, 'id'], ['steps', 2, 'id']]);

  // A doc step sits anywhere on the graph: after the terminal step and back
  // to the code step for another round, or as the terminal step itself.
  const docLoop = [...steps(), { id: 'doc', kind: 'doc', role: 'doc', on: { pass: 'code' } }];
  (docLoop[2] as Record<string, unknown>).on = { pass: 'doc' };
  createKanbanPipeline({ id: 'doc-loop', name: 'Doc loop', steps: docLoop }, alice, opts);
  deleteKanbanPipeline('doc-loop', alice);
  createKanbanPipeline({ id: 'doc-last', name: 'Doc last', steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'doc' } },
    { id: 'doc', kind: 'doc', role: 'doc', terminal: true },
  ] }, alice, opts);
  deleteKanbanPipeline('doc-last', alice);
  const twoDocs = [...steps(), { id: 'doc', kind: 'doc', role: 'doc', on: { pass: 'notes' } }, { id: 'notes', kind: 'doc', role: 'doc' }];
  (twoDocs[2] as Record<string, unknown>).on = { pass: 'doc' };
  createKanbanPipeline({ id: 'two-docs', name: 'Two docs', steps: twoDocs }, alice, opts);
  deleteKanbanPipeline('two-docs', alice);
  // A person who approves the doc may still send it back.
  const approvedDoc = [...steps(), { id: 'doc', kind: 'doc', role: 'doc', proof: [{ id: 'approved_by_human' }], on: { fail: 'review' } }];
  (approvedDoc[2] as Record<string, unknown>).on = { pass: 'doc' };
  createKanbanPipeline({ id: 'doc-approved', name: 'Doc approved', steps: approvedDoc }, alice, opts);
  deleteKanbanPipeline('doc-approved', alice);

  // A refused review never leads to a merge: the merge gate would refuse it.
  const failToMerge = steps();
  (failToMerge[1] as { on: Record<string, string> }).on = { pass: 'merge', fail: 'merge' };
  refused(() => createKanbanPipeline({ id: 'f2m', name: 'F2M', steps: failToMerge }, alice, opts), 'invalid',
    /steps\.1\.on\.fail: a refused review never leads to a merge step/);
  assert.equal(dbApi.listKanbanPipelines().length, 0);

  // The same refusals on update, which leaves the stored version untouched.
  createKanbanPipeline({ id: 'flow', name: 'Flow', steps: steps() }, alice, opts);
  refused(() => updateKanbanPipeline('flow', { steps: stalled }, alice, opts), 'invalid', /steps\.1\.id: /);
  refused(() => updateKanbanPipeline('flow', { steps: failToMerge }, alice, opts), 'invalid', /steps\.1\.on\.fail: /);
  assert.equal(dbApi.getKanbanPipeline('flow')!.version, 1);

  // A job step stands outside the part's graph: code-group's grouped merge
  // duplicates as it is.
  const grouped = duplicateKanbanPipeline('code-group', {}, alice, opts);
  assert.deepEqual(grouped.definition.steps.map((s) => [s.kind, s.scope]), [['code', 'part'], ['merge', 'job']]);
  createKanbanPipeline({ id: 'group', name: 'Group', steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
    { ...(steps()[1] as object), terminal: true, on: { fail: 'code' } },
    { id: 'group-merge', kind: 'merge', role: 'merge', scope: 'job', createdBy: 'pilot' },
  ] }, alice, opts);
});

test('backend and model refusals name the field but never echo the value', () => {
  const secret = 'sk-ant-api03-DUMMYCREDENTIAL0123456789';
  const leaks = (error: InstanceType<typeof KanbanPipelineError>) =>
    error.message.includes(secret) || JSON.stringify(error.issues).includes(secret) || String(error.stack).includes('DUMMYCREDENTIAL');

  const asBackend = steps();
  Object.assign(asBackend[1] as object, { backend: secret });
  const asFallback = steps();
  Object.assign(asFallback[2] as object, { fallbackBackend: secret });
  for (const [list, path] of [[asBackend, ['steps', 1, 'backend']], [asFallback, ['steps', 2, 'fallbackBackend']]] as const) {
    const error = refused(() => createKanbanPipeline({ id: 'leak', name: 'Leak', steps: list }, alice), 'invalid', /unknown backend/);
    assert.deepEqual(error.issues.map((i) => i.path), [path]);
    assert.equal(leaks(error), false, error.message);
  }

  // A value that is not one token fails the schema: same rule.
  const spaced = steps();
  Object.assign(spaced[1] as object, { model: `${secret} extra` });
  const schemaError = refused(() => createKanbanPipeline({ id: 'leak', name: 'Leak', steps: spaced }, alice), 'invalid');
  assert.deepEqual(schemaError.issues.map((i) => i.path), [['steps', 1, 'model']]);
  assert.equal(leaks(schemaError), false, schemaError.message);

  // A model a catalogued backend does not serve, when this home has one with a model list.
  const listed = backendCatalog().find((b) => b.models.length > 0 && !catalogClaimsModel(b.id, secret));
  if (listed) {
    const asModel = steps();
    Object.assign(asModel[1] as object, { backend: listed.id, model: secret });
    const error = refused(() => createKanbanPipeline({ id: 'leak', name: 'Leak', steps: asModel }, alice), 'invalid', /model not served/);
    assert.deepEqual(error.issues.map((i) => i.path), [['steps', 1, 'model']]);
    assert.equal(leaks(error), false, error.message);
  }
  // The check itself, with no catalogue dependency.
  const step = validateUserPipeline({ id: 'ok', name: 'Ok', version: 1, builtin: false, steps: steps() }).steps[0]!;
  for (const issue of catalogueModelCheck({ ...step, backend: secret, fallbackBackend: secret })) {
    assert.equal(issue.message.includes(secret), false);
  }
  assert.equal(dbApi.getKanbanPipeline('leak'), undefined);
});

test('a step a person approves may fail back: their request for changes takes it; without the approval it never fails', () => {
  const opts = { checkModels: anyModel };
  const approved = steps() as Record<string, unknown>[];
  approved[2]!.proof = [...(approved[2]!.proof as unknown[]), { id: 'approved_by_human' }];
  approved[2]!.on = { fail: 'code' };
  const created = createKanbanPipeline({ id: 'approved-merge', name: 'Approved merge', steps: approved }, alice, opts);
  assert.deepEqual(created.definition.steps[2]!.on, { fail: 'code' });
  assert.deepEqual(created.definition.steps[2]!.proof.at(-1), { id: 'approved_by_human' });

  const plain = steps() as Record<string, unknown>[];
  plain[2]!.on = { fail: 'code' };
  refused(() => createKanbanPipeline({ id: 'failing-merge', name: 'Failing merge', steps: plain }, alice, opts), 'invalid',
    /steps\.2\.on\.fail: a merge step never fails: only a review step, or a step a person approves, has a fail transition/);
  deleteKanbanPipeline('approved-merge', alice);
});

/** The steps above, then a job that opens a pull request and waits for its merge. */
function githubSteps(): unknown[] {
  return [
    ...steps(),
    { id: 'pr', kind: 'open_pr', role: 'merge', scope: 'job', createdBy: 'pilot' },
    { id: 'checks', kind: 'wait_checks', scope: 'job', proof: [{ id: 'checks_green' }], onFail: 'repair' },
    { id: 'merged', kind: 'wait_remote_merge', scope: 'job', proof: [{ id: 'pr_merged' }] },
  ];
}

test('a user pipeline with GitHub steps is stored with who allowed its remote writes', () => {
  reset();
  for (const [id, name] of [['alice', 'Alice Martin'], ['bob', 'Bob Stone']] as const) {
    db.prepare('INSERT OR IGNORE INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, 1)').run(id, `${id}@example.test`, name, 'x');
  }
  const opts = { checkModels: anyModel, now: () => 1_000 };
  const created = createKanbanPipeline({ id: 'to-forge', name: 'To the forge', steps: githubSteps() }, alice, opts);
  assert.deepEqual(created.definition.remoteWrites, { userId: 'alice', name: 'Alice Martin', at: 1_000, steps: ['pr'] });
  assert.deepEqual(getKanbanPipeline('to-forge', alice)?.definition.remoteWrites, created.definition.remoteWrites);
  // The wait steps carry no role, as stored and read back.
  assert.equal(getKanbanPipeline('to-forge', alice)?.definition.steps.at(-1)?.role, undefined);

  // Not settable from the body: the create, update and duplicate bodies refuse the field.
  const forged = { userId: 'bob', name: 'Bob Stone', at: 1 };
  refused(() => createKanbanPipeline({ id: 'forged', name: 'Forged', steps: githubSteps(), remoteWrites: forged }, alice, opts), 'invalid', /remoteWrites/);
  refused(() => updateKanbanPipeline('to-forge', { remoteWrites: forged }, alice, opts), 'invalid', /remoteWrites/);
  // Nor through a step.
  const smuggled = githubSteps();
  (smuggled[3] as Record<string, unknown>).remoteWrites = forged;
  refused(() => createKanbanPipeline({ id: 'smuggled', name: 'Smuggled', steps: smuggled }, alice, opts), 'invalid');

  // An edit by someone else keeps the first decision, by the admin included.
  const renamed = updateKanbanPipeline('to-forge', { name: 'Renamed' }, admin, { ...opts, now: () => 2_000 });
  assert.deepEqual(renamed.definition.remoteWrites, { userId: 'alice', name: 'Alice Martin', at: 1_000, steps: ['pr'] });

  // Removing open_pr drops the record; adding it back records the writer anew.
  const local = updateKanbanPipeline('to-forge', { steps: steps() }, alice, { ...opts, now: () => 3_000 });
  assert.equal(local.definition.remoteWrites, undefined);
  const again = updateKanbanPipeline('to-forge', { steps: githubSteps() }, alice, { ...opts, now: () => 4_000 });
  assert.deepEqual(again.definition.remoteWrites, { userId: 'alice', name: 'Alice Martin', at: 4_000, steps: ['pr'] });

  // A duplicate keeps the steps and resets the record to whoever duplicates.
  const bobAdmin: Viewer = { id: 'bob', isSuperadmin: true };
  const copy = duplicateKanbanPipeline('to-forge', { id: 'bobs-copy' }, bobAdmin, { ...opts, now: () => 5_000 });
  assert.equal(copy.definition.steps.some((s) => s.kind === 'open_pr'), true);
  assert.deepEqual(copy.definition.remoteWrites, { userId: 'bob', name: 'Bob Stone', at: 5_000, steps: ['pr'] });

  // The operator (no account behind the caller) is recorded with no user.
  const operator = createKanbanPipeline({ id: 'operator', name: 'Operator', steps: githubSteps() }, null, opts);
  assert.deepEqual(operator.definition.remoteWrites, { userId: null, name: '', at: 1_000, steps: ['pr'] });

  // A pipeline that never writes on the forge records nothing.
  assert.equal(createKanbanPipeline({ id: 'local-only', name: 'Local', steps: steps() }, alice, opts).definition.remoteWrites, undefined);
});

test('a step may name an agent that exists; an unknown one is a field error that never repeats the name', async () => {
  reset();
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { agentDir, agentConfig } = await import('./paths.js');
  mkdirSync(agentDir('test-reviewer'), { recursive: true });
  writeFileSync(agentConfig('test-reviewer'), JSON.stringify({ name: 'test-reviewer', project: 'acme' }));
  const named = steps() as Record<string, unknown>[];
  named[1]!.agent = 'test-reviewer';
  // Its repository is judged by its own check (`pipeline-step-runner.test.ts`).
  const created = createKanbanPipeline({ id: 'named', name: 'Named', steps: named }, alice, { checkModels: anyModel, agentRepository: () => true });
  assert.equal(created.definition.steps[1]!.agent, 'test-reviewer');
  assert.equal(created.definition.steps[1]!.role, 'review');

  const ghost = steps() as Record<string, unknown>[];
  ghost[1]!.agent = 'ghost-agent-x';
  const error = refused(() => createKanbanPipeline({ id: 'ghost', name: 'Ghost', steps: ghost }, alice, { checkModels: anyModel }),
    'invalid', /steps\.1\.agent: unknown agent/);
  assert.deepEqual(error.issues.map((i) => i.path), [['steps', 1, 'agent']]);
  assert.equal(error.message.includes('ghost-agent-x'), false, 'the name is not echoed');
  assert.equal(dbApi.getKanbanPipeline('ghost'), undefined);
  // The check can be replaced (a caller with its own agent list).
  const ok = createKanbanPipeline({ id: 'ghost', name: 'Ghost', steps: ghost }, alice, { checkModels: anyModel, agentKnown: () => true });
  assert.equal(ok.definition.steps[1]!.agent, 'ghost-agent-x');
});
