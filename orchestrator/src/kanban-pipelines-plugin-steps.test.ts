/**
 * Tests of the plugin step kinds and proofs on the store side
 * (kanban-step-registry.ts, kanban-pipelines.ts): what a plugin may register,
 * a definition naming a kind is saved only while some plugin provides it,
 * its config and output are checked against the declaration, and the store
 * records which plugin, at which version, provides each extension.
 *
 * The database is opened in a temporary TIMON_HOME: the imports are therefore
 * dynamic, AFTER the environment is set.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-kanban-plugin-steps-test-'));

const { db } = await import('./db.js');
const {
  KanbanPipelineError, createKanbanPipeline, duplicateKanbanPipeline, getKanbanPipeline, updateKanbanPipeline, writesRemotely,
} = await import('./kanban-pipelines.js');
const {
  registerPluginProof, registerPluginStepKind, registeredStepKind, resetStepRegistryForTests, StepRegistryError,
  withPluginRecord, listRegisteredStepKinds,
} = await import('./kanban-step-registry.js');
type Viewer = import('./db.js').DbViewer;

const alice: Viewer = { id: 'alice', isSuperadmin: false, permissions: [] };
const anyModel = () => [];

const KIND = {
  id: 'post_summary', label: 'Post a summary', scope: 'job',
  configFields: { title: { type: 'text', label: 'Title' }, tone: { type: 'enum', values: ['short', 'long'], required: false } },
  outputFields: { posted: { type: 'boolean' } },
  proofs: [{ id: 'is_true', field: 'posted' }],
} as const;
const PROOF = { id: 'is_true', label: 'Is true', fieldType: 'boolean' } as const;

function register(pluginId = 'acme-notes', version = '1.2.0') {
  const kind = registerPluginStepKind(pluginId, version, KIND, async () => ({ outcome: 'pass', output: { posted: true } }));
  const proof = registerPluginProof(pluginId, version, PROOF, (value: unknown) => value === true);
  return () => { kind.dispose(); proof.dispose(); };
}

function steps(extra: Record<string, unknown> = {}): unknown[] {
  return [
    { id: 'code', kind: 'code', role: 'code', terminal: true },
    {
      id: 'summary', kind: 'acme-notes:post_summary', scope: 'job',
      output: { posted: { type: 'boolean' } },
      proof: [{ id: 'acme-notes:is_true', field: 'posted' }],
      config: { title: 'Weekly' },
      ...extra,
    },
  ];
}

function refused(fn: () => unknown, pattern: RegExp): void {
  try { fn(); } catch (error) {
    assert.ok(error instanceof KanbanPipelineError, String(error));
    assert.equal(error.code, 'invalid', error.message);
    assert.match(error.message, pattern);
    return;
  }
  assert.fail('expected an invalid refusal');
}

function denied(fn: () => unknown, pattern: RegExp): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof KanbanPipelineError, String(error));
    assert.equal(error.code, 'denied', error.message);
    assert.match(error.message, pattern);
    return true;
  });
}

function reset(): void {
  db.exec('DELETE FROM kanban_pipelines');
  resetStepRegistryForTests();
}

test('a kind is registered under its plugin namespace, once, with a validated declaration', () => {
  reset();
  const { kind, dispose } = registerPluginStepKind('acme-notes', '1.0.0', KIND, () => ({ outcome: 'pass' }));
  assert.equal(kind, 'acme-notes:post_summary');
  assert.equal(registeredStepKind(kind)?.label, 'Post a summary');
  // The kind's own proofs are named in the plugin's namespace.
  assert.deepEqual(registeredStepKind(kind)?.proofs, [{ id: 'acme-notes:is_true', field: 'posted' }]);
  assert.throws(() => registerPluginStepKind('acme-notes', '1.0.0', KIND, () => ({ outcome: 'pass' })),
    (e: unknown) => e instanceof StepRegistryError && e.code === 'conflict');
  dispose();
  assert.equal(registeredStepKind(kind), undefined);
  assert.deepEqual(listRegisteredStepKinds(), []);
});

test('a declaration outside the closed vocabulary or without its function is refused', () => {
  reset();
  const bad: [unknown, unknown][] = [
    [{ ...KIND, scope: 'part' }, () => null],
    [{ ...KIND, configFields: { x: { type: 'json' } } }, () => null],
    [{ ...KIND, configFields: { x: { type: 'enum' } } }, () => null],
    [{ ...KIND, outputFields: { x: { type: 'text', values: ['a'] } } }, () => null],
    [{ ...KIND, id: 'Bad' }, () => null],
    [{ ...KIND, proofs: [{ id: 'is_true', field: 'nope' }] }, () => null],
    [{ ...KIND, timeoutMs: 24 * 3600_000 }, () => null],
    [KIND, 'not a function'],
  ];
  for (const [declaration, run] of bad) {
    assert.throws(() => registerPluginStepKind('acme-notes', '1.0.0', declaration, run),
      (e: unknown) => e instanceof StepRegistryError && e.code === 'invalid', JSON.stringify(declaration));
  }
  assert.throws(() => registerPluginProof('acme-notes', '1.0.0', { ...PROOF, fieldType: 'blob' }, () => true), StepRegistryError);
  assert.throws(() => registerPluginProof('acme-notes', '1.0.0', PROOF, null), StepRegistryError);
});

test('saving a definition with a plugin kind needs the kind registered, and records its plugin and version', () => {
  reset();
  refused(() => createKanbanPipeline({ name: 'Notes', steps: steps() }, alice, { checkModels: anyModel }),
    /steps\.1\.kind: no plugin provides this step kind now/);
  const dispose = register();
  const created = createKanbanPipeline({ name: 'Notes', steps: steps() }, alice, { checkModels: anyModel });
  assert.deepEqual(created.definition.plugins, {
    'acme-notes:post_summary': { plugin: 'acme-notes', version: '1.2.0' },
    'acme-notes:is_true': { plugin: 'acme-notes', version: '1.2.0' },
  });
  // Without writesRemote, no remote-write record.
  assert.equal(created.definition.remoteWrites, undefined);
  // Gone since: the stored definition stays readable, but a new save is refused.
  dispose();
  refused(() => updateKanbanPipeline(created.definition.id, { name: 'Renamed' }, alice, { checkModels: anyModel }),
    /no plugin provides this step kind now/);
});

test('config, output and proofs are checked against what the plugin declares, naming no stray key', () => {
  reset();
  register();
  const save = (extra: Record<string, unknown>) => () => createKanbanPipeline({ name: 'Notes', steps: steps(extra) }, alice, { checkModels: anyModel });
  refused(save({ config: {} }), /steps\.1\.config\.title: required \(text\)/);
  refused(save({ config: { title: 'x', tone: 'loud' } }), /steps\.1\.config\.tone: expected one of: short, long/);
  refused(save({ config: { title: 'x', token: 'ghp_secret' } }), /steps\.1\.config: one field not declared by the plugin \(it reads: title, tone\)/);
  try { save({ config: { title: 'x', ghp_secret: 1 } })(); } catch (error) {
    assert.doesNotMatch((error as Error).message, /ghp_secret/);
  }
  refused(save({ output: { posted: { type: 'text' } } }), /steps\.1\.output: a Post a summary step hands over what its kind declares: posted/);
  refused(save({ proof: [{ id: 'acme-notes:unknown', field: 'posted' }] }), /steps\.1\.proof\.0\.id: no plugin provides this proof now/);
  // A proof reading a field of another type.
  registerPluginProof('acme-notes', '1.2.0', { id: 'is_url', label: 'Is a URL', fieldType: 'url' }, () => true);
  refused(save({ proof: [{ id: 'acme-notes:is_url', field: 'posted' }] }), /steps\.1\.proof\.0\.field: proof Is a URL reads a url field/);
});

test('a kind that writes remotely makes the store record who allowed it', () => {
  reset();
  registerPluginStepKind('acme-forge', '0.1.0', { ...KIND, id: 'open_mr', writesRemote: true, proofs: [] }, () => ({ outcome: 'pass' }));
  const def = [{ id: 'code', kind: 'code', role: 'code', terminal: true }, {
    id: 'mr', kind: 'acme-forge:open_mr', scope: 'job', output: { posted: { type: 'boolean' } }, config: { title: 'x' },
  }];
  assert.equal(writesRemotely({ steps: def as never }), true);
  const created = createKanbanPipeline({ name: 'MR', steps: def }, null, { checkModels: anyModel, now: () => 42 });
  assert.deepEqual(created.definition.remoteWrites, { userId: null, name: '', at: 42, steps: ['mr'] });
  const id = created.definition.id;
  const at = (now: number) => ({ checkModels: anyModel, now: () => now });

  // An edit that leaves the remote-writing steps as they were keeps the decision.
  assert.deepEqual(updateKanbanPipeline(id, { name: 'MR 2' }, null, at(50)).definition.remoteWrites, created.definition.remoteWrites);
  // Changing what a remote-writing step does is a new decision.
  const changed = [def[0]!, { ...def[1]!, config: { title: 'elsewhere' } }];
  assert.equal(updateKanbanPipeline(id, { steps: changed }, null, at(60)).definition.remoteWrites?.at, 60);
  // So is adding one: the record then covers both.
  const two = [...changed, { ...def[1]!, id: 'mr2' }];
  assert.deepEqual(updateKanbanPipeline(id, { steps: two }, null, at(70)).definition.remoteWrites, { userId: null, name: '', at: 70, steps: ['mr', 'mr2'] });
});

test('a writer that may not decide remote writes is refused any new decision, and keeps an existing one', () => {
  reset();
  registerPluginStepKind('acme-forge', '0.1.0', { ...KIND, id: 'open_mr', writesRemote: true, proofs: [] }, () => ({ outcome: 'pass' }));
  const mr = { id: 'mr', kind: 'acme-forge:open_mr', scope: 'job', output: { posted: { type: 'boolean' } }, config: { title: 'x' } };
  const def = [{ id: 'code', kind: 'code', role: 'code', terminal: true }, mr];
  const plugin = { checkModels: anyModel, decidesRemoteWrites: false };
  denied(() => createKanbanPipeline({ name: 'MR', steps: def }, alice, plugin), /step "mr" writes on a remote: only a person allows that/);
  denied(() => createKanbanPipeline({ name: 'PR', steps: [def[0], { id: 'pr', kind: 'open_pr', role: 'merge', scope: 'job', createdBy: 'pilot' },
    { id: 'merged', kind: 'wait_remote_merge', scope: 'job', proof: [{ id: 'pr_merged' }] }] }, alice, plugin), /step "pr" writes on a remote/);
  // A person allowed it: the plugin may edit around it, not add or change a remote-writing step.
  const allowed = createKanbanPipeline({ name: 'MR', steps: def }, alice, { checkModels: anyModel });
  const id = allowed.definition.id;
  assert.deepEqual(updateKanbanPipeline(id, { name: 'Renamed' }, alice, plugin).definition.remoteWrites, allowed.definition.remoteWrites);
  denied(() => updateKanbanPipeline(id, { steps: [...def, { ...mr, id: 'mr2' }] }, alice, plugin), /step "mr2" writes on a remote/);
  denied(() => updateKanbanPipeline(id, { steps: [def[0], { ...mr, config: { title: 'elsewhere' } }] }, alice, plugin), /step "mr" writes on a remote/);
  denied(() => duplicateKanbanPipeline(id, {}, alice, plugin), /step "mr" writes on a remote/);
  // Nothing was stored by the refusals.
  assert.equal(getKanbanPipeline(id, alice)?.definition.version, 2);
});

test('the plugin record keeps a plugin that went away, and follows a new version', () => {
  reset();
  const dispose = register('acme-notes', '1.0.0');
  const saved = withPluginRecord({ steps: createKanbanPipeline({ name: 'Notes', steps: steps() }, alice, { checkModels: anyModel }).definition.steps });
  dispose();
  const kept = withPluginRecord(saved);
  assert.equal(kept.plugins?.['acme-notes:post_summary']?.version, '1.0.0');
  register('acme-notes', '2.0.0');
  assert.equal(withPluginRecord(kept).plugins?.['acme-notes:post_summary']?.version, '2.0.0');
});
