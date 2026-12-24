/**
 * Tests of the pipeline evaluator (pipeline-evaluator.ts).
 *
 * The built-in definitions must give, step by step, the answers the chain
 * gave when it branched on the mode strings: these cases pin each of them, so
 * a change to a built-in that would alter a chain fails here before it fails
 * in a scenario.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definitionFor, isCodeOnlyPipeline, PIPELINES } from './pipeline-modes.js';
import { MAX_VISITS, type PipelineDefinition } from './pipeline-definition.js';
import {
  docStepFor, documentsStep, entryStepOf, maxIterationsOf, nextStep, partStepById, partStepOf, reachedTerminal, spawnsNext,
  stepOutcome, terminalStepOf, type ChainCounts,
} from './pipeline-evaluator.js';

const full = definitionFor('full');
const self = definitionFor('code-self');
const group = definitionFor('code-group');

test('full: a finished code step spawns its review at the same iteration', () => {
  const next = nextStep(full, { step: 'code', outcome: 'pass', iteration: 2 });
  assert.ok(spawnsNext(next, 'review'));
  assert.equal(next.iteration, 2);
});

test('full: a passing review spawns the merge, a failing one the next code iteration', () => {
  const pass = nextStep(full, { step: 'review', outcome: 'pass', iteration: 1 });
  assert.ok(spawnsNext(pass, 'merge'));
  assert.equal(pass.iteration, 1);
  const fail = nextStep(full, { step: 'review', outcome: 'fail', iteration: 1 });
  assert.ok(spawnsNext(fail, 'code'));
  assert.equal(fail.iteration, 2);
});

test('full: the repair loop waits for a person past maxIterations (3)', () => {
  assert.equal(maxIterationsOf(full, 'review'), 3);
  assert.ok(spawnsNext(nextStep(full, { step: 'review', outcome: 'fail', iteration: 2 }), 'code'));
  const capped = nextStep(full, { step: 'review', outcome: 'fail', iteration: 3 });
  assert.equal(capped.kind, 'waiting');
  assert.equal(capped.kind === 'waiting' && capped.reason, 'max_iterations');
  assert.equal(capped.kind === 'waiting' && capped.step.maxIterations, 3);
});

test('full: an unreadable review waits, it never ends the chain silently', () => {
  const next = nextStep(full, { step: 'review', outcome: 'unreadable', iteration: 1 });
  assert.equal(next.kind, 'waiting');
  assert.equal(next.kind === 'waiting' && next.reason, 'unreadable_output');
});

test('full: the merge spawns the doc, the doc ends the chain', () => {
  assert.ok(spawnsNext(nextStep(full, { step: 'merge', outcome: 'pass', iteration: 1 }), 'doc'));
  assert.deepEqual(nextStep(full, { step: 'doc', outcome: 'pass', iteration: 1 }), { kind: 'ended', reason: 'no_transition' });
});

test('code-self and code-group: the code step is terminal, nothing follows it', () => {
  for (const def of [self, group]) {
    assert.deepEqual(nextStep(def, { step: 'code', outcome: 'pass', iteration: 1 }), { kind: 'ended', reason: 'terminal' }, def.id);
    assert.equal(terminalStepOf(def)?.kind, 'code', def.id);
  }
});

test('a step the definition does not declare ends the chain', () => {
  // A review in a code-only chain, and the grouped merge, which the pilot
  // creates for the whole job and which is not one of the part's steps.
  assert.deepEqual(nextStep(self, { step: 'review', outcome: 'pass', iteration: 1 }), { kind: 'ended', reason: 'not_in_definition' });
  assert.deepEqual(nextStep(group, { step: 'merge', outcome: 'pass', iteration: 1 }), { kind: 'ended', reason: 'not_in_definition' });
  assert.equal(partStepOf(group, 'merge'), undefined);
  assert.deepEqual(nextStep(full, { step: 'chore', outcome: 'pass', iteration: 1 }), { kind: 'ended', reason: 'not_in_definition' });
});

test('the evaluator spawns a review exactly where the mode strings did', () => {
  // Every value tasks.pipeline can hold, plus the fallbacks.
  for (const mode of [...PIPELINES, null, undefined, 'typo']) {
    const next = nextStep(definitionFor(mode), { step: 'code', outcome: 'pass', iteration: 1 });
    assert.equal(spawnsNext(next, 'review'), !isCodeOnlyPipeline(mode), String(mode));
  }
});

test('reachedTerminal: full waits for the merge, the code-only modes for the code', () => {
  assert.equal(terminalStepOf(full)?.kind, 'merge');
  assert.equal(reachedTerminal(full, (s) => s.kind === 'code'), false);
  assert.equal(reachedTerminal(full, (s) => s.kind === 'code' || s.kind === 'merge'), true);
  assert.equal(reachedTerminal(self, (s) => s.kind === 'code'), true);
  assert.equal(reachedTerminal(group, (s) => s.kind === 'code'), true);
});

test('reachedTerminal: a definition without a terminal step never releases', () => {
  const none = { ...full, steps: full.steps.map((s) => ({ ...s, terminal: false })) } as PipelineDefinition;
  assert.equal(reachedTerminal(none, () => true), false);
});

test('documentsStep: a doc for every step of full, none for a code-only part', () => {
  for (const id of ['code', 'review', 'merge']) assert.equal(documentsStep(full, partStepById(full, id)), true, id);
  assert.equal(documentsStep(self, partStepById(self, 'code')), false);
  assert.equal(documentsStep(group, partStepById(group, 'code')), false);
});

test('documentsStep: a task the definition does not declare keeps its doc', () => {
  // The grouped merge of a code-group job, a review or merge created by hand.
  assert.equal(partStepById(group, 'group-merge'), undefined);
  assert.equal(documentsStep(group, partStepById(group, 'group-merge')), true);
  assert.equal(documentsStep(self, partStepById(self, 'review')), true);
  assert.equal(documentsStep(self, undefined), true);
});

test('stepOutcome: a review leaves on its verdict, other kinds on pass', () => {
  const at = (done_comment: string | null) => ({ done_comment, merged_commit_sha: null });
  assert.equal(stepOutcome('review', at('verdict: pass')), 'pass');
  assert.equal(stepOutcome('review', at('verdict: changes_requested\nfix it')), 'fail');
  assert.equal(stepOutcome('review', at('looks fine to me')), 'unreadable');
  assert.equal(stepOutcome('review', at(null)), 'unreadable');
  assert.equal(stepOutcome('code', at(null)), 'pass');
  assert.equal(stepOutcome('merge', at(null)), 'pass');
});

test('a transition to a step missing from a frozen copy ends the chain', () => {
  const broken = {
    ...full,
    steps: full.steps.map((s) => (s.id === 'code' ? { ...s, on: { pass: 'gone' } } : s)),
  } as PipelineDefinition;
  assert.deepEqual(nextStep(broken, { step: 'code', outcome: 'pass', iteration: 1 }), { kind: 'ended', reason: 'no_transition' });
});

/** What a chain already ran and sent back, by step. */
const counts = (visits: Record<string, number>, sentBack: Record<string, number> = {}): ChainCounts => ({
  visits: (id) => visits[id] ?? 0, sentBack: (id) => sentBack[id] ?? 0,
});

/** `full` as an account would copy it, with a person approving `stepId`. */
function approving(stepId: string, change?: (def: PipelineDefinition) => void): PipelineDefinition {
  const def = structuredClone({ ...full, id: 'approved', builtin: false }) as PipelineDefinition;
  const step = def.steps.find((s) => s.id === stepId)!;
  step.proof = [...step.proof, { id: 'approved_by_human' }];
  change?.(def);
  return def;
}

test('approval: a step that passed its proofs waits for a person until approved', () => {
  const def = approving('review');
  for (const approval of [undefined, null, 'pending'] as const) {
    const next = nextStep(def, { step: 'review', outcome: 'pass', iteration: 1, approval });
    assert.equal(next.kind, 'waiting', String(approval));
    assert.equal(next.kind === 'waiting' && next.reason, 'awaiting_approval');
    assert.equal(next.kind === 'waiting' && next.step.id, 'review');
  }
  const approved = nextStep(def, { step: 'review', outcome: 'pass', iteration: 1, approval: 'approved' });
  assert.ok(spawnsNext(approved, 'merge'));
  assert.equal(approved.iteration, 1);
});

test('approval: a failing field proof takes its fail transition without asking anyone', () => {
  const def = approving('review');
  const fail = nextStep(def, { step: 'review', outcome: 'fail', iteration: 1 });
  assert.ok(spawnsNext(fail, 'code'));
  assert.equal(fail.iteration, 2);
  assert.equal(nextStep(def, { step: 'review', outcome: 'unreadable', iteration: 1 }).kind, 'waiting');
});

test('approval: changes requested take the fail transition, bounded by maxIterations', () => {
  const def = approving('review');
  const sent = nextStep(def, { step: 'review', outcome: 'pass', iteration: 1, approval: 'changes_requested' });
  assert.ok(spawnsNext(sent, 'code'));
  assert.equal(sent.iteration, 2);
  const capped = nextStep(def, { step: 'review', outcome: 'pass', iteration: 3, approval: 'changes_requested', counts: counts({}, { review: 2 }) });
  assert.equal(capped.kind === 'waiting' && capped.reason, 'max_iterations');
});

test('approval: changes requested on a step without a fail transition wait for a person', () => {
  const def = approving('code');
  const waiting = nextStep(def, { step: 'code', outcome: 'pass', iteration: 1, approval: 'changes_requested' });
  assert.equal(waiting.kind === 'waiting' && waiting.reason, 'changes_requested');
  assert.equal(waiting.kind === 'waiting' && waiting.step.id, 'code');
  assert.ok(spawnsNext(nextStep(def, { step: 'code', outcome: 'pass', iteration: 1, approval: 'approved' }), 'review'));
});

test('approval: a terminal step ends its chain only once approved', () => {
  const def = approving('merge');
  assert.equal(nextStep(def, { step: 'merge', outcome: 'pass', iteration: 1 }).kind, 'waiting');
  assert.ok(spawnsNext(nextStep(def, { step: 'merge', outcome: 'pass', iteration: 1, approval: 'approved' }), 'doc'));
  const docLess = approving('merge', (d) => { d.steps = d.steps.filter((s) => s.kind !== 'doc'); delete d.steps[2]!.on.pass; });
  assert.deepEqual(nextStep(docLess, { step: 'merge', outcome: 'pass', iteration: 1, approval: 'approved' }), { kind: 'ended', reason: 'terminal' });
});

test('approval: a built-in step never waits, whatever is passed', () => {
  assert.ok(spawnsNext(nextStep(full, { step: 'review', outcome: 'pass', iteration: 1, approval: 'pending' }), 'merge'));
  assert.ok(spawnsNext(nextStep(full, { step: 'code', outcome: 'pass', iteration: 1 }), 'review'));
});

/** `full` with a second review (`security`) between the review and the merge. */
function twoReviews(change?: (def: PipelineDefinition) => void): PipelineDefinition {
  const def = structuredClone({ ...full, id: 'two-reviews', builtin: false }) as PipelineDefinition;
  const review = def.steps.find((s) => s.id === 'review')!;
  const security = { ...structuredClone(review), id: 'security', on: { pass: 'merge', fail: 'code' } };
  review.on = { pass: 'security', fail: 'code' };
  def.steps.splice(2, 0, security);
  change?.(def);
  return def;
}

test('steps: two reviews in a part are told apart by their step, not their kind', () => {
  const def = twoReviews();
  const afterFirst = nextStep(def, { step: 'review', outcome: 'pass', iteration: 1 });
  assert.ok(spawnsNext(afterFirst, 'review'));
  assert.equal(afterFirst.step.id, 'security');
  const afterSecond = nextStep(def, { step: 'security', outcome: 'pass', iteration: 1 });
  assert.ok(spawnsNext(afterSecond, 'merge'));
  const refused = nextStep(def, { step: 'security', outcome: 'fail', iteration: 1 });
  assert.ok(spawnsNext(refused, 'code'));
  assert.equal(refused.iteration, 2);
  // The first part step of a kind is never taken for a task's step.
  assert.equal(partStepOf(def, 'review')?.id, 'review');
  assert.equal(entryStepOf(def)?.id, 'code');
});

test('steps: a backward pass is a loop, counted and bounded like a fail', () => {
  const def = twoReviews((d) => { d.steps.find((s) => s.id === 'merge')!.on = { pass: 'security' }; });
  const back = nextStep(def, { step: 'merge', outcome: 'pass', iteration: 1 });
  assert.ok(spawnsNext(back, 'review'));
  assert.equal(back.step.id, 'security');
  assert.equal(back.iteration, 2);
  const capped = nextStep(def, { step: 'merge', outcome: 'pass', iteration: 3, counts: counts({}, { merge: 2 }) });
  assert.equal(capped.kind === 'waiting' && capped.reason, 'max_iterations');
  assert.equal(capped.kind === 'waiting' && capped.max, 3);
  assert.equal(capped.kind === 'waiting' && capped.by, 'rounds');
});

test('steps: a step stops at its own rounds, whatever round the chain reached', () => {
  const def = twoReviews((d) => { for (const s of d.steps) if (s.kind === 'review') s.maxIterations = 2; });
  // The first review looped once: the second one still has its round.
  const refused = nextStep(def, { step: 'security', outcome: 'fail', iteration: 7, counts: counts({ code: 4 }, { review: 1 }) });
  assert.ok(spawnsNext(refused, 'code'));
  assert.equal(refused.iteration, 8, 'the chain numbers its rounds on');
  const spent = nextStep(def, { step: 'security', outcome: 'fail', iteration: 1, counts: counts({}, { security: 1 }) });
  assert.equal(spent.kind === 'waiting' && spent.bound?.id, 'security');
  assert.equal(spent.kind === 'waiting' && spent.max, 2);
});

test('steps: a loop past the visit budget of the step it leads back to waits for the pilot', () => {
  const def = twoReviews((d) => {
    d.steps.find((s) => s.id === 'code')!.maxVisits = 2;
    d.steps.find((s) => s.id === 'security')!.maxIterations = 5;
  });
  const once = nextStep(def, { step: 'security', outcome: 'fail', iteration: 1, counts: counts({ code: 1 }, {}) });
  assert.ok(spawnsNext(once, 'code'));
  const over = nextStep(def, { step: 'security', outcome: 'fail', iteration: 2, counts: counts({ code: 2 }, { security: 1 }) });
  assert.equal(over.kind, 'waiting');
  assert.equal(over.kind === 'waiting' && over.reason, 'max_iterations');
  assert.equal(over.kind === 'waiting' && over.max, 2);
  assert.equal(over.kind === 'waiting' && over.bound?.id, 'code');
  assert.equal(over.kind === 'waiting' && over.by, 'visits');
  assert.equal(over.kind === 'waiting' && over.step.id, 'security');
  // Within its budget, a forward transition spawns as always.
  const forward = nextStep(def, { step: 'code', outcome: 'pass', iteration: 2, counts: counts({ review: 2 }) });
  assert.ok(spawnsNext(forward, 'review'));
});

test('steps: a loop that re-enters a step through a forward arrow is bounded by that step\'s budget', () => {
  // code → review → security → (fail) review: the loop runs `security` again
  // through review's forward pass. Security may run once.
  const def = twoReviews((d) => {
    const security = d.steps.find((s) => s.id === 'security')!;
    security.maxVisits = 1;
    security.on = { pass: 'merge', fail: 'review' };
  });
  const first = nextStep(def, { step: 'review', outcome: 'pass', iteration: 1, counts: counts({ code: 1, review: 1 }) });
  assert.ok(spawnsNext(first, 'review'));
  assert.equal(first.step.id, 'security');
  const back = nextStep(def, { step: 'security', outcome: 'fail', iteration: 1, counts: counts({ code: 1, review: 1, security: 1 }) });
  assert.equal(spawnsNext(back, 'review') && back.step.id, 'review');
  // Review passes again: a second visit of security, over its budget of one.
  const again = nextStep(def, { step: 'review', outcome: 'pass', iteration: 2, counts: counts({ code: 1, review: 2, security: 1 }, { security: 1 }) });
  assert.equal(again.kind, 'waiting');
  assert.equal(again.kind === 'waiting' && again.reason, 'max_iterations');
  assert.equal(again.kind === 'waiting' && again.bound?.id, 'security');
  assert.equal(again.kind === 'waiting' && again.max, 1);
});

test('steps: a step with no visit budget runs up to the ceiling, whatever its own maxIterations', () => {
  const def = twoReviews();
  assert.equal(partStepById(def, 'code')?.maxIterations, 3);
  const after = (code: number) => nextStep(def, { step: 'security', outcome: 'fail', iteration: 1, counts: counts({ code }) });
  assert.ok(spawnsNext(after(MAX_VISITS - 1), 'code'));
  assert.equal(after(MAX_VISITS).kind, 'waiting');
});

test('steps: the built-ins keep the iteration cap as their only bound', () => {
  assert.ok(spawnsNext(nextStep(full, { step: 'review', outcome: 'fail', iteration: 2 }), 'code'));
  // Whatever else the chain holds: their iteration is the review's count.
  const capped = nextStep(full, { step: 'review', outcome: 'fail', iteration: 3, counts: counts({}) });
  assert.equal(capped.kind === 'waiting' && capped.max, 3);
  assert.equal(capped.kind === 'waiting' && capped.bound?.id, 'review');
});

test('docStepFor: the doc step a pass leads to, else the first doc step', () => {
  assert.equal(docStepFor(full, partStepById(full, 'merge'))?.id, 'doc');
  assert.equal(docStepFor(full, partStepById(full, 'code'))?.id, 'doc');
  assert.equal(docStepFor(self, partStepById(self, 'code')), undefined);
});
