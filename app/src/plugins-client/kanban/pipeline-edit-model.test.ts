/**
 * The editor's own rules for a pipeline's line (`pipeline-edit-model.ts`):
 * whatever a person inserts or removes, the steps stay a line the daemon
 * accepts — checked against the daemon's schema itself, loaded by path — and
 * the API's issues land on the step and field they name.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  canNameAgent, canRemoveStep, canRenameField, changeStepKind, definitionBody, kindChoices, runnerChoice, setDefaultRunner, setRunnerAgent, setRunnerPost, defaultStep, failTargets, hasChanges, insertableKinds, insertStep, issueField, issueStep, NEW_PIPELINE_ID,
  passBackTargets, isEarlier, setMaxVisits, setTransition, transitionTargets, humanStep, insertBuiltStep, templateStep, setDeadline, setAssignee,
  newPipelineDraft, newProof, normalizeLine, pipelineIssues, readIssues, removeOutputField, removeProof, removeStep, setOutputField, setProof, setStepFallback,
  rolesFor, setStepModel, SLUG, stepIssues,
  detachedFromTemplate, inheritedContractOf, isInheritedField, isInheritedProof,
  fallbackFromTemplate, fallbackNeverLocked, modelFromTemplate, resetStepFallback, resetStepModel, setStepNeverSwitch,
  insertFirstStep, replaceableKinds, replaceStep,
  type PipelineIssue,
} from './pipeline-edit-model';
import { setAgentType } from './agent-type-model';
import { LANDING_CHOICES, landingChoice, landingOf, landingView, touchesRepository } from './pipeline-landing';
import type { PipelineStepProof, PipelineStepView } from './pipeline-types';

type SafeParse = { safeParse: (input: unknown) => { success: boolean; error?: { issues: unknown[] } } };

async function daemonSchema(): Promise<SafeParse> {
  const src = resolve(process.cwd(), '..', 'orchestrator', 'src');
  const definition = await import(pathToFileURL(resolve(src, 'pipeline-definition.ts')).href) as { pipelineDefinitionSchema: SafeParse };
  return definition.pipelineDefinitionSchema;
}

function accepted(schema: SafeParse, steps: PipelineStepView[]): void {
  const parsed = schema.safeParse({ id: 'mine', name: 'Mine', version: 1, builtin: false, steps });
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
}

const line = (steps: PipelineStepView[]) => steps.filter((s) => s.scope === 'part').map((s) => ({
  id: s.id, pass: s.on.pass, fail: s.on.fail, terminal: s.terminal,
}));

/** A line of one code step, as a pipeline started with a code step is. */
function codeLine(): PipelineStepView[] {
  return insertFirstStep(defaultStep('code', [])).steps;
}

test('a new pipeline starts with no step; its first step alone ends the chain, and the "+" after it offers every kind', async () => {
  const schema = await daemonSchema();
  const draft = newPipelineDraft('Mine');
  assert.equal(draft.version, 0);
  assert.deepEqual(draft.steps, []);
  assert.equal(schema.safeParse({ id: 'mine', name: 'Mine', version: 1, builtin: false, steps: [] }).success, false, 'the daemon needs a step');
  const first = insertFirstStep(defaultStep('code', []));
  assert.equal(first.id, 'code');
  assert.deepEqual(line(first.steps), [{ id: 'code', pass: undefined, fail: undefined, terminal: true }]);
  accepted(schema, first.steps);
  assert.deepEqual(insertableKinds(first.steps, 'code'), ['code', 'review', 'merge', 'doc']);
  // A person's step or a review may start the chain too (the entry step is free).
  accepted(schema, insertFirstStep(humanStep([])).steps);
  assert.equal(insertFirstStep(defaultStep('doc', [])).steps[0]!.terminal, false, 'a doc never ends the chain');
});

test('a step replaced keeps its id, place and the arrows it can carry; what it cannot carry is listed', async () => {
  const schema = await daemonSchema();
  // code → review (fails back to code) → merge, terminal.
  let steps = insertStep(codeLine(), 'code', 'merge').steps;
  steps = insertStep(steps, 'code', 'review').steps;
  assert.deepEqual(line(steps).map((s) => s.id), ['code', 'review', 'merge']);
  assert.equal(steps[1]!.on.fail, 'code');

  // The review replaced by a code step: same id and place, the pass kept, the
  // fail gone (a code step cannot fail), and said.
  const asCode = replaceStep(steps, 'review', setAgentType(defaultStep('code', steps), 'coder'));
  assert.deepEqual(asCode.steps.map((s) => s.id), ['code', 'review', 'merge']);
  const replaced = asCode.steps[1]!;
  assert.equal(replaced.kind, 'code');
  assert.equal(replaced.agentType, 'coder');
  assert.deepEqual(replaced.on, { pass: 'merge' });
  assert.deepEqual(asCode.removed, [{ step: 'review', event: 'fail', to: 'code' }]);
  accepted(schema, asCode.steps);

  // Replaced by a person's step with a decision: it may fail, the fail stays;
  // the template's fields come with it, the round bound stays the step's.
  const person = replaceStep(steps, 'review', humanStep(steps));
  assert.equal(person.steps[1]!.kind, 'human');
  assert.equal(person.steps[1]!.id, 'review');
  assert.deepEqual(person.steps[1]!.on, { pass: 'merge', fail: 'code' });
  assert.equal(person.steps[1]!.maxIterations, steps[1]!.maxIterations);
  assert.deepEqual(Object.keys(person.steps[1]!.output), ['decision', 'comment']);
  assert.deepEqual(person.removed, []);
  accepted(schema, person.steps);

  // A template's settings: its reference, contract, proofs and models.
  const template = {
    id: 'audit', version: 2, executor: 'agent' as const, agentType: 'reviewer',
    output: { verdict: { type: 'enum' as const, values: ['pass', 'changes_requested'], required: true } },
    proof: [{ id: 'review_verdict' as const, field: 'verdict', equals: 'pass' }],
    backend: 'claude', model: 'opus',
  };
  const fromTemplate = replaceStep(steps, 'merge', templateStep(template, steps.filter((s) => s.id !== 'merge'))!);
  const merge = fromTemplate.steps[2]!;
  assert.equal(merge.id, 'merge');
  assert.equal(merge.template, 'audit@2');
  assert.deepEqual([merge.agentType, merge.backend, merge.model], ['reviewer', 'claude', 'opus']);
  assert.equal(merge.terminal, true, 'still the end of the chain');
  // A review's fail never leads into a merge: the review's way back to the
  // code step goes when the code step becomes a merge, and is listed.
  const intoMerge = replaceStep(steps, 'code', setAgentType(defaultStep('merge', []), 'merger'));
  assert.deepEqual(intoMerge.removed, [{ step: 'review', event: 'fail', to: 'code' }], 'the arrow of another step is listed too');

  // A person's step with a deadline replaced by an agent's: the timeout goes.
  const timed = setDeadline(replaceStep(steps, 'review', humanStep(steps)).steps, 'review', 24);
  assert.equal(timed[1]!.on.timeout, 'merge');
  const untimed = replaceStep(timed, 'review', setAgentType(defaultStep('code', timed), 'coder'));
  assert.equal(untimed.steps[1]!.deadlineHours, undefined);
  assert.equal(untimed.steps[1]!.on.timeout, undefined);
  assert.ok(untimed.removed.some((r) => r.event === 'timeout'));
  accepted(schema, untimed.steps);

  // A doc only replaces the last step of a line, never the only one.
  assert.deepEqual(replaceableKinds(steps, 'merge'), ['code', 'review', 'merge', 'doc']);
  assert.deepEqual(replaceableKinds(steps, 'review'), ['code', 'review', 'merge']);
  assert.deepEqual(replaceableKinds(codeLine(), 'code'), ['code', 'review', 'merge']);
});

test('inserting keeps a line: each step passes to the next, the review loops back, the terminal is the last non-doc step', async () => {
  const schema = await daemonSchema();
  let steps = codeLine();
  steps = insertStep(steps, 'code', 'merge').steps;
  assert.deepEqual(line(steps), [
    { id: 'code', pass: 'merge', fail: undefined, terminal: false },
    { id: 'merge', pass: undefined, fail: undefined, terminal: true },
  ]);
  // Any kind fits between two steps, a kind already there included; the doc
  // only at the end of the line.
  assert.deepEqual(insertableKinds(steps, 'code'), ['code', 'review', 'merge']);
  assert.deepEqual(insertableKinds(steps, 'merge'), ['code', 'review', 'merge', 'doc']);
  const review = insertStep(steps, 'code', 'review');
  assert.equal(review.id, 'review');
  steps = insertStep(review.steps, 'merge', 'doc').steps;
  assert.deepEqual(line(steps), [
    { id: 'code', pass: 'review', fail: undefined, terminal: false },
    { id: 'review', pass: 'merge', fail: 'code', terminal: false },
    { id: 'merge', pass: 'doc', fail: undefined, terminal: true },
    { id: 'doc', pass: undefined, fail: undefined, terminal: false },
  ]);
  accepted(schema, steps);
  // Nothing after the doc, which leads nowhere.
  assert.deepEqual(insertableKinds(steps, 'doc'), []);
  // A second review between the review and the merge: two steps of one kind.
  const second = insertStep(steps, 'review', 'review');
  assert.equal(second.id, 'review-2');
  assert.deepEqual(line(second.steps).map((s) => [s.id, s.pass]), [
    ['code', 'review'], ['review', 'review-2'], ['review-2', 'merge'], ['merge', 'doc'], ['doc', undefined],
  ]);
  accepted(schema, second.steps);
  // The new review and merge already carry what the daemon requires of them.
  const r = steps.find((s) => s.id === 'review')!;
  assert.deepEqual(r.proof, [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }]);
  assert.deepEqual(steps.find((s) => s.id === 'merge')!.proof, [{ id: 'merged_sha', field: 'merged_sha' }]);
  assert.equal(steps.find((s) => s.id === 'doc')!.role, 'doc');
});

test('removing a step closes the line over it; the first step can go too', async () => {
  const schema = await daemonSchema();
  let steps = codeLine();
  steps = insertStep(steps, 'code', 'review').steps;
  steps = insertStep(steps, 'review', 'merge').steps;
  assert.equal(canRemoveStep(steps, 'code'), true);
  const noCode = removeStep(steps, 'code');
  assert.deepEqual(noCode.map((s) => s.id), ['review', 'merge'], 'the next step becomes the first');
  assert.equal(noCode[0]!.on.fail, undefined, 'its way back to the removed step goes');
  assert.deepEqual(removeStep(codeLine(), 'code'), [], 'the only step removed: an empty pipeline');
  const noReview = removeStep(steps, 'review');
  assert.deepEqual(line(noReview), [
    { id: 'code', pass: 'merge', fail: undefined, terminal: false },
    { id: 'merge', pass: undefined, fail: undefined, terminal: true },
  ]);
  accepted(schema, noReview);
  const noMerge = removeStep(steps, 'merge');
  assert.deepEqual(line(noMerge).at(-1), { id: 'review', pass: undefined, fail: 'code', terminal: true });
  accepted(schema, noMerge);
});

test('normalizing keeps every arrow back, of any event, and drops a forward fail, a fail off a step that cannot fail, a branch forward', async () => {
  const schema = await daemonSchema();
  const base = codeLine();
  const merge = { ...defaultStep('merge', base), on: { fail: 'code', pass: 'review' } };
  const review = { ...defaultStep('review', base), on: { fail: 'merge', timeout: 'code' } };
  const steps = normalizeLine([{ ...base[0]!, on: { timeout: 'merge' } }, review, merge]);
  assert.deepEqual(steps.map((s) => s.on), [
    { pass: 'review', timeout: 'review' },
    { pass: 'merge', timeout: 'code' },
    { pass: 'review' },
  ]);
  // The free graph: any other part step, earlier or later, whatever the event;
  // a review still never fails into a merge.
  assert.deepEqual(failTargets(steps, 'review').map((s) => s.id), ['code']);
  assert.deepEqual(failTargets(steps, 'merge').map((s) => s.id), ['code', 'review']);
  assert.deepEqual(transitionTargets(steps, 'code').map((s) => s.id), ['review', 'merge']);
  assert.deepEqual([isEarlier(steps, 'merge', 'code'), isEarlier(steps, 'code', 'merge')], [true, false]);
  assert.deepEqual(setTransition(steps[2]!, 'timeout', 'code').on, { pass: 'review', timeout: 'code' });
  assert.deepEqual(setTransition(steps[2]!, 'pass', undefined).on, {});
  assert.equal(setMaxVisits(steps[1]!, 25).maxVisits, 10, 'never above the ceiling');
  assert.equal('maxVisits' in setMaxVisits({ ...steps[1]!, maxVisits: 4 }, undefined), false);
  assert.deepEqual(passBackTargets(steps, 'merge').map((s) => s.id), ['code', 'review']);
  assert.deepEqual(passBackTargets(steps, 'code'), []);
  accepted(schema, steps);
});

/** A pipeline written through the API: a forward branch (review's timeout
 *  skips to the doc), a forward fail (security fails to the doc), a loop
 *  (merge passes back to code), and a terminal step that is not the last. */
function apiAuthored(): PipelineStepView[] {
  const code = { ...defaultStep('code', []), on: { pass: 'review' } };
  const review = { ...defaultStep('review', []), on: { pass: 'security', fail: 'code', timeout: 'doc' } };
  const security = { ...defaultStep('review', []), id: 'security', on: { pass: 'merge', fail: 'doc' } };
  const merge = { ...defaultStep('merge', []), on: { pass: 'doc' }, terminal: true };
  const doc = { ...defaultStep('doc', []), role: 'doc' };
  return [code, review, security, merge, doc];
}

const edges = (steps: PipelineStepView[]) => Object.fromEntries(steps.map((s) => [s.id, { ...s.on, terminal: s.terminal }]));

test('inserting changes only the arrow it lands on: every other edge and the terminal flag stay', async () => {
  const schema = await daemonSchema();
  const before = apiAuthored();
  accepted(schema, before);
  const { steps, id } = insertStep(before, 'review', 'code');
  const after = edges(steps);
  assert.deepEqual(after[id], { pass: 'security', terminal: false }, 'the new step takes over where review passed');
  assert.deepEqual(after.review, { pass: id, fail: 'code', timeout: 'doc', terminal: false }, 'the timeout branch stays');
  for (const kept of ['code', 'security', 'merge', 'doc']) assert.deepEqual(after[kept], edges(before)[kept], kept);
  accepted(schema, steps);
});

test('removing a step reconnects only the arrows that led to it; the rest of the graph stays', async () => {
  const schema = await daemonSchema();
  const before = apiAuthored();
  const steps = removeStep(before, 'security');
  const after = edges(steps);
  assert.deepEqual(after.review, { pass: 'merge', fail: 'code', timeout: 'doc', terminal: false });
  for (const kept of ['code', 'merge', 'doc']) assert.deepEqual(after[kept], edges(before)[kept], kept);
  accepted(schema, steps);
  // The terminal merge removed: the step that passed to it inherits the flag.
  const noMerge = edges(removeStep(before, 'merge'));
  assert.equal(noMerge.security!.terminal, true);
  assert.equal(noMerge.security!.pass, 'doc', 'its pass goes where the merge led');
  assert.equal(noMerge.code!.terminal, false);
});

test('a kind change keeps the forward branches of the other steps', () => {
  const before = apiAuthored();
  const { steps } = changeStepKind(before, 'security', 'code');
  const after = edges(steps);
  assert.deepEqual(after.security, { pass: 'merge', terminal: false }, 'a code step cannot fail: only its fail goes');
  assert.deepEqual(after.review, edges(before).review, 'the review\'s timeout branch stays');
  assert.deepEqual(after.merge, edges(before).merge);
});

test('a job step keeps no transition, and is not where a "+" inserts', () => {
  const steps = normalizeLine([
    { ...defaultStep('code', []), terminal: true },
    { ...defaultStep('merge', []), id: 'group-merge', scope: 'job', createdBy: 'pilot', on: { pass: 'code' } },
  ]);
  assert.deepEqual(steps[1]!.on, {});
  assert.equal(steps[0]!.terminal, true);
  assert.deepEqual(insertableKinds(steps, 'group-merge'), []);
  // The grouped merge is the pilot's: the "+" after the code step offers every kind.
  assert.deepEqual(insertableKinds(steps, 'code'), ['code', 'review', 'merge', 'doc']);
});

test('models: from the agent clears the pair; "never switches" carries no fallback model', () => {
  const step = defaultStep('code', []);
  const own = setStepModel(step, { backend: 'claude', model: 'opus' });
  assert.equal(own.backend, 'claude');
  assert.equal(own.model, 'opus');
  assert.equal('backend' in setStepModel(own, null), false);
  const fallback = setStepFallback(own, { backend: 'codex', model: 'gpt' });
  assert.deepEqual([fallback.fallbackBackend, fallback.fallbackModel], ['codex', 'gpt']);
  const never = setStepFallback(fallback, 'none');
  assert.equal(never.fallbackBackend, 'none');
  assert.equal('fallbackModel' in never, false);
  assert.equal('fallbackBackend' in setStepFallback(never, null), false);
});

test('renaming a contract field onto another field\'s name changes nothing: both fields and their proofs stay', () => {
  const review = defaultStep('review', [defaultStep('code', [])]);
  const withNote = setOutputField(review, 'note', { type: 'text', required: false });
  assert.equal(canRenameField(withNote, 'note', 'verdict'), false);
  assert.equal(canRenameField(withNote, 'note', 'note'), true, 'its own name is not a collision');
  const collided = setOutputField(withNote, 'verdict', withNote.output.note!, 'note');
  assert.equal(collided, withNote, 'refused, unchanged');
  assert.deepEqual(Object.keys(collided.output), ['verdict', 'findings', 'note']);
  assert.deepEqual(collided.output.verdict, review.output.verdict);
  assert.deepEqual(collided.proof, [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }]);
  // Two text fields: the case the daemon's schema would have let through.
  const two = setOutputField(setOutputField(defaultStep('code', []), 'a', { type: 'text', required: true }), 'b', { type: 'text', required: true });
  assert.deepEqual(Object.keys(setOutputField(two, 'a', two.output.b!, 'b').output), ['summary', 'a', 'b']);
});

test('the id of a new draft is outside the grammar of a stored one', () => {
  assert.equal(SLUG.test(NEW_PIPELINE_ID), false);
  assert.equal(newPipelineDraft('New pipeline').id, NEW_PIPELINE_ID);
});

test('renaming a contract field keeps its place and the proof that reads it', () => {
  const review = defaultStep('review', [defaultStep('code', [])]);
  const renamed = setOutputField(review, 'outcome', review.output.verdict!, 'verdict');
  assert.deepEqual(Object.keys(renamed.output), ['outcome', 'findings']);
  assert.deepEqual(renamed.proof, [{ id: 'review_verdict', field: 'outcome', equals: 'pass' }]);
  const gone = removeOutputField(renamed, 'outcome');
  assert.deepEqual(Object.keys(gone.output), ['findings']);
  assert.equal(newProof(gone, 'review_verdict'), null, 'no choice field left to read');
  assert.deepEqual(newProof(defaultStep('merge', []), 'merged_sha'), { id: 'merged_sha', field: 'merged_sha' });
});

test('an API issue lands on its step (by id, else by the index sent) and its field', () => {
  const steps = [{ id: 'code' }, { id: 'review' }, { id: 'merge' }];
  const issues: PipelineIssue[] = [
    { path: ['steps', 1, 'proof', 0, 'equals'], message: 'not a value', step: 'review' },
    { path: ['steps', 2, 'model'], message: 'model not served' },
    { path: ['steps'], message: 'exactly one part step must be terminal' },
    { path: ['name'], message: 'too long' },
  ];
  assert.equal(issueStep(issues[0]!, steps), 'review');
  assert.equal(issueStep(issues[1]!, steps), 'merge', 'by the index of the steps sent');
  assert.equal(issueStep(issues[2]!, steps), null);
  assert.equal(issueField(issues[0]!), 'proof.0.equals');
  assert.deepEqual(stepIssues(issues, steps, 'merge', ['backend', 'model']).map((i) => i.message), ['model not served']);
  assert.deepEqual(stepIssues(issues, steps, 'review', ['proof.0']).length, 1);
  assert.deepEqual(stepIssues(issues, steps, 'review', ['proof.1']).length, 0);
  assert.deepEqual(pipelineIssues(issues, steps).map((i) => i.message), ['exactly one part step must be terminal', 'too long']);
});

test('issues are read from a 400 body, anything else dropped', () => {
  assert.deepEqual(readIssues({ issues: [
    { path: ['steps', 0, 'role'], message: 'unknown role', step: 'code' },
    { path: 'nope', message: 'x' },
    null,
    { path: [{}, 'name'], message: 'odd' },
  ] }), [
    { path: ['steps', 0, 'role'], message: 'unknown role', step: 'code' },
    { path: ['name'], message: 'odd' },
  ]);
  assert.deepEqual(readIssues({ error: 'x' }), []);
});

test('changes are the name and the steps; a pipeline never saved always has some', () => {
  const draft = newPipelineDraft('Mine');
  assert.equal(hasChanges(null, draft), true);
  assert.equal(hasChanges(draft, { ...draft, name: ' Mine ' }), false, 'the name is saved trimmed');
  assert.equal(hasChanges(draft, { ...draft, steps: insertStep(draft.steps, 'code', 'doc').steps }), true);
});

test('an approval reads no field: offered once per part step, the daemon accepts it, a rename leaves it alone', async () => {
  const { APPROVAL_PROOF, canAddApproval, setProof } = await import('./pipeline-edit-model');
  const { approvalOtherwise, hasApproval, transitionRuns } = await import('./pipeline-editor-model');
  const schema = await daemonSchema();
  const steps = codeLine();
  const code = steps[0]!;
  assert.equal(canAddApproval(code), true);
  const approved = setProof(code, code.proof.length, { id: APPROVAL_PROOF });
  assert.equal(canAddApproval(approved), false, 'once per step');
  assert.equal(hasApproval(approved), true);
  accepted(schema, [approved, ...steps.slice(1)]);
  assert.deepEqual(setOutputField(approved, 'notes', { type: 'text', required: false }, undefined).proof, [{ id: 'approved_by_human' }]);
  assert.equal(canAddApproval({ ...code, scope: 'job' }), false, 'a step run once per job has no chain to hold');

  const pipeline = { steps: [approved, ...steps.slice(1)] };
  assert.equal(approvalOtherwise(pipeline, approved), 'waits', 'a code step has no way back');
  const review = steps.find((s) => s.kind === 'review');
  if (review) {
    const sent = { ...setProof(review, review.proof.length, { id: APPROVAL_PROOF }), on: { ...review.on, fail: code.id } };
    assert.equal(approvalOtherwise({ steps: [code, sent] }, sent), 'loop');
  }
  // A merge a person sends back into a code step: the daemon runs that fail.
  const merge = { ...code, id: 'merge', kind: 'merge' as const, proof: [{ id: APPROVAL_PROOF }], on: { fail: code.id } };
  assert.equal(transitionRuns({ steps: [code, merge] }, merge, 'fail'), true);
  assert.equal(transitionRuns({ steps: [code, { ...merge, proof: [] }] }, { ...merge, proof: [] }, 'fail'), false);
});

test('a step a person approves may send changes back to any earlier step', async () => {
  const { APPROVAL_PROOF, setProof } = await import('./pipeline-edit-model');
  const { approvalOtherwise, transitionRuns } = await import('./pipeline-editor-model');
  const schema = await daemonSchema();
  let steps = codeLine();
  for (const kind of ['review', 'merge', 'doc'] as const) steps = insertStep(steps, steps.at(-1)!.id, kind).steps;
  const merge = steps.find((s) => s.kind === 'merge');
  const doc = steps.find((s) => s.kind === 'doc');
  assert.ok(merge && doc, 'the draft has a merge and a doc');
  const approvedDoc = setProof(doc, doc.proof.length, { id: APPROVAL_PROOF });
  const line = steps.map((s) => (s.id === doc.id ? approvedDoc : s));
  assert.deepEqual(failTargets(line, doc.id).map((s) => s.kind), ['code', 'review', 'merge'], 'a merge again too');
  accepted(schema, line.map((s) => (s.id === doc.id ? { ...s, on: { fail: merge.id } } : s)));

  // A merge sent back to its review: the daemon runs it, and accepts it.
  const approvedMerge = { ...setProof(merge, merge.proof.length, { id: APPROVAL_PROOF }), on: { ...merge.on, fail: steps.find((s) => s.kind === 'review')!.id } };
  const pipeline = { steps: steps.map((s) => (s.id === merge.id ? approvedMerge : s)) };
  assert.equal(transitionRuns(pipeline, approvedMerge, 'fail'), true);
  assert.equal(approvalOtherwise(pipeline, approvedMerge), 'loop');
  accepted(schema, pipeline.steps);
});

test('the GitHub steps: offered in order, placed at their rank, removed with open_pr, and the remote-write question', async () => {
  const model = await import('./pipeline-edit-model');
  const schema = await daemonSchema();
  const line = codeLine();
  assert.deepEqual(model.insertableGithubKinds(line), ['open_pr']);
  const withPr = model.insertGithubStep(line, 'open_pr').steps;
  assert.deepEqual(model.insertableGithubKinds(withPr), ['wait_checks', 'wait_remote_review', 'wait_remote_merge']);
  const merged = model.insertGithubStep(withPr, 'wait_remote_merge').steps;
  const both = model.insertGithubStep(merged, 'wait_checks').steps;
  assert.deepEqual(both.map((s) => s.kind), ['code', 'open_pr', 'wait_checks', 'wait_remote_merge']);
  const pr = both[1]!;
  assert.deepEqual([pr.role, pr.scope, pr.createdBy], ['merge', 'job', 'pilot']);
  assert.equal('role' in both[2]!, false, 'the daemon runs a wait step: no role');
  assert.deepEqual(both[2]!.proof, [{ id: 'checks_green' }]);
  assert.deepEqual(model.removeStep(both, pr.id).map((s) => s.kind), ['code'], 'the waits go with the pull request');
  assert.deepEqual(model.removeStep(both, both[2]!.id).map((s) => s.kind), ['code', 'open_pr', 'wait_remote_merge']);

  const approved = model.setPublicationApproval(pr, true);
  assert.deepEqual(approved.proof, [{ id: 'approved_by_human' }]);
  assert.deepEqual(model.setPublicationApproval(model.setPublicationApproval(approved, true), true).proof, [{ id: 'approved_by_human' }], 'once');
  assert.deepEqual(model.setPublicationApproval(approved, false).proof, []);
  accepted(schema, model.updateStep(both, pr.id, () => approved));

  assert.equal(model.setOnFail(both[2]!, 'repair').onFail, 'repair');
  assert.equal('onFail' in model.setOnFail({ ...both[2]!, onFail: 'repair' }, 'ask'), false, 'ask is the default: stored as absent');

  assert.equal(model.needsRemoteWriteConfirmation(null, { steps: line }), false, 'nothing written on the forge');
  assert.equal(model.needsRemoteWriteConfirmation(null, { steps: both }), true, 'a new pipeline that opens pull requests');
  assert.equal(model.needsRemoteWriteConfirmation({ steps: both, remoteWrites: { userId: 'u', name: 'U', at: 1 } }, { steps: both }), false, 'already allowed');
  const allowed = { steps: both, remoteWrites: { userId: 'u', name: 'U', at: 1, steps: [pr.id] } };
  assert.equal(model.needsRemoteWriteConfirmation(allowed, { steps: both.map((s) => ({ ...s })) }), false, 'an unchanged copy of the steps');
  assert.equal(model.needsRemoteWriteConfirmation(allowed, { steps: model.updateStep(both, pr.id, () => approved) }), true, 'a remote-writing step changed');
  assert.equal(model.needsRemoteWriteConfirmation({ ...allowed, remoteWrites: { ...allowed.remoteWrites, steps: [] } }, { steps: both }), true, 'a step the decision does not cover');
});

test('a plugin step is built as the daemon accepts it, and one job-ending family hides the other', async () => {
  const { insertableJobKinds, insertPluginStep, insertGithubStep, pluginStep, setStepConfig, writesOnForge, needsRemoteWriteConfirmation } =
    await import('./pipeline-edit-model');
  const schema = await daemonSchema();
  const view = {
    kind: 'acme-notes:post_summary' as const, plugin_id: 'acme-notes', plugin_version: '1.0.0', label: 'Post a summary',
    description: null, scope: 'job' as const,
    config_fields: { title: { type: 'text' as const, required: true } },
    output_fields: { posted: { type: 'boolean' as const, required: true }, level: { type: 'enum' as const, values: ['low', 'high'], required: false } },
    proofs: [{ id: 'acme-notes:is_true', field: 'posted' }], writes_remote: true,
  };
  const extensions = { kinds: [view], proofs: [] };
  const base = codeLine();
  const step = pluginStep(view, base);
  assert.deepEqual(
    { id: step.id, scope: step.scope, createdBy: step.createdBy, role: step.role, output: step.output, proof: step.proof },
    {
      id: 'post-summary', scope: 'job', createdBy: 'daemon', role: undefined,
      output: { posted: { type: 'boolean', required: true }, level: { type: 'enum', values: ['low', 'high'], required: false } },
      proof: [{ id: 'acme-notes:is_true', field: 'posted' }],
    },
  );
  const { steps } = insertPluginStep(base, view);
  const configured = steps.map((s) => (s.id === step.id ? setStepConfig(s, 'title', 'Weekly') : s));
  accepted(schema, configured);
  assert.deepEqual(setStepConfig(configured.at(-1)!, 'title', '').config, {}, 'an empty value is stored as absent');

  assert.deepEqual(insertableJobKinds(base, extensions).plugins.map((k) => k.kind), ['acme-notes:post_summary']);
  assert.deepEqual(insertableJobKinds(base, extensions).github, ['open_pr']);
  assert.deepEqual(insertableJobKinds(steps, extensions).github, [], 'a plugin step hides the GitHub steps');
  assert.deepEqual(insertableJobKinds(insertGithubStep(base, 'open_pr').steps, extensions).plugins, [], 'and the other way round');

  assert.equal(writesOnForge({ steps }, extensions), true, 'a kind that writes remotely asks to allow it');
  assert.equal(writesOnForge({ steps }, { kinds: [{ ...view, writes_remote: false }], proofs: [] }), false);
  assert.equal(needsRemoteWriteConfirmation({ steps: base }, { steps }, extensions), true);
});

// ── Kind and runner ────────────────────────────────────────────────────────


/** code → review → doc, built as the "+" would. */
function codeReviewDoc(): PipelineStepView[] {
  let steps = codeLine();
  steps = insertStep(steps, 'code', 'review').steps;
  return insertStep(steps, 'review', 'doc').steps;
}

test('the kind picker: none on the first step, any kind elsewhere, a doc only at the end of the line', () => {
  const steps = codeReviewDoc();
  assert.equal(kindChoices(steps, 'code'), null, 'the root task stands for the first step');
  assert.deepEqual(kindChoices(steps, 'review'), [
    { kind: 'code', refusal: null },
    { kind: 'review', refusal: null },
    { kind: 'merge', refusal: null },
    { kind: 'doc', refusal: { reason: 'order' } },
  ]);
  const choices = kindChoices(steps, 'doc')!;
  assert.deepEqual(choices.find((c) => c.kind === 'merge'), { kind: 'merge', refusal: null });
});

test('an entry step stored as another kind is offered code only, and turned code it passes the daemon', async () => {
  const schema = await daemonSchema();
  const stored = codeReviewDoc().map((s) => (s.id === 'code' ? { ...s, kind: 'doc' as const, role: 'doc' } : s));
  const draft = { id: 'mine', name: 'Mine', version: 1, builtin: false };
  assert.equal(schema.safeParse({ ...draft, steps: stored }).success, false, 'the daemon refuses a doc entry');
  assert.deepEqual(kindChoices(stored, 'code'), [
    { kind: 'code', refusal: null },
    { kind: 'review', refusal: { reason: 'entry' } },
    { kind: 'merge', refusal: { reason: 'entry' } },
    { kind: 'doc', refusal: null },
  ]);
  const fixed = changeStepKind(stored, 'code', 'code').steps;
  assert.equal(fixed[0]!.kind, 'code');
  const parsed = schema.safeParse({ ...draft, steps: fixed });
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
});

test('a review turned merge takes the merge defaults, keeps the person\'s own, and lists what it dropped', async () => {
  const schema = await daemonSchema();
  let steps = codeReviewDoc();
  steps = updateStepFor(steps, 'review', (s) => ({
    ...s, role: 'research', agent: 'test-reviewer', instructions: 'Be strict.', model: 'opus', backend: 'claude',
    output: { ...s.output, notes: { type: 'text', required: false } },
    proof: [...s.proof, { id: 'approved_by_human' }],
  }));
  const { steps: next, removed } = changeStepKind(steps, 'review', 'merge');
  const merge = next.find((s) => s.id === 'review')!;
  assert.equal(merge.kind, 'merge');
  assert.deepEqual(Object.keys(merge.output), ['notes', 'merged_sha']);
  assert.deepEqual(merge.proof.map((p) => p.id), ['approved_by_human', 'merged_sha']);
  assert.equal(merge.role, 'research', 'a post the person chose stays');
  assert.equal(merge.agent, 'test-reviewer');
  assert.equal(merge.instructions, 'Be strict.');
  assert.equal(merge.model, 'opus');
  assert.deepEqual(removed, [
    { type: 'field', name: 'verdict' },
    { type: 'field', name: 'findings' },
    { type: 'proof', id: 'review_verdict' },
  ]);
  // The approval still sends changes back: its fail to code stays.
  assert.equal(merge.on.fail, 'code');
  accepted(schema, next);
});

test('a kind change drops a transition the new kind cannot run, and the default post follows the kind', async () => {
  const schema = await daemonSchema();
  const { steps: next, removed } = changeStepKind(codeReviewDoc(), 'review', 'merge');
  const merge = next.find((s) => s.id === 'review')!;
  assert.equal(merge.role, 'merge', 'the default post follows the kind');
  assert.deepEqual(removed.find((r) => r.type === 'transition'), { type: 'transition', step: 'review', event: 'fail', to: 'code' });
  accepted(schema, next);
  // And back: a new review gets its loop and its verdict again.
  assert.equal(changeStepKind(next, 'review', 'merge').removed.length, 0, 'the same kind changes nothing');
  const again = changeStepKind(next, 'review', 'review');
  const review = again.steps.find((s) => s.id === 'review')!;
  assert.equal(review.kind, 'review');
  assert.equal(review.on.fail, 'code');
  assert.deepEqual(review.proof.map((p) => p.id), ['review_verdict']);
  assert.deepEqual(again.removed, [{ type: 'field', name: 'merged_sha' }, { type: 'proof', id: 'merged_sha' }]);
  accepted(schema, again.steps);
});

test('a doc step runs on the librarian by default or on another post: a chosen post follows a kind change', async () => {
  const schema = await daemonSchema();
  assert.deepEqual(rolesFor('doc'), ['doc', 'code', 'review', 'merge', 'research', 'chore']);
  assert.equal(rolesFor('merge').includes('doc'), false, 'only a doc step holds the doc post');
  let steps = codeLine();
  steps = insertStep(steps, 'code', 'merge').steps;
  steps = updateStepFor(steps, 'merge', (s) => setRunnerPost(s, 'chore'));
  const { steps: next, removed } = changeStepKind(steps, 'merge', 'doc');
  assert.equal(next.find((s) => s.id === 'merge')!.role, 'chore', 'the post the person chose stays');
  assert.equal(removed.some((r) => r.type === 'role'), false);
  // code → doc: the code step becomes terminal again.
  assert.equal(next.find((s) => s.id === 'code')!.terminal, true);
  accepted(schema, next);
  // A doc step on its default post: the kind's default follows.
  const onDoc = updateStepFor(next, 'merge', setDefaultRunner);
  assert.equal(onDoc.find((s) => s.id === 'merge')!.role, 'doc');
  const back = changeStepKind(onDoc, 'merge', 'merge');
  assert.equal(back.steps.find((s) => s.id === 'merge')!.role, 'merge', 'the doc post never follows to another kind');
  accepted(schema, back.steps);
});

test('the runner: the post of the kind by default, another post, or a named agent', () => {
  const review = defaultStep('review', []);
  assert.equal(runnerChoice(review), 'default');
  const post = setRunnerPost(review, 'research');
  assert.equal(runnerChoice(post), 'post');
  const named = setRunnerAgent(post, 'test-coder');
  assert.equal(runnerChoice(named), 'agent');
  assert.equal(named.role, 'research', 'the post stays beside the agent');
  assert.equal(runnerChoice(setRunnerPost(named, 'review')), 'default', 'choosing a post drops the agent');
  const back = setDefaultRunner(named);
  assert.equal(back.agent, undefined);
  assert.equal(back.role, 'review');
  assert.equal(canNameAgent(review), true);
  assert.equal(canNameAgent({ kind: 'open_pr', scope: 'job', createdBy: 'pilot' }), false);
});

test('a kind change keeps every valid way back on the other steps, and lists each one it breaks', async () => {
  const schema = await daemonSchema();
  // code → review → doc, both later steps approved by a person; the doc's
  // approval sends changes back to the review.
  let three = codeLine();
  three = insertStep(three, 'code', 'review').steps;
  three = insertStep(three, 'review', 'doc').steps;
  three = updateStepFor(three, 'doc', (s) => ({ ...s, proof: [{ id: 'approved_by_human' }], on: { ...s.on, fail: 'review' } }));
  three = updateStepFor(three, 'review', (s) => ({ ...s, proof: [...s.proof, { id: 'approved_by_human' }] }));
  accepted(schema, three);

  // The doc step's approval return to the review is unaffected by turning the doc into a merge.
  const turned = changeStepKind(three, 'doc', 'merge');
  assert.equal(turned.steps.find((s) => s.id === 'doc')!.on.fail, 'review', 'its own approval return stays');
  assert.equal(turned.steps.find((s) => s.id === 'review')!.on.fail, 'code', 'the review keeps its loop');
  assert.equal(turned.removed.filter((r) => r.type === 'transition').length, 0);
  accepted(schema, turned.steps);

  // The review turned merge: the doc's approval return to the code step is
  // not affected by it and stays (normalizing alone drops any fail off a
  // step that is not a review).
  const reviewApproved = updateStepFor(three, 'doc', (s) => ({ ...s, on: { ...s.on, fail: 'code' } }));
  const merged = changeStepKind(reviewApproved, 'review', 'merge');
  assert.equal(merged.steps.find((s) => s.id === 'doc')!.on.fail, 'code', 'another step\'s approval return stays');
  assert.equal(merged.steps.find((s) => s.id === 'review')!.on.fail, 'code', 'the changed step is approved: its return stays');
  assert.deepEqual(merged.removed.filter((r) => r.type === 'transition'), []);
  accepted(schema, merged.steps);

  // An approval may send the work back to any earlier step: the doc's return
  // to a review that is now a merge stays.
  const kept = changeStepKind(three, 'review', 'merge');
  assert.equal(kept.steps.find((s) => s.id === 'doc')!.on.fail, 'review');
  assert.deepEqual(kept.removed.filter((r) => r.type === 'transition'), []);
  accepted(schema, kept.steps);
});

test('a step keeps its template while the person adds to it or edits what the pipeline added; what the template gave waits for a deliberate detach', async () => {
  const schema = await daemonSchema();
  const review: PipelineStepView = { ...defaultStep('review', []), id: 'review', template: 'review@1' };
  const given = inheritedContractOf({ output: review.output, proof: review.proof });
  const firstField = Object.keys(review.output)[0]!;
  // Adding a field or a proof keeps the template: saving adds to its contract.
  const added = setOutputField(review, 'score', { type: 'number', required: false }, undefined, given);
  assert.equal(added.template, 'review@1');
  const approved = setProof(added, added.proof.length, { id: 'approved_by_human' }, given);
  assert.equal(approved.template, 'review@1');
  // Confirming a field or a proof as it is changes nothing, inherited or not.
  assert.equal(setProof(review, 0, structuredClone(review.proof[0]!), given), review);
  assert.equal(setProof(review, 0, structuredClone(review.proof[0]!)), review, 'even before the template is read');
  assert.equal(setOutputField(review, firstField, structuredClone(review.output[firstField]!), undefined, given), review);
  // What the pipeline added is changed, renamed or removed with the template kept.
  const rescored = setOutputField(approved, 'score', { type: 'number', required: true }, undefined, given);
  assert.deepEqual([rescored.template, rescored.output.score?.required], ['review@1', true]);
  const renamed = setOutputField(approved, 'rating', approved.output.score!, 'score', given);
  assert.deepEqual([renamed.template, 'rating' in renamed.output, 'score' in renamed.output], ['review@1', true, false]);
  assert.equal(removeOutputField(approved, 'score', given).template, 'review@1');
  const lastProof = approved.proof.length - 1;
  assert.equal(isInheritedProof(approved, lastProof, given), false);
  assert.deepEqual(removeProof(approved, lastProof, given), { ...approved, proof: approved.proof.slice(0, lastProof) });
  // What the template gave is left as it is, read or not yet read: nothing is
  // unlinked by accident.
  for (const inherited of [given, null]) {
    assert.equal(isInheritedField(review, firstField, inherited), true);
    assert.equal(setOutputField(review, firstField, { type: 'text', required: true }, undefined, inherited), review);
    assert.equal(setOutputField(review, 'renamed', review.output[firstField]!, firstField, inherited), review);
    assert.equal(removeOutputField(review, firstField, inherited), review);
    assert.equal(setProof(review, 0, { ...review.proof[0]!, equals: 'changes_requested' } as PipelineStepProof, inherited), review);
    assert.equal(removeProof(review, 0, inherited), review);
  }
  // Not read yet, a field the pipeline added is taken as given too.
  assert.equal(isInheritedField(approved, 'score', null), true);
  // Detaching is the deliberate way: the step is then written inline and every part of it is the person's.
  const inline = detachedFromTemplate(review);
  assert.equal(inline.template, undefined);
  assert.equal(removeProof(inline, 0).proof.length, review.proof.length - 1);
  assert.equal(setOutputField(inline, firstField, { type: 'text', required: true }).output[firstField]?.type, 'text');
  // A template fixes the kind: another kind is written inline.
  const steps: PipelineStepView[] = [
    { ...defaultStep('code', []), id: 'code', template: 'code@1', on: { pass: 'review' } },
    { ...review, on: { pass: 'merge', fail: 'code' } },
    { ...defaultStep('merge', []), id: 'merge', template: 'merge@1', terminal: true },
  ];
  const turned = changeStepKind(steps, 'review', 'doc').steps;
  assert.equal(turned.find((s) => s.id === 'review')!.template, undefined);
  assert.equal(turned.find((s) => s.id === 'code')!.template, 'code@1', 'the other steps keep theirs');
  accepted(schema, steps);
});

test('the capabilities a step read from its user template are never sent back, and leave with the template', () => {
  const code: PipelineStepView = { ...defaultStep('code', []), id: 'code', template: 'my-code@1', capabilities: ['writes_worktree'], terminal: true };
  // The store derives them again: a proof added here gives the step what it gives.
  const withSha = setProof(code, code.proof.length, { id: 'merged_sha', field: 'merged_sha' });
  const body = definitionBody({ name: ' Self ', steps: [withSha] });
  assert.equal(body.name, 'Self');
  assert.equal('capabilities' in body.steps[0]!, false);
  assert.equal(body.steps[0]!.template, 'my-code@1');
  // The proof the pipeline added goes with the template kept, and the store
  // derives the capabilities again.
  assert.equal(removeProof(withSha, withSha.proof.length - 1, { fields: [], proofs: 0, models: {} }).template, 'my-code@1');
  // A step written inline carries none.
  const detached = detachedFromTemplate(withSha);
  assert.deepEqual([detached.template, detached.capabilities], [undefined, undefined]);
});

test('a person\'s step and a library step inserted on the line: the daemon accepts them, a deadline brings its timeout', async () => {
  const schema = await daemonSchema();
  const base = codeLine();
  const person = insertBuiltStep(base, 'code', humanStep(base));
  assert.equal(person.id, 'sign-off');
  assert.equal(person.steps.find((s) => s.id === 'sign-off')!.terminal, true, 'the step at the end of the path takes the terminal flag');
  accepted(schema, person.steps);
  // No kind to switch to: a person's step stays one.
  assert.equal(kindChoices(person.steps, 'sign-off'), null);

  const security = templateStep({
    id: 'security', version: 2, executor: 'agent', kind: 'review', runner: { role: 'review', agent: 'acme.reviewer' }, backend: 'claude', model: 'opus',
    output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'], required: true } },
    proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
  }, person.steps)!;
  assert.deepEqual(
    { id: security.id, template: security.template, kind: security.kind, role: security.role, agent: security.agent, on: security.on, backend: security.backend },
    { id: 'security', template: 'security@2', kind: 'review', role: 'review', agent: 'acme.reviewer', on: { fail: 'code' }, backend: 'claude' },
  );
  const both = insertBuiltStep(person.steps, 'code', security);
  assert.deepEqual(line(both.steps).map((s) => [s.id, s.pass]), [['code', 'security'], ['security', 'sign-off'], ['sign-off', undefined]]);
  accepted(schema, both.steps);
  const named = templateStep({ id: 'legal', version: 1, executor: 'human', assignee: { user: 'u-2' }, output: {}, proof: [] }, both.steps)!;
  assert.deepEqual([named.kind, named.role, named.assignee, named.template], ['human', undefined, { user: 'u-2' }, 'legal@1']);
  assert.equal(templateStep({ id: 'odd', version: 1, executor: 'agent', output: {}, proof: [] }, both.steps), null, 'no kind, no step');

  // The deadline and its timeout go together, both ways.
  const timed = setDeadline(both.steps, 'security', 5).find((s) => s.id === 'security')!;
  assert.deepEqual([timed.deadlineHours, timed.on.timeout], [5, 'sign-off']);
  const person24 = setDeadline(both.steps, 'sign-off', 24.4);
  const step = person24.find((s) => s.id === 'sign-off')!;
  assert.deepEqual([step.deadlineHours, step.on.timeout], [24, 'code'], 'the last step times out to another one');
  accepted(schema, person24);
  const cleared = setDeadline(person24, 'sign-off', undefined).find((s) => s.id === 'sign-off')!;
  assert.deepEqual(['deadlineHours' in cleared, cleared.on.timeout], [false, undefined]);
  assert.equal(setDeadline(person24, 'sign-off', 99999).find((s) => s.id === 'sign-off')!.deadlineHours, 24 * 90);

  // The owner is the default, stored as absent.
  assert.deepEqual(setAssignee({ ...step, assignee: { user: 'u-1' } }, 'owner').assignee, undefined);
  assert.deepEqual(setAssignee(step, { user: 'u-1' }).assignee, { user: 'u-1' });
});

test('a person\'s step or a human template inserted on the terminal step before a trailing doc takes the terminal flag: drawn order and daemon agree', async () => {
  const schema = await daemonSchema();
  let base = codeLine();
  base = insertStep(base, 'code', 'merge').steps;
  base = insertStep(base, 'merge', 'doc').steps;
  assert.deepEqual(line(base), [
    { id: 'code', pass: 'merge', fail: undefined, terminal: false },
    { id: 'merge', pass: 'doc', fail: undefined, terminal: true },
    { id: 'doc', pass: undefined, fail: undefined, terminal: false },
  ]);
  accepted(schema, base);

  const person = insertBuiltStep(base, 'merge', humanStep(base));
  assert.deepEqual(line(person.steps), [
    { id: 'code', pass: 'merge', fail: undefined, terminal: false },
    { id: 'merge', pass: 'sign-off', fail: undefined, terminal: false },
    { id: 'sign-off', pass: 'doc', fail: undefined, terminal: true },
    { id: 'doc', pass: undefined, fail: undefined, terminal: false },
  ]);
  accepted(schema, person.steps);

  const legal = templateStep({
    id: 'legal', version: 1, executor: 'human', assignee: { user: 'u-2' },
    output: { decision: { type: 'enum', values: ['approve', 'changes_requested'], required: true } },
    proof: [{ id: 'review_verdict', field: 'decision', equals: 'approve' }],
  }, base)!;
  const linked = insertBuiltStep(base, 'merge', legal);
  assert.deepEqual(line(linked.steps), [
    { id: 'code', pass: 'merge', fail: undefined, terminal: false },
    { id: 'merge', pass: 'legal', fail: undefined, terminal: false },
    { id: 'legal', pass: 'doc', fail: undefined, terminal: true },
    { id: 'doc', pass: undefined, fail: undefined, terminal: false },
  ]);
  accepted(schema, linked.steps);

  // Inserted before the terminal step, nothing moves: the flag stays on merge.
  const before = insertBuiltStep(base, 'code', humanStep(base));
  assert.deepEqual(line(before.steps).map((s) => [s.id, s.terminal]), [['code', false], ['sign-off', false], ['merge', true], ['doc', false]]);
  accepted(schema, before.steps);
});

type Resolver = {
  resolveStepTemplates: (raw: unknown, lookup: (id: string, version: number | null) => unknown) => { raw: unknown; issues: unknown[] };
  stepTemplateSchema: { parse: (input: unknown) => unknown };
};

/**
 * A save then a reload, as the daemon does them: the draft's body
 * (`definitionBody`), its steps resolved from their template
 * (`resolveStepTemplates`, loaded by path), parsed by the pipeline schema.
 * The step the editor reads back.
 */
async function savedAndReloaded(step: PipelineStepView, template: Record<string, unknown>): Promise<PipelineStepView> {
  const src = resolve(process.cwd(), '..', 'orchestrator', 'src');
  const resolver = await import(pathToFileURL(resolve(src, 'step-template-definition.ts')).href) as Resolver;
  const stored = resolver.stepTemplateSchema.parse(template);
  // A step that is not a code step reviews the code a step before it wrote.
  const steps = step.kind === 'code' ? [step] : [{ ...defaultStep('code', []), id: 'write', on: { pass: step.id } }, step];
  const { raw, issues } = resolver.resolveStepTemplates(
    { id: 'mine', version: 1, builtin: false, ...definitionBody({ name: 'Mine', steps }) },
    (id) => (id === template.id ? stored : null),
  );
  assert.deepEqual(issues, []);
  const definition = await import(pathToFileURL(resolve(src, 'pipeline-definition.ts')).href) as {
    pipelineDefinitionSchema: { parse: (input: unknown) => { steps: PipelineStepView[] } };
  };
  return definition.pipelineDefinitionSchema.parse(raw).steps.find((s) => s.id === step.id)!;
}

const models = (s: PipelineStepView) => ({ backend: s.backend, model: s.model, fallbackBackend: s.fallbackBackend, fallbackModel: s.fallbackModel });

test('a step linked to a template that sets its models: the reset shows the template\'s, and a save then a reload keeps what the draft showed', async () => {
  const template = {
    id: 'careful', name: 'Careful code', version: 1, builtin: false, executor: 'agent', kind: 'code',
    backend: 'claude', model: 'opus', fallbackBackend: 'none', output: {}, proof: [],
  };
  const inherited = inheritedContractOf(template);
  assert.deepEqual(inherited.models, { backend: 'claude', model: 'opus', fallbackBackend: 'none' });
  const read = await savedAndReloaded({ ...defaultStep('code', []), id: 'code', template: 'careful@1', terminal: true }, template);
  assert.deepEqual(models(read), { backend: 'claude', model: 'opus', fallbackBackend: 'none', fallbackModel: undefined });

  // A primary model of the step's own survives the reload; its reset shows
  // the template's (never "from the agent", which the save would not keep).
  const own = setStepModel(read, { backend: 'codex', model: 'gpt-5' });
  assert.deepEqual([(await savedAndReloaded(own, template)).backend, (await savedAndReloaded(own, template)).model], ['codex', 'gpt-5']);
  const reset = resetStepModel(own, inherited);
  assert.deepEqual([reset.backend, reset.model], ['claude', 'opus']);
  assert.ok(modelFromTemplate(reset, inherited));
  assert.deepEqual(models(await savedAndReloaded(reset, template)), models(reset), 'the draft reads as the reload will');
  // While the template is not read, the reset promises nothing.
  assert.equal(resetStepModel(own, null), own);

  // "Never switch" comes from the template: unticking it has nowhere to go
  // and does nothing, so it never silently comes back after the save.
  assert.ok(fallbackNeverLocked(read, inherited));
  assert.equal(setStepNeverSwitch(read, false, inherited), read);
  assert.equal((await savedAndReloaded(read, template)).fallbackBackend, 'none');
  // A pick in the fallback picker is how such a step switches; its reset gives the template's none back.
  const switching = setStepFallback(read, { backend: 'codex', model: 'gpt-5' });
  assert.ok(!fallbackNeverLocked(switching, inherited));
  assert.deepEqual(models(await savedAndReloaded(switching, template)), models(switching));
  const back = resetStepFallback(switching, inherited);
  assert.equal(back.fallbackBackend, 'none');
  assert.deepEqual(models(await savedAndReloaded(back, template)), models(back));

  // The agent's model goes through the detach: then the reset clears the pair.
  const detached = resetStepModel(resetStepFallback(detachedFromTemplate(read), null), null);
  assert.deepEqual(models(await savedAndReloaded(detached, template)), { backend: undefined, model: undefined, fallbackBackend: undefined, fallbackModel: undefined });
});

test('a step linked to a template whose fallback is a model: "never switch" on and off round-trips through a save', async () => {
  const template = {
    id: 'fast', name: 'Fast review', version: 1, builtin: false, executor: 'agent', kind: 'review',
    fallbackBackend: 'claude', fallbackModel: 'sonnet',
    output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'], required: true } },
    proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
  };
  const inherited = inheritedContractOf(template);
  const read = await savedAndReloaded({ ...defaultStep('review', []), id: 'review', template: 'fast@1', terminal: true, on: {} }, template);
  assert.deepEqual([read.backend, read.fallbackBackend, read.fallbackModel], [undefined, 'claude', 'sonnet']);
  assert.ok(fallbackFromTemplate(read, inherited));
  // The primary stays "from the agent": the template sets none.
  assert.equal(resetStepModel(setStepModel(read, { backend: 'codex', model: 'gpt-5' }), inherited).backend, undefined);

  const never = setStepNeverSwitch(read, true, inherited);
  assert.ok(!fallbackNeverLocked(never, inherited), 'the template has a fallback to go back to');
  assert.equal((await savedAndReloaded(never, template)).fallbackBackend, 'none');
  const again = setStepNeverSwitch(never, false, inherited);
  assert.deepEqual([again.fallbackBackend, again.fallbackModel], ['claude', 'sonnet']);
  assert.deepEqual(models(await savedAndReloaded(again, template)), models(again));
});

test('a person\'s step linked to a template that names its assignee: choosing the owner survives a save then a reload', async () => {
  const sign = humanStep([]);
  const template = {
    id: 'legal', name: 'Legal sign-off', version: 1, builtin: false, executor: 'human', assignee: { user: 'u-legal' },
    instructions: 'Check the licences.', output: sign.output, proof: sign.proof,
  };
  const linked = templateStep({ ...template, executor: 'human' as const }, [])!;
  linked.terminal = true;
  assert.deepEqual(linked.assignee, { user: 'u-legal' });
  assert.deepEqual((await savedAndReloaded(linked, template)).assignee, { user: 'u-legal' }, 'the template\'s person by default');

  const owner = setAssignee(linked, 'owner');
  assert.equal(owner.assignee, 'owner', 'kept explicit: absent would read as the template\'s person');
  assert.equal((await savedAndReloaded(owner, template)).assignee, 'owner');
  const other = setAssignee(owner, { user: 'u-2' });
  assert.deepEqual((await savedAndReloaded(other, template)).assignee, { user: 'u-2' });
  // Detached, the step no longer inherits: the owner is stored as absent again.
  assert.equal(setAssignee(detachedFromTemplate(other), 'owner').assignee, undefined);
});

function updateStepFor(steps: PipelineStepView[], id: string, patch: (s: PipelineStepView) => PipelineStepView): PipelineStepView[] {
  return steps.map((s) => (s.id === id ? patch(s) : s));
}

test('the landing a save sends is one the daemon accepts, and goes when the steps no longer let it be chosen', async () => {
  const schema = await daemonSchema();
  const src = resolve(process.cwd(), '..', 'orchestrator', 'src');
  const daemon = await import(pathToFileURL(resolve(src, 'pipeline-definition.ts')).href) as {
    touchesRepository: (step: PipelineStepView) => boolean;
  };
  const code: PipelineStepView = { ...defaultStep('code', []), id: 'code', terminal: true };
  const doc: PipelineStepView = { ...defaultStep('doc', []), id: 'doc', terminal: true };
  const pr: PipelineStepView = { ...defaultStep('open_pr', []), id: 'pr', scope: 'job', createdBy: 'pilot' };
  for (const s of [code, doc, pr, { ...defaultStep('review', []), id: 'review' }, { ...defaultStep('merge', []), id: 'merge' }]) {
    assert.equal(touchesRepository(s), daemon.touchesRepository(s), `the daemon reads ${s.kind} the same`);
  }

  const kept = definitionBody({ name: 'Mine', steps: [code], landing: { branch: 'job', finish: 'keep' } });
  assert.deepEqual(kept.landing, { branch: 'job', finish: 'keep' });
  const parsed = schema.safeParse({ id: 'mine', version: 1, builtin: false, ...kept });
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
  assert.deepEqual(landingView({ steps: [code], landing: kept.landing }), { kind: 'set', where: 'job', finish: 'keep' });
  assert.deepEqual(landingView({ steps: [code] }), { kind: 'set', where: 'project', finish: 'merge' });

  // Nothing touches the repository, or the open_pr step decides: no landing sent.
  assert.equal('landing' in definitionBody({ name: 'Doc', steps: [doc], landing: { branch: 'target' } }), false);
  assert.deepEqual(landingView({ steps: [doc] }), { kind: 'none' });
  assert.equal('landing' in definitionBody({ name: 'Forge', steps: [code, pr], landing: { branch: 'target' } }), false);
  assert.deepEqual(landingView({ steps: [code, pr] }), { kind: 'pull_request' });

  // Each of the four choices stores its shape, and that shape reads back as the same choice.
  const stored = { project: undefined, target: { branch: 'target' }, job_merge: { branch: 'job', finish: 'merge' }, job_keep: { branch: 'job', finish: 'keep' } };
  for (const choice of LANDING_CHOICES) {
    assert.deepEqual(landingOf(choice), stored[choice], choice);
    const view = landingView({ steps: [code], landing: landingOf(choice) });
    assert.equal(view.kind === 'set' && landingChoice(view), choice, `${choice} reads back`);
  }
  // A job branch stored with no finish reads as merged at the end, as the daemon reads it.
  const bare = landingView({ steps: [code], landing: { branch: 'job' } });
  assert.equal(bare.kind === 'set' && landingChoice(bare), 'job_merge');
  // A landing changed alone is a change to save.
  assert.equal(hasChanges({ name: 'Mine', steps: [code] }, { name: 'Mine', steps: [code], landing: { branch: 'target' } }), true);
  assert.equal(hasChanges({ name: 'Mine', steps: [code], landing: { branch: 'target' } }, { name: 'Mine', steps: [code], landing: { branch: 'target' } }), false);
});
