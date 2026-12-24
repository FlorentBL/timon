/**
 * Tests of the built-in pipeline definitions and the mode predicates
 * (pipeline-modes.ts).
 *
 * The predicates are fail-safe: only an explicitly recognised value may turn
 * a guard off. These cases pin that down, so a new mode or a loosened
 * comparison cannot silently disable the review or the merge guard.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BUILTIN_PIPELINES, DEFAULT_PIPELINE, PIPELINES, definitionFor, hasDaemonStep, isCodeOnlyPipeline, isSelfMergePipeline,
} from './pipeline-modes.js';

test('PIPELINES lists the three modes, full first', () => {
  assert.deepEqual([...PIPELINES], ['full', 'code-self', 'code-group']);
});

test('db.js re-exports the same bindings', async () => {
  // db.js resolves the Timon home on import: point it at a throwaway folder.
  process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-pipeline-modes-test-'));
  const db = await import('./db.js');
  assert.equal(db.PIPELINES, PIPELINES);
  assert.equal(db.isCodeOnlyPipeline, isCodeOnlyPipeline);
  assert.equal(db.isSelfMergePipeline, isSelfMergePipeline);
});

test('isCodeOnlyPipeline: true only for code-self and code-group', () => {
  const expected: Record<(typeof PIPELINES)[number], boolean> = {
    full: false,
    'code-self': true,
    'code-group': true,
  };
  for (const mode of PIPELINES) assert.equal(isCodeOnlyPipeline(mode), expected[mode], mode);
});

test('isSelfMergePipeline: true only for code-self', () => {
  const expected: Record<(typeof PIPELINES)[number], boolean> = {
    full: false,
    'code-self': true,
    'code-group': false,
  };
  for (const mode of PIPELINES) assert.equal(isSelfMergePipeline(mode), expected[mode], mode);
});

test('null, undefined and unknown values fall back to the full pipeline', () => {
  const unknown = [null, undefined, '', 'none', 'Code-Self', 'code-self ', ' code-group', 'code_self', 'self', 'group'];
  for (const value of unknown) {
    assert.equal(isCodeOnlyPipeline(value), false, String(value));
    assert.equal(isSelfMergePipeline(value), false, String(value));
  }
});

test('definitionFor returns the built-in of each mode', () => {
  for (const mode of PIPELINES) {
    const def = definitionFor(mode);
    assert.equal(def.id, mode);
    assert.equal(def.builtin, true);
  }
  assert.deepEqual(BUILTIN_PIPELINES.map((d) => d.id), [...PIPELINES]);
  assert.equal(DEFAULT_PIPELINE, 'full');
});

test('definitionFor falls back to full on null, undefined and any unknown value', () => {
  const full = definitionFor('full');
  const unknown: unknown[] = [
    null, undefined, '', 'none', 'Code-Self', 'code-self ', 'code_self', 'custom',
    '__proto__', 'constructor', 'toString', 42, {}, ['code-self'],
  ];
  for (const value of unknown) assert.equal(definitionFor(value), full, String(value));
});

test('the built-ins are frozen, nested objects included', () => {
  const full = definitionFor('full');
  assert.throws(() => { (full as { name: string }).name = 'x'; }, TypeError);
  assert.throws(() => { full.steps.push(full.steps[0]!); }, TypeError);
  assert.throws(() => { full.steps[1]!.on.fail = 'merge'; }, TypeError);
  assert.throws(() => { full.steps[1]!.proof.length = 0; }, TypeError);
});

test('full: code → review (loops back to code, 3 rounds) → merge (terminal, merged_sha) → doc', () => {
  const { steps } = definitionFor('full');
  assert.deepEqual(steps.map((s) => [s.id, s.kind, s.role]), [
    ['code', 'code', 'code'], ['review', 'review', 'review'], ['merge', 'merge', 'merge'], ['doc', 'doc', 'doc'],
  ]);
  const [code, review, merge, doc] = steps;
  assert.deepEqual(code!.on, { pass: 'review' });
  assert.deepEqual(review!.on, { pass: 'merge', fail: 'code' });
  assert.equal(review!.maxIterations, 3);
  assert.deepEqual(Object.keys(review!.output), ['verdict', 'findings', 'suggested_fixes']);
  assert.deepEqual(review!.output.verdict, { type: 'enum', values: ['pass', 'changes_requested'], required: true });
  assert.deepEqual(review!.proof, [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }]);
  assert.deepEqual(merge!.proof, [{ id: 'merged_sha', field: 'merged_sha' }]);
  assert.deepEqual(merge!.on, { pass: 'doc' });
  assert.deepEqual(steps.filter((s) => s.terminal).map((s) => s.id), ['merge']);
  assert.deepEqual(doc!.on, {});
  assert.ok(steps.every((s) => s.instructions === '' && s.scope === 'part' && s.createdBy === 'daemon'));
});

test('code-self: one terminal code step that proves its merged sha', () => {
  const { steps } = definitionFor('code-self');
  assert.equal(steps.length, 1);
  assert.equal(steps[0]!.kind, 'code');
  assert.equal(steps[0]!.terminal, true);
  assert.deepEqual(steps[0]!.proof, [{ id: 'merged_sha', field: 'merged_sha' }]);
});

test('code-group: a terminal code step, the grouped merge read-only for the pilot', () => {
  const def = definitionFor('code-group');
  const [code, merge] = def.steps;
  assert.equal(code!.terminal, true);
  assert.deepEqual(code!.proof, []);
  assert.equal(merge!.kind, 'merge');
  assert.equal(merge!.scope, 'job');
  assert.equal(merge!.createdBy, 'pilot');
  assert.equal(merge!.terminal, false);
  // The daemon never creates the grouped merge, nor a review or a doc.
  assert.equal(hasDaemonStep(def, 'merge'), false);
  assert.equal(hasDaemonStep(def, 'review'), false);
  assert.equal(hasDaemonStep(def, 'doc'), false);
  assert.equal(hasDaemonStep(def, 'code'), true);
});

test('definitionFor reads a user pipeline through the registered resolver, built-ins first', async () => {
  const { setUserPipelineResolver, isBuiltinPipelineId } = await import('./pipeline-modes.js');
  const mine = structuredClone(definitionFor('code-self')) as unknown as Record<string, unknown>;
  Object.assign(mine, { id: 'mine', name: 'Mine', builtin: false });
  const asked: string[] = [];
  setUserPipelineResolver((id) => {
    asked.push(id);
    if (id === 'broken') throw new Error('database closed');
    return id === 'mine' ? mine as unknown as ReturnType<typeof definitionFor> : undefined;
  });
  try {
    assert.equal(definitionFor('mine').id, 'mine');
    // The legacy predicates read the built-ins only: a user id is held like
    // `full`, its chain judged from its frozen copy.
    assert.equal(isSelfMergePipeline('mine'), false);
    assert.equal(isCodeOnlyPipeline('mine'), false);
    // A built-in id never reaches the storage, so no row can shadow it.
    assert.equal(definitionFor('full').builtin, true);
    assert.equal(asked.includes('full'), false);
    // Unknown, throwing and non-string values still fall back to full.
    for (const value of ['gone', 'broken', null, 42]) assert.equal(definitionFor(value), definitionFor('full'), String(value));
    assert.equal(asked.includes('42'), false);
    assert.equal(isBuiltinPipelineId('code-group'), true);
    assert.equal(isBuiltinPipelineId('mine'), false);
  } finally {
    setUserPipelineResolver(null);
  }
  assert.equal(definitionFor('mine').id, 'full');
});
