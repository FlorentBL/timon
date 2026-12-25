/**
 * Tests of the pipeline definition schema (pipeline-definition.ts): the three
 * built-ins pass it unchanged, and a malformed definition is refused with the
 * reason named.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_STEPS, MAX_VISITS, pipelineDefinitionSchema, stepsLeadingToTerminal, storedPipelineDefinitionSchema, visitBudgetOf,
  withLegacyDocTransition, type PipelineDefinition,
} from './pipeline-definition.js';
import { BUILTIN_PIPELINES, definitionFor } from './pipeline-modes.js';

/** A plain mutable copy of the `full` built-in to break in each case. */
function fullCopy(): Record<string, unknown> & { steps: Record<string, unknown>[] } {
  return structuredClone(definitionFor('full')) as unknown as Record<string, unknown> & { steps: Record<string, unknown>[] };
}

function refusal(input: unknown): string {
  const result = pipelineDefinitionSchema.safeParse(input);
  assert.equal(result.success, false, 'the definition should be refused');
  return result.error!.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
}

test('the schema accepts the three built-ins as they are', () => {
  assert.equal(BUILTIN_PIPELINES.length, 3);
  for (const def of BUILTIN_PIPELINES) {
    const parsed = pipelineDefinitionSchema.safeParse(def);
    assert.ok(parsed.success, `${def.id}: ${parsed.error?.message}`);
    // Every default is already written out: parsing changes nothing.
    assert.deepEqual(parsed.data, def, def.id);
  }
});

test('the schema applies the defaults of a minimal definition', () => {
  const parsed: PipelineDefinition = pipelineDefinitionSchema.parse({
    id: 'mini', name: 'Mini', version: 1, builtin: false,
    steps: [{ id: 'code', kind: 'code', role: 'code', terminal: true }],
  });
  assert.deepEqual(parsed.steps[0], {
    id: 'code', kind: 'code', role: 'code', instructions: '', output: {}, proof: [], on: {},
    maxIterations: 3, terminal: true, scope: 'part', createdBy: 'daemon',
  });
});

test('an unknown key is refused, at the top and in a step', () => {
  assert.match(refusal({ ...fullCopy(), owner: 'me' }), /owner/);
  const def = fullCopy();
  def.steps[0]!.condition = 'has_changes';
  assert.match(refusal(def), /condition/);
});

test('an unknown step kind is refused, a declared but unimplemented one too', () => {
  for (const kind of ['deploy', 'approval', 'notify', 'tests']) {
    const def = fullCopy();
    def.steps[1]!.kind = kind;
    assert.match(refusal(def), /steps\.1\.kind/, kind);
  }
});

test('a proof on a field missing from the output is refused', () => {
  const def = fullCopy();
  def.steps[2]!.output = {};
  assert.match(refusal(def), /steps\.2\.proof\.0\.field: proof on a field missing from the output$/m);
});

test('a proof on a field of the wrong type, or an impossible value, is refused', () => {
  const wrongType = fullCopy();
  wrongType.steps[2]!.output = { merged_sha: { type: 'text', required: true } };
  assert.match(refusal(wrongType), /merged_sha needs a git_sha field/);

  const wrongValue = fullCopy();
  wrongValue.steps[1]!.proof = [{ id: 'review_verdict', field: 'verdict', equals: 'approved' }];
  assert.match(refusal(wrongValue), /steps\.1\.proof\.0\.equals: not a value of the enum output field this proof names/);
  assert.doesNotMatch(refusal(wrongValue), /approved/, 'the refused value is never repeated');
});

test('a transition to a missing step, or to itself, is refused', () => {
  const missing = fullCopy();
  missing.steps[1]!.on = { pass: 'deploy', fail: 'code' };
  assert.match(refusal(missing), /steps\.1\.on\.pass: transition to an unknown step$/m);
  assert.doesNotMatch(refusal(missing), /deploy/, 'the refused target is never repeated');

  const loop = fullCopy();
  loop.steps[1]!.on = { fail: 'review' };
  assert.match(refusal(loop), /cannot transition to itself/);
});

test('a pass or timeout transition back to an earlier step is a loop, accepted', () => {
  // The free graph: a loop is bounded by the steps' budgets, not refused.
  const backPass = fullCopy();
  backPass.steps[2]!.on = { pass: 'review' };
  backPass.steps = backPass.steps.slice(0, 3);
  const parsed = pipelineDefinitionSchema.safeParse({ ...backPass, builtin: false, id: 'loop' });
  assert.ok(parsed.success, parsed.error?.message);

  const backTimeout = fullCopy();
  backTimeout.steps[1]!.on = { pass: 'merge', fail: 'code', timeout: 'code' };
  assert.ok(pipelineDefinitionSchema.safeParse(backTimeout).success);
});

test('a fail transition from review back to code, and forward pass and timeout, are accepted', () => {
  const def = fullCopy();
  assert.equal((def.steps[1]!.on as { fail?: string }).fail, 'code');
  def.steps[1]!.on = { pass: 'merge', fail: 'code', timeout: 'doc' };
  const parsed = pipelineDefinitionSchema.safeParse(def);
  assert.ok(parsed.success, parsed.error?.message);
});

test('more than the maximum number of steps is refused', () => {
  const steps = (n: number) => Array.from({ length: n }, (_, i) => ({
    id: `s${i}`, kind: 'code', role: 'code', terminal: i === n - 1, on: i < n - 1 ? { pass: `s${i + 1}` } : {},
  }));
  assert.match(refusal({ id: 'long', name: 'Long', version: 1, builtin: false, steps: steps(MAX_STEPS + 1) }), /steps/);
  // The maximum itself is accepted.
  const max = pipelineDefinitionSchema.safeParse({ id: 'long', name: 'Long', version: 1, builtin: false, steps: steps(MAX_STEPS) });
  assert.ok(max.success, max.error?.message);
});

test('several steps of one kind in a part are accepted', () => {
  const def = userCopy();
  def.steps.splice(2, 0, { ...structuredClone(def.steps[1]!), id: 'security', on: { pass: 'merge', fail: 'code' } });
  def.steps[1]!.on = { pass: 'security', fail: 'code' };
  const parsed = pipelineDefinitionSchema.safeParse(def);
  assert.ok(parsed.success, parsed.error?.message);
});

test('a visit budget sits on a part step, between 1 and the ceiling, and is absent by default', () => {
  const def = userCopy();
  def.steps[0]!.maxVisits = 5;
  const parsed = pipelineDefinitionSchema.safeParse(def);
  assert.ok(parsed.success, parsed.error?.message);
  assert.equal(parsed.data.steps[0]!.maxVisits, 5);
  assert.equal(parsed.data.steps[1]!.maxVisits, undefined, 'no default written: a built-in parses unchanged');
  for (const bad of [0, MAX_VISITS + 1, 1.5]) {
    const over = userCopy();
    over.steps[0]!.maxVisits = bad;
    assert.match(refusal(over), /steps\.0\.maxVisits/, String(bad));
  }
  const job = structuredClone(definitionFor('code-group')) as unknown as Record<string, unknown> & { steps: Record<string, unknown>[] };
  job.steps[1]!.maxVisits = 2;
  assert.match(refusal(job), /steps\.1\.maxVisits: only a part step has a visit budget/);
});

test('the entry step is a part step, and every part step is reached from it', () => {
  const jobFirst = structuredClone(definitionFor('code-group')) as unknown as Record<string, unknown> & { steps: Record<string, unknown>[] };
  jobFirst.steps.reverse();
  assert.match(refusal(jobFirst), /steps\.0\.scope: the first step is the entry step/);

  const orphan = userCopy();
  orphan.steps[0]!.on = { pass: 'merge' };
  assert.match(refusal(orphan), /steps\.1\.id: no transition leads to this step from the entry step/);
});

test('a doc entry is refused when written, read as written once stored', () => {
  const docEntry = {
    id: 'doc-entry', name: 'Doc entry', version: 1, builtin: false,
    steps: [
      { id: 'notes', kind: 'doc', role: 'doc', on: { pass: 'code' } },
      { id: 'code', kind: 'code', role: 'code', on: { pass: 'merge' } },
      { id: 'merge', kind: 'merge', role: 'merge', terminal: true },
    ],
  };
  const message = refusal(docEntry);
  assert.match(message, /steps\.0\.kind: a doc step documents the step before it: it cannot be the entry step/);
  assert.doesNotMatch(message, /doc-entry|notes/, 'the message names the step by its place, never by a value');
  assert.ok(storedPipelineDefinitionSchema.safeParse(docEntry).success, 'a stored copy keeps reading as written');
});

test('the terminal step must stay reachable from every step', () => {
  // A refused review sends the work to a polish step that leads nowhere.
  const trapped = userCopy();
  trapped.steps[1]!.on = { pass: 'merge', fail: 'polish' };
  trapped.steps.push({ id: 'polish', kind: 'code', role: 'code' });
  const message = refusal(trapped);
  assert.match(message, /steps\.4\.on: the terminal step cannot be reached from this step/);
  assert.doesNotMatch(message, /steps\.[0-3]\.on:/);
  // A step after the terminal one (the doc) runs once the dependents are released.
  assert.ok(pipelineDefinitionSchema.safeParse(userCopy()).success);
});

test('after the terminal step, only doc steps may stop reaching it: a closed loop past it is refused', () => {
  // merge (terminal) → polish → recheck → polish…: a loop that never comes back.
  const loop = userCopy();
  loop.steps[2]!.on = { pass: 'polish' };
  loop.steps.splice(3, 1,
    { id: 'polish', kind: 'code', role: 'code', on: { pass: 'recheck' } },
    { ...structuredClone(loop.steps[1]!), id: 'recheck', on: { pass: 'polish', fail: 'polish' } },
  );
  const message = refusal(loop);
  assert.match(message, /steps\.3\.on: the terminal step cannot be reached from this step/);
  assert.match(message, /steps\.4\.on: the terminal step cannot be reached from this step/);
  assert.doesNotMatch(message, /steps\.[0-2]\.on:/);

  // The same loop coming back to the merge is a loop like any other.
  const back = structuredClone(loop);
  back.steps[4]!.on = { pass: 'merge', fail: 'polish' };
  assert.ok(pipelineDefinitionSchema.safeParse(back).success);

  // Two docs in a row after the terminal step are the documentation.
  const docs = userCopy();
  docs.steps[3]!.on = { pass: 'notes' };
  docs.steps.push({ id: 'notes', kind: 'doc', role: 'doc' });
  assert.ok(pipelineDefinitionSchema.safeParse(docs).success);
});

/** code → merge (terminal), the code step leaving on `on`. */
function codeThenMerge(on: Record<string, string>): Record<string, unknown> {
  return {
    id: 'paths', name: 'Paths', version: 1, builtin: false,
    steps: [
      { id: 'code', kind: 'code', role: 'code', on },
      { id: 'merge', kind: 'merge', role: 'merge', terminal: true },
    ],
  };
}

test('the graph counts only the transitions a step can take: no timeout yet, a fail only on a review or an approval', () => {
  // No step delivers a timeout today: a path made of one leads nowhere.
  const timeoutOnly = refusal(codeThenMerge({ timeout: 'merge' }));
  assert.match(timeoutOnly, /steps\.1\.id: no transition leads to this step from the entry step/);
  assert.match(timeoutOnly, /steps\.0\.on: the terminal step cannot be reached from this step/);
  // A code step never fails on its own: its `fail` is no way on either.
  assert.match(refusal(codeThenMerge({ fail: 'merge' })), /steps\.0\.on: the terminal step cannot be reached/);
  assert.ok(pipelineDefinitionSchema.safeParse(codeThenMerge({ pass: 'merge', timeout: 'merge' })).success);

  // A person who asks for changes takes the step's `fail`: a path like any other.
  const approved = userCopy();
  approved.steps[0]!.proof = [{ id: 'approved_by_human' }];
  approved.steps[0]!.on = { pass: 'review', fail: 'polish' };
  approved.steps.push({ id: 'polish', kind: 'code', role: 'code', on: { pass: 'review' } });
  const parsed = pipelineDefinitionSchema.safeParse(approved);
  assert.ok(parsed.success, parsed.error?.message);
  // Without the approval, nothing reaches the polish step.
  delete approved.steps[0]!.proof;
  assert.match(refusal(approved), /steps\.4\.id: no transition leads to this step/);
});

test('stepsLeadingToTerminal: the steps from which the terminal step is still reachable', () => {
  const def = pipelineDefinitionSchema.parse(userCopy());
  assert.deepEqual([...stepsLeadingToTerminal(def)].sort(), ['code', 'merge', 'review']);
  // A doc step on the way to the terminal step leads to it.
  const docFirst = pipelineDefinitionSchema.parse({
    id: 'doc-first', name: 'Doc first', version: 1, builtin: false,
    steps: [
      { id: 'code', kind: 'code', role: 'code', on: { pass: 'notes' } },
      { id: 'notes', kind: 'doc', role: 'doc', on: { pass: 'merge' } },
      { id: 'merge', kind: 'merge', role: 'merge', terminal: true },
    ],
  });
  assert.deepEqual([...stepsLeadingToTerminal(docFirst)].sort(), ['code', 'merge', 'notes']);
});

test('a stored definition is read without the graph rules, never without the step rules', () => {
  // Saved before the graph rules: it keeps running as it was written.
  const old = codeThenMerge({ pass: 'merge' });
  (old.steps as Record<string, unknown>[]).push({ id: 'spare', kind: 'review', role: 'review' });
  assert.match(refusal(old), /steps\.2\.id: no transition leads to this step/);
  assert.ok(storedPipelineDefinitionSchema.safeParse(old).success);
  // A step rule still refuses it.
  const looped = codeThenMerge({ pass: 'code' });
  assert.equal(storedPipelineDefinitionSchema.safeParse(looped).success, false);
  const jobFirst = structuredClone(definitionFor('code-group')) as unknown as { steps: unknown[] };
  jobFirst.steps.reverse();
  assert.equal(storedPipelineDefinitionSchema.safeParse(jobFirst).success, false, 'the entry step stays a rule of the engine');
});

test('a definition stored with an implicit doc step is read with the transition it implied', () => {
  // Before the free graph, the doc followed the end of the chain on its own.
  const legacy = userCopy();
  delete (legacy.steps[2]!.on as { pass?: string }).pass;
  assert.match(refusal(legacy), /steps\.3\.id: no transition leads to this step/);
  const upgraded = withLegacyDocTransition(legacy) as typeof legacy;
  assert.deepEqual(upgraded.steps[2]!.on, { pass: 'doc' });
  assert.deepEqual(legacy.steps[2]!.on, {}, 'the value read is not changed in place');
  assert.ok(pipelineDefinitionSchema.safeParse(upgraded).success);

  // A terminal code step with its doc, as code-self with a doc was written.
  const codeOnly = {
    id: 'code-doc', name: 'Code and doc', version: 1, builtin: false,
    steps: [{ id: 'code', kind: 'code', role: 'code', terminal: true }, { id: 'doc', kind: 'doc', role: 'doc' }],
  };
  const wired = withLegacyDocTransition(codeOnly) as typeof codeOnly;
  assert.deepEqual((wired.steps[0] as { on?: unknown }).on, { pass: 'doc' });

  // A definition of the free graph is never changed.
  const current = userCopy();
  assert.equal(withLegacyDocTransition(current), current);
  // Nor one whose terminal step already leads somewhere, nor anything else.
  const busy = userCopy();
  busy.steps[2]!.on = { pass: 'review' };
  assert.equal(withLegacyDocTransition(busy), busy);
  for (const raw of [null, 'text', { steps: 'none' }, { steps: [null] }]) assert.equal(withLegacyDocTransition(raw), raw);
});

test('a review or merge needs a code step before it on every path from the entry step', () => {
  const reviewFirst = userCopy();
  reviewFirst.steps = [reviewFirst.steps[1]!, reviewFirst.steps[0]!, reviewFirst.steps[2]!, reviewFirst.steps[3]!];
  // A review entry reads a worktree nothing wrote yet.
  const first = refusal(reviewFirst);
  assert.match(first, /steps\.0\.kind: a step that reads the worktree reads what a step that writes it produced/);

  // One path reaches the merge without a code step: the entry review skips it.
  const skip = userCopy();
  skip.steps = [
    { id: 'look', kind: 'review', role: 'review', output: structuredClone(skip.steps[1]!.output), proof: structuredClone(skip.steps[1]!.proof), on: { pass: 'merge', fail: 'code' } },
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'merge' } },
    skip.steps[2]!, skip.steps[3]!,
  ];
  const message = refusal(skip);
  assert.match(message, /steps\.0\.kind: a step that reads the worktree reads what a step that writes it produced/);
  assert.match(message, /steps\.2\.kind: a merge step integrates the branch a code step produces/);

  // Every path passes through the code step: accepted, whatever the order written.
  const reordered = userCopy();
  reordered.steps = [reordered.steps[0]!, reordered.steps[2]!, reordered.steps[1]!, reordered.steps[3]!];
  const parsed = pipelineDefinitionSchema.safeParse(reordered);
  assert.ok(parsed.success, parsed.error?.message);
});

test('graph errors name the step and never echo a refused value', () => {
  const def = userCopy();
  def.steps[1]!.on = { pass: 'sk-secret-token', fail: 'code' };
  const message = refusal(def);
  assert.match(message, /steps\.1\.on\.pass: transition to an unknown step/);
  assert.doesNotMatch(message, /sk-secret-token/);
});

test('duplicate step ids, no terminal step or two of them are refused', () => {
  const dup = fullCopy();
  dup.steps[3]!.id = 'merge';
  assert.match(refusal(dup), /steps\.\d+\.id: duplicate step id: an earlier step already has it/);

  const none = fullCopy();
  none.steps[2]!.terminal = false;
  assert.match(refusal(none), /exactly one part step must be terminal/);

  const two = fullCopy();
  two.steps[3]!.terminal = true;
  assert.match(refusal(two), /exactly one part step must be terminal/);
});

test('a job step is only accepted as a read-only step of the pilot', () => {
  const daemonJob = fullCopy();
  daemonJob.steps[3]!.scope = 'job';
  assert.match(refusal(daemonJob), /reserved to a step created by the pilot/);

  const pilotPart = fullCopy();
  pilotPart.steps[3]!.createdBy = 'pilot';
  assert.match(refusal(pilotPart), /only a job step may be created by the pilot/);
});

test('a job step stays outside the chain: no transition leads to it or leaves it', () => {
  const groupCopy = () => structuredClone(definitionFor('code-group')) as unknown as { steps: Record<string, unknown>[] };

  const into = groupCopy();
  into.steps[0]!.on = { pass: 'group-merge' };
  assert.match(refusal(into), /steps\.0\.on\.pass: a transition cannot lead to the job step "group-merge"/);

  const intoOnFail = groupCopy();
  intoOnFail.steps[0]!.on = { fail: 'group-merge' };
  assert.match(refusal(intoOnFail), /steps\.0\.on\.fail: a transition cannot lead to the job step/);

  for (const event of ['pass', 'fail', 'timeout']) {
    const out = groupCopy();
    out.steps[1]!.on = { [event]: 'code' };
    assert.match(refusal(out), new RegExp(`steps\\.1\\.on\\.${event}: a job step has no transitions`), event);
  }
});

test('a pipeline that starts with its review is refused: nothing wrote the worktree it reads', () => {
  const def = fullCopy();
  def.steps = def.steps.slice(1);
  def.steps[1]!.terminal = true;
  const message = refusal(def);
  assert.match(message, /steps\.0\.kind: a step that reads the worktree reads what a step that writes it produced/);
});

test('visitBudgetOf: maxVisits, else the ceiling, never past it', () => {
  assert.equal(visitBudgetOf({}), MAX_VISITS);
  assert.equal(visitBudgetOf({ maxVisits: 5 }), 5);
  assert.equal(visitBudgetOf({ maxVisits: 40 }), MAX_VISITS);
});

test('ids, names and versions are bounded', () => {
  assert.match(refusal({ ...fullCopy(), id: 'Full Pipeline' }), /^id:/m);
  assert.match(refusal({ ...fullCopy(), name: '  ' }), /^name:/m);
  assert.match(refusal({ ...fullCopy(), version: 0 }), /^version:/m);
  const long = fullCopy();
  long.steps[0]!.instructions = 'x'.repeat(8001);
  assert.match(refusal(long), /instructions/);
});

test('a step may name its models; built-ins name none', () => {
  const def = fullCopy();
  def.steps[0]!.backend = 'claude';
  def.steps[0]!.model = 'vendor/model:tag';
  def.steps[1]!.fallbackBackend = 'none';
  const parsed = pipelineDefinitionSchema.safeParse(def);
  assert.ok(parsed.success, parsed.error?.message);
  assert.equal(parsed.data.steps[0]!.model, 'vendor/model:tag');
  // Optional, not defaulted: a step that names none keeps no key at all.
  assert.equal('backend' in parsed.data.steps[2]!, false);
  for (const builtin of BUILTIN_PIPELINES) {
    for (const step of builtin.steps) assert.equal('model' in step || 'backend' in step, false, `${builtin.id}.${step.id}`);
  }
});

test('a model id with spaces, or a fallback model with no fallback allowed, is refused', () => {
  const spaced = fullCopy();
  spaced.steps[0]!.model = 'gpt 5';
  assert.match(refusal(spaced), /steps\.0\.model: one token/);

  const contradictory = fullCopy();
  contradictory.steps[0]!.fallbackBackend = 'none';
  contradictory.steps[0]!.fallbackModel = 'gpt-5.5';
  assert.match(refusal(contradictory), /steps\.0\.fallbackModel: no fallback model when the fallback backend is "none"/);
});

/** A user copy of `full`: what an account would write starting from it. */
function userCopy(): Record<string, unknown> & { steps: Record<string, unknown>[] } {
  return { ...fullCopy(), id: 'mine', name: 'Mine', builtin: false };
}

test('an approval proof names no field and is accepted on any part step of a user pipeline', () => {
  const def = userCopy();
  for (const step of def.steps) (step.proof as unknown[]).push({ id: 'approved_by_human' });
  const parsed = pipelineDefinitionSchema.safeParse(def);
  assert.ok(parsed.success, parsed.error?.message);
  assert.deepEqual(parsed.data.steps[0]!.proof, [{ id: 'approved_by_human' }]);
  assert.deepEqual(parsed.data.steps[1]!.proof.at(-1), { id: 'approved_by_human' });
});

test('only the approval proof may leave its field out', () => {
  const def = userCopy();
  def.steps[2]!.proof = [{ id: 'merged_sha' }];
  assert.match(refusal(def), /steps\.2\.proof\.0\.field/);
  const named = userCopy();
  named.steps[0]!.proof = [{ id: 'approved_by_human', field: 'summary' }];
  assert.match(refusal(named), /steps\.0\.proof\.0/);
});

test('a step waits for one approval at most', () => {
  const def = userCopy();
  def.steps[0]!.proof = [{ id: 'approved_by_human' }, { id: 'approved_by_human' }];
  assert.match(refusal(def), /steps\.0\.proof\.1\.id: a step waits for one approval at most/);
});

test('a built-in never carries an approval, nor does a job step other than open_pr', () => {
  const builtin = fullCopy();
  builtin.steps[2]!.proof = [...(builtin.steps[2]!.proof as unknown[]), { id: 'approved_by_human' }];
  assert.match(refusal(builtin), /steps\.2\.proof\.1\.id: a built-in pipeline never waits for an approval/);

  const job = { ...(structuredClone(definitionFor('code-group')) as unknown as Record<string, unknown> & { steps: Record<string, unknown>[] }), id: 'grouped', builtin: false };
  job.steps[1]!.proof = [{ id: 'approved_by_human' }];
  assert.match(refusal(job), /steps\.1\.proof\.0\.id: only a part step or the open_pr step can wait for an approval/);
  for (const def of BUILTIN_PIPELINES) {
    for (const step of def.steps) assert.equal(step.proof.some((p) => p.id === 'approved_by_human'), false, `${def.id}.${step.id}`);
  }
});

test('changes a person requests may go back to any part step', () => {
  for (const target of ['code', 'review']) {
    const def = userCopy();
    def.steps[2]!.proof = [...(def.steps[2]!.proof as unknown[]), { id: 'approved_by_human' }];
    def.steps[2]!.on = { pass: 'doc', fail: target };
    const parsed = pipelineDefinitionSchema.safeParse(def);
    assert.ok(parsed.success, `${target}: ${parsed.error?.message}`);
  }
  const doc = userCopy();
  doc.steps[3]!.proof = [{ id: 'approved_by_human' }];
  doc.steps[3]!.on = { fail: 'merge' };
  const parsed = pipelineDefinitionSchema.safeParse(doc);
  assert.ok(parsed.success, parsed.error?.message);
});

// ── GitHub steps ───────────────────────────────────────────────────────────

const OPEN_PR = { id: 'pr', kind: 'open_pr', role: 'merge', scope: 'job', createdBy: 'pilot' };
const WAIT_CHECKS = { id: 'checks', kind: 'wait_checks', scope: 'job', proof: [{ id: 'checks_green' }] };
const WAIT_REVIEW = { id: 'remote-review', kind: 'wait_remote_review', scope: 'job' };
const WAIT_MERGE = { id: 'merged', kind: 'wait_remote_merge', scope: 'job', proof: [{ id: 'pr_merged' }] };

function withGithub(...steps: Record<string, unknown>[]): Record<string, unknown> & { steps: Record<string, unknown>[] } {
  const def = userCopy();
  def.steps.push(...structuredClone(steps));
  return def;
}

test('the GitHub steps are accepted once per job, after the part steps, in their order', () => {
  const parsed = pipelineDefinitionSchema.safeParse(withGithub(OPEN_PR, WAIT_CHECKS, WAIT_REVIEW, WAIT_MERGE));
  assert.ok(parsed.success, parsed.error?.message);
  const [pr, checks, review, merged] = parsed.data.steps.slice(-4);
  assert.equal(pr!.role, 'merge');
  for (const step of [checks!, review!, merged!]) {
    assert.equal(step.role, undefined, `${step.id}: the daemon runs it, no role`);
    assert.equal(step.createdBy, 'daemon');
    assert.equal(step.scope, 'job');
  }
  // Each one is optional; open_pr alone is a pipeline that only opens.
  assert.ok(pipelineDefinitionSchema.safeParse(withGithub(OPEN_PR)).success);
  assert.ok(pipelineDefinitionSchema.safeParse(withGithub(OPEN_PR, WAIT_MERGE)).success);
});

test('a GitHub step out of order among them, or twice, is refused; where it is written among part steps is free', () => {
  assert.match(refusal(withGithub(OPEN_PR, WAIT_MERGE, WAIT_CHECKS)), /steps\.6\.kind: the GitHub steps run in the order open_pr, wait_checks, wait_remote_review, wait_remote_merge/);
  assert.match(refusal(withGithub(OPEN_PR, WAIT_CHECKS, { ...WAIT_CHECKS, id: 'checks-2' })), /steps\.6\.kind: a pipeline has one wait_checks step/);
  const before = userCopy();
  before.steps.splice(3, 0, structuredClone(OPEN_PR));
  const parsed = pipelineDefinitionSchema.safeParse(before);
  assert.ok(parsed.success, parsed.error?.message);
});

test('a wait step needs the open_pr step', () => {
  for (const wait of [WAIT_CHECKS, WAIT_REVIEW, WAIT_MERGE]) {
    assert.match(refusal(withGithub(wait)), new RegExp(`steps\\.4\\.kind: a ${wait.kind} step needs an open_pr step before it`));
  }
});

test('a GitHub step is a job step, created as declared, never terminal', () => {
  assert.match(refusal(withGithub({ ...OPEN_PR, scope: 'part', createdBy: 'daemon' })), /steps\.4\.scope: a open_pr step runs once per job/);
  assert.match(refusal(withGithub({ ...OPEN_PR, createdBy: 'daemon' })), /steps\.4\.createdBy: the open_pr step is the pull request task the pilot creates/);
  assert.match(refusal(withGithub(OPEN_PR, { ...WAIT_CHECKS, createdBy: 'pilot' })), /steps\.5\.createdBy: the daemon runs a wait_checks step/);
  assert.match(refusal(withGithub({ ...OPEN_PR, terminal: true })), /steps\.4\.terminal: a job step is never terminal/);
  assert.match(refusal(withGithub({ ...OPEN_PR, on: { pass: 'code' } })), /steps\.4\.on\.pass: a job step has no transitions/);
});

test('a step the daemon runs has no role, no instructions, no model; open_pr runs on the merge role', () => {
  assert.match(refusal(withGithub(OPEN_PR, { ...WAIT_CHECKS, role: 'code' })), /steps\.5\.role: the daemon runs a wait_checks step: it has no role/);
  assert.match(refusal(withGithub(OPEN_PR, { ...WAIT_REVIEW, instructions: 'look' })), /steps\.5\.instructions: a wait_remote_review step takes no instructions/);
  assert.match(refusal(withGithub(OPEN_PR, { ...WAIT_MERGE, model: 'm' })), /steps\.5\.model: a wait_remote_merge step takes no model/);
  assert.match(refusal(withGithub({ ...OPEN_PR, backend: 'claude' })), /steps\.4\.backend: a open_pr step takes no model/);
  assert.match(refusal(withGithub({ ...OPEN_PR, role: 'code' })), /steps\.4\.role: the open_pr step runs on the merge role/);
  const { role: _role, ...noRole } = OPEN_PR;
  assert.match(refusal(withGithub(noRole)), /steps\.4\.role/);
  // Every other step still names its role.
  const chain = userCopy();
  delete chain.steps[0]!.role;
  assert.match(refusal(chain), /steps\.0\.role: the step needs the project role whose agent runs it/);
});

test('the forge proofs sit on their own step, once, with no field', () => {
  const parsed = pipelineDefinitionSchema.parse(withGithub(OPEN_PR, WAIT_CHECKS, WAIT_MERGE));
  assert.deepEqual(parsed.steps.at(-2)!.proof, [{ id: 'checks_green' }]);
  assert.deepEqual(parsed.steps.at(-1)!.proof, [{ id: 'pr_merged' }]);
  assert.match(refusal(withGithub(OPEN_PR, { ...WAIT_CHECKS, proof: [{ id: 'pr_merged' }] })), /steps\.5\.proof\.0\.id: proof pr_merged belongs to a wait_remote_merge step/);
  assert.match(refusal(withGithub(OPEN_PR, { ...WAIT_CHECKS, proof: [{ id: 'checks_green' }, { id: 'checks_green' }] })), /steps\.5\.proof\.1\.id: a step names proof checks_green once/);
  const onMerge = userCopy();
  onMerge.steps[2]!.proof = [...(onMerge.steps[2]!.proof as unknown[]), { id: 'checks_green' }];
  assert.match(refusal(onMerge), /steps\.2\.proof\.1\.id: proof checks_green belongs to a wait_checks step/);
  assert.match(refusal(withGithub(OPEN_PR, { ...WAIT_CHECKS, proof: [{ id: 'checks_green', field: 'x' }] })), /field/);
  // A person may approve the pull request before anything is pushed, once;
  // no wait step waits for a person.
  const approved = pipelineDefinitionSchema.parse(withGithub({ ...OPEN_PR, proof: [{ id: 'approved_by_human' }] }));
  assert.deepEqual(approved.steps.at(-1)!.proof, [{ id: 'approved_by_human' }]);
  assert.match(refusal(withGithub({ ...OPEN_PR, proof: [{ id: 'approved_by_human' }, { id: 'approved_by_human' }] })), /steps\.4\.proof\.1\.id: a step waits for one approval at most/);
  assert.match(refusal(withGithub(OPEN_PR, { ...WAIT_CHECKS, proof: [{ id: 'approved_by_human' }] })), /steps\.5\.proof\.0\.id: only a part step or the open_pr step can wait for an approval/);
});

test('onFail is a wait_checks or wait_remote_review setting, absent by default', () => {
  const parsed = pipelineDefinitionSchema.parse(withGithub(OPEN_PR, { ...WAIT_CHECKS, onFail: 'repair' }, { ...WAIT_REVIEW, onFail: 'ask' }, WAIT_MERGE));
  assert.equal(parsed.steps.at(-3)!.onFail, 'repair');
  assert.equal(parsed.steps.at(-2)!.onFail, 'ask');
  assert.equal(parsed.steps.at(-1)!.onFail, undefined);
  assert.match(refusal(withGithub(OPEN_PR, { ...WAIT_MERGE, onFail: 'repair' })), /steps\.5\.onFail: only a wait_checks or wait_remote_review step has onFail/);
  const onCode = userCopy();
  onCode.steps[0]!.onFail = 'ask';
  assert.match(refusal(onCode), /steps\.0\.onFail/);
  assert.match(refusal(withGithub(OPEN_PR, { ...WAIT_CHECKS, onFail: 'retry' })), /steps\.5\.onFail/);
});

test('a built-in has no GitHub step, and only a pipeline that opens records remote writes', () => {
  const builtin = fullCopy();
  builtin.steps.push(structuredClone(OPEN_PR));
  assert.match(refusal(builtin), /steps: a built-in pipeline has no GitHub step/);
  const record = { userId: 'u1', name: 'Ada', at: 1 };
  assert.ok(pipelineDefinitionSchema.safeParse({ ...withGithub(OPEN_PR), remoteWrites: record }).success);
  assert.match(refusal({ ...userCopy(), remoteWrites: record }), /remoteWrites: only a pipeline that writes on a remote records who allowed it/);
  assert.match(refusal({ ...withGithub(OPEN_PR), remoteWrites: { ...record, extra: true } }), /remoteWrites/);
  for (const def of BUILTIN_PIPELINES) assert.equal(def.steps.some((s) => s.onFail !== undefined || s.role === undefined), false, def.id);
});

// ── Plugin steps and proofs (slice 6) ──────────────────────────────────────

const PLUGIN_STEP = {
  id: 'summary', kind: 'acme-notes:post_summary', scope: 'job',
  output: { posted: { type: 'boolean' } },
  proof: [{ id: 'acme-notes:is_true', field: 'posted' }],
  config: { title: 'Done', tags: ['a', 'b'], loud: false, limit: 3 },
};

test('a plugin step is a namespaced daemon-run job step after the part steps', () => {
  const parsed = pipelineDefinitionSchema.safeParse(withGithub(PLUGIN_STEP));
  assert.ok(parsed.success, parsed.error?.message);
  const step = parsed.data.steps.at(-1)!;
  assert.equal(step.kind, 'acme-notes:post_summary');
  assert.equal(step.createdBy, 'daemon');
  assert.deepEqual(step.config, PLUGIN_STEP.config);
  // A kind that is not namespaced, or a malformed namespace, stays refused.
  for (const kind of ['post_summary', 'Acme:post', 'ab:post', 'acme-notes:', 'acme-notes:Post']) {
    assert.match(refusal(withGithub({ ...PLUGIN_STEP, kind })), /steps\.4\.kind/, kind);
  }
});

test('a plugin step has no agent, no transition, and is never terminal', () => {
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ role: 'code' }, /steps\.4\.role: the daemon runs a plugin step/],
    [{ instructions: 'do it' }, /steps\.4\.instructions: a plugin step takes no instructions/],
    [{ model: 'm' }, /steps\.4\.model: a plugin step takes no model/],
    [{ scope: 'part' }, /steps\.4\.scope: a plugin step runs once per job/],
    [{ createdBy: 'pilot' }, /steps\.4\.createdBy: the daemon runs a plugin step/],
    [{ terminal: true }, /steps\.4\.terminal: a job step is never terminal/],
    [{ on: { pass: 'code' } }, /steps\.4\.on\.pass: a job step has no transitions/],
    [{ onFail: 'repair' }, /steps\.4\.onFail/],
  ];
  for (const [patch, expected] of cases) assert.match(refusal(withGithub({ ...PLUGIN_STEP, ...patch })), expected);
});

test('plugin proofs sit on plugin steps, and plugin steps carry only plugin proofs', () => {
  assert.match(refusal(withGithub({ ...PLUGIN_STEP, proof: [{ id: 'acme-notes:is_true', field: 'missing' }] })),
    /steps\.4\.proof\.0\.field: proof on a field missing from the output/);
  assert.match(refusal(withGithub({ ...PLUGIN_STEP, proof: [{ id: 'approved_by_human' }] })),
    /steps\.4\.proof\.0\.id: a plugin step carries only plugin proofs/);
  const def = userCopy();
  (def.steps[0]!.proof as unknown[]).push({ id: 'acme-notes:is_true', field: 'x' });
  assert.match(refusal(def), /steps\.0\.proof\.0\.id: a plugin proof sits on a plugin step/);
  // A built-in proof keeps its precise refusal behind the namespaced alternative.
  const review = userCopy();
  (review.steps[1]!.proof as Record<string, unknown>[])[0] = { id: 'review_verdict', field: 'verdict' };
  assert.match(refusal(review), /steps\.1\.proof\.0\.equals/);
});

test('only a plugin step has config, and config holds scalars and short lists', () => {
  const def = userCopy();
  def.steps[0]!.config = { a: 1 };
  assert.match(refusal(def), /steps\.0\.config: only a plugin step has config/);
  assert.match(refusal(withGithub({ ...PLUGIN_STEP, config: { nested: { a: 1 } } })), /steps\.4\.config/);
  assert.match(refusal(withGithub({ ...PLUGIN_STEP, config: { text: 'x'.repeat(2001) } })), /steps\.4\.config/);
});

test('plugin steps sit anywhere among the part steps, never beside GitHub steps or in a built-in', () => {
  const before = userCopy();
  before.steps.splice(1, 0, structuredClone(PLUGIN_STEP));
  const parsed = pipelineDefinitionSchema.safeParse(before);
  assert.ok(parsed.success, parsed.error?.message);
  assert.match(refusal(withGithub(OPEN_PR, PLUGIN_STEP)), /a pipeline with GitHub steps has no plugin step/);
  const builtin = fullCopy();
  builtin.steps.push(structuredClone(PLUGIN_STEP));
  assert.match(refusal(builtin), /steps: a built-in pipeline has no plugin step/);
});

test('the plugin record names only the extensions the steps use, each for its own plugin', () => {
  const record = { 'acme-notes:post_summary': { plugin: 'acme-notes', version: '1.0.0' }, 'acme-notes:is_true': { plugin: 'acme-notes', version: '1.0.0' } };
  assert.ok(pipelineDefinitionSchema.safeParse({ ...withGithub(PLUGIN_STEP), plugins: record }).success);
  assert.match(refusal({ ...withGithub(PLUGIN_STEP), plugins: { ...record, 'acme-notes:other': { plugin: 'acme-notes', version: '1' } } }),
    /plugins: acme-notes:other is not used by any step/);
  assert.match(refusal({ ...withGithub(PLUGIN_STEP), plugins: { ...record, 'acme-notes:is_true': { plugin: 'other-one', version: '1' } } }),
    /plugins: acme-notes:is_true is recorded for another plugin/);
  // A plugin step may record who allowed its remote writes (the store decides when).
  assert.ok(pipelineDefinitionSchema.safeParse({ ...withGithub(PLUGIN_STEP), remoteWrites: { userId: null, name: '', at: 1 } }).success);
});

// ── Named agent ────────────────────────────────────────────────────────────

test('a part step of a user pipeline may name the agent that runs it, beside its role', () => {
  const def = userCopy();
  def.steps[1]!.agent = 'test-reviewer';
  const parsed = pipelineDefinitionSchema.safeParse(def);
  assert.ok(parsed.success, parsed.error?.message);
  assert.equal(parsed.data.steps[1]!.agent, 'test-reviewer');
  assert.equal(parsed.data.steps[1]!.role, 'review', 'the post stays');
  // Absent by default: a definition without it parses as before.
  assert.equal('agent' in parsed.data.steps[0]!, false);
});

test('a named agent is one agent name, and the refusal never repeats it', () => {
  for (const name of ['has space', '-dash', '', 'a/b', 'sk-live key']) {
    const def = userCopy();
    def.steps[0]!.agent = name;
    const text = refusal(def);
    assert.match(text, /steps\.0\.agent: not an agent name/, name);
    if (name) assert.equal(text.includes(name), false, `the value is not echoed: ${name}`);
  }
});

test('a built-in names no agent, nor does a job, GitHub or plugin step', () => {
  const builtin = fullCopy();
  builtin.steps[0]!.agent = 'someone';
  assert.match(refusal(builtin), /steps\.0\.agent: a built-in pipeline names no agent/);
  assert.match(refusal(withGithub({ ...OPEN_PR, agent: 'someone' })), /steps\.4\.agent: only a part step the daemon chains/);
  assert.match(refusal(withGithub(OPEN_PR, { ...WAIT_CHECKS, agent: 'someone' })), /steps\.5\.agent: only a part step the daemon chains/);
  assert.match(refusal(withGithub({ ...PLUGIN_STEP, agent: 'someone' })), /steps\.4\.agent: only a part step the daemon chains/);
});

// ── A person's step (`human`) ───────────────────────────────────────────────

/** code → sign-off (a person: approves or sends back) → merge. */
function withPerson(person: Record<string, unknown> = {}): Record<string, unknown> & { steps: Record<string, unknown>[] } {
  return {
    id: 'signed', name: 'Signed off', version: 1, builtin: false,
    steps: [
      { id: 'code', kind: 'code', role: 'code', on: { pass: 'sign-off' } },
      {
        id: 'sign-off', kind: 'human', instructions: 'Read the change.',
        output: { decision: { type: 'enum', values: ['ok', 'redo'] }, notes: { type: 'markdown', required: false } },
        proof: [{ id: 'review_verdict', field: 'decision', equals: 'ok' }],
        on: { pass: 'merge', fail: 'code' },
        ...person,
      },
      { id: 'merge', kind: 'merge', role: 'merge', terminal: true, output: { merged_sha: { type: 'git_sha' } }, proof: [{ id: 'merged_sha', field: 'merged_sha' }] },
    ],
  };
}

test('a person\'s step has no role nor model, an assignee, and leaves on its verdict', () => {
  const parsed = pipelineDefinitionSchema.safeParse(withPerson({ assignee: { user: 'u-1' } }));
  assert.ok(parsed.success, parsed.error?.message);
  const step = parsed.data.steps[1]!;
  assert.equal(step.role, undefined);
  assert.deepEqual(step.assignee, { user: 'u-1' });
  // Absent: the chain's owner; an agent's step parses as before.
  assert.equal(pipelineDefinitionSchema.parse(withPerson()).steps[1]!.assignee, undefined);
  assert.equal('assignee' in parsed.data.steps[0]!, false);
  assert.match(refusal(withPerson({ role: 'review' })), /steps\.1\.role: a person's step has no role/);
  assert.match(refusal(withPerson({ model: 'm', backend: 'b' })), /steps\.1\.(backend|model): a person's step takes no model/);
  assert.match(refusal(withPerson({ agent: 'someone' })), /steps\.1\.agent: only a part step the daemon chains/);
  assert.match(refusal(withPerson({ assignee: { user: '' } })), /steps\.1\.assignee/);
});

test('a person\'s step proves only a verdict on what they hand over, never an approval or a merge', () => {
  assert.match(refusal(withPerson({ proof: [{ id: 'review_verdict', field: 'decision', equals: 'ok' }, { id: 'approved_by_human' }] })),
    /steps\.1\.proof\.1\.id: a person's step is already their decision/);
  assert.match(refusal(withPerson({ output: { sha: { type: 'git_sha' } }, proof: [{ id: 'merged_sha', field: 'sha' }], on: { pass: 'merge' } })),
    /steps\.1\.proof\.0\.id: a person's step proves only a review_verdict/);
  // Without a verdict proof it only passes: a fail transition leads nowhere,
  // so the graph does not count it.
  const passOnly = withPerson({ proof: [], on: { pass: 'merge' } });
  assert.ok(pipelineDefinitionSchema.safeParse(passOnly).success);
});

test('a person\'s step proves one verdict at most: its form has one verdict field; a stored copy reads as written', () => {
  const twice = withPerson({
    output: {
      decision: { type: 'enum', values: ['ok', 'redo'] },
      severity: { type: 'enum', values: ['minor_7f3a', 'major_7f3a'] },
    },
    proof: [
      { id: 'review_verdict', field: 'decision', equals: 'ok' },
      { id: 'review_verdict', field: 'severity', equals: 'minor_7f3a' },
    ],
  });
  const message = refusal(twice);
  assert.match(message, /steps\.1\.proof\.1\.id: the person's step "sign-off" already proves a review_verdict: its form has one verdict field/);
  assert.doesNotMatch(message, /severity|7f3a/, 'no value of the proof is echoed');
  // A stored or frozen copy keeps running as it was written: its first proof decides.
  const stored = storedPipelineDefinitionSchema.safeParse(twice);
  assert.ok(stored.success, stored.error?.message);
  assert.equal(stored.data.steps[1]!.proof.length, 2);
  // One verdict, as before.
  assert.deepEqual(pipelineDefinitionSchema.parse(withPerson()).steps[1]!.proof, [{ id: 'review_verdict', field: 'decision', equals: 'ok' }]);
});

test('a person\'s step may be the entry step, never a job step or a built-in\'s', () => {
  const first = withPerson();
  first.steps = [first.steps[1]!, first.steps[0]!, first.steps[2]!];
  first.steps[0]!.on = { pass: 'code' };
  first.steps[1]!.on = { pass: 'merge' };
  const parsed = pipelineDefinitionSchema.safeParse(first);
  assert.ok(parsed.success, parsed.error?.message);
  assert.match(refusal(withPerson({ scope: 'job', createdBy: 'pilot', on: {} })), /steps\.1\.scope: a person's step is a part step/);
  const builtin = fullCopy();
  builtin.steps[1] = { id: 'review', kind: 'human', on: { pass: 'merge' } };
  assert.match(refusal(builtin), /a built-in pipeline has no person's step/);
});

test('a deadline and the timeout transition go together, only on a person\'s step', () => {
  const parsed = pipelineDefinitionSchema.safeParse(withPerson({ deadlineHours: 48, on: { pass: 'merge', fail: 'code', timeout: 'merge' } }));
  assert.ok(parsed.success, parsed.error?.message);
  assert.equal(parsed.data.steps[1]!.deadlineHours, 48);
  assert.match(refusal(withPerson({ deadlineHours: 48 })), /steps\.1\.on\.timeout: a deadline needs a timeout transition/);
  assert.match(refusal(withPerson({ on: { pass: 'merge', timeout: 'merge' } })), /steps\.1\.deadlineHours: a timeout transition needs a deadline/);
  assert.match(refusal(withPerson({ deadlineHours: 0, on: { pass: 'merge', timeout: 'merge' } })), /steps\.1\.deadlineHours/);
  assert.match(refusal(withPerson({ deadlineHours: 24 * 91, on: { pass: 'merge', timeout: 'merge' } })), /steps\.1\.deadlineHours/);
  const code = withPerson();
  code.steps[0]!.deadlineHours = 4;
  code.steps[0]!.assignee = 'owner';
  const text = refusal(code);
  assert.match(text, /steps\.0\.deadlineHours: only a person's step has a deadline/);
  assert.match(text, /steps\.0\.assignee: only a person's step has an assignee/);
});

test('the graph reads a person\'s fail and timeout transitions as paths the chain can take', () => {
  // The step only the timeout reaches is reachable once there is a deadline.
  const def = withPerson({ deadlineHours: 2, on: { pass: 'merge', fail: 'code', timeout: 'escalate' } });
  def.steps.push({ id: 'escalate', kind: 'review', role: 'review', output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } }, proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }], on: { pass: 'merge', fail: 'code' } });
  const parsed = pipelineDefinitionSchema.parse(def);
  assert.ok(stepsLeadingToTerminal(parsed).has('sign-off'));
});

test('a pipeline may say how its work lands; built-ins say nothing', () => {
  for (const landing of [{ branch: 'job' }, { branch: 'job', finish: 'merge' }, { branch: 'job', finish: 'keep' }, { branch: 'target' }]) {
    const parsed = pipelineDefinitionSchema.safeParse({ ...userCopy(), landing });
    assert.ok(parsed.success, `${JSON.stringify(landing)}: ${parsed.error?.message}`);
    assert.deepEqual(parsed.data.landing, landing);
  }
  // A job branch with a pull request is the open_pr step's own landing.
  assert.ok(pipelineDefinitionSchema.safeParse({ ...withGithub(OPEN_PR), landing: { branch: 'job' } }).success);
  for (const def of BUILTIN_PIPELINES) assert.equal(def.landing, undefined, def.id);
  // A definition stored before the landing existed reads as it was.
  const stored = storedPipelineDefinitionSchema.parse(userCopy());
  assert.equal('landing' in stored, false);
});

test('a landing is refused with no repository step, target beside open_pr, or finish beside target', () => {
  const chore = { id: 'mine', name: 'Mine', version: 1, builtin: false, steps: [{ id: 'note', agentType: 'coder', repository: 'none', terminal: true }] };
  assert.match(refusal({ ...chore, landing: { branch: 'job' } }), /^landing: .*nothing to land/m);
  assert.match(refusal({ ...withGithub(OPEN_PR), landing: { branch: 'target' } }), /^landing\.branch: .*open_pr/m);
  assert.match(refusal({ ...userCopy(), landing: { branch: 'target', finish: 'keep' } }), /^landing\.finish: /m);
  assert.match(refusal({ ...userCopy(), landing: { branch: 'elsewhere' } }), /^landing\.branch: /m);
  assert.match(refusal({ ...userCopy(), landing: { branch: 'job', when: 'now' } }), /landing/);
});
