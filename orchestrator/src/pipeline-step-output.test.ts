/**
 * The strict output contract of a user pipeline step
 * (`pipeline-step-output.ts`): every declared field checked by its type, a
 * required one missing named, an undeclared one refused without repeating
 * it, and the closing's own fields (verdict, merged sha, comment) filling the
 * fields the contract names for them, so a pipeline duplicated from a
 * built-in closes as before.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pipelineStepSchema } from './pipeline-definition.js';
import { readUserStepOutput } from './pipeline-step-output.js';

const review = pipelineStepSchema.parse({
  id: 'review', kind: 'review', role: 'review',
  output: {
    decision: { type: 'enum', values: ['approve', 'reject'] },
    risk: { type: 'number', required: false },
    screenshots: { type: 'link_list', required: false },
    summary: { type: 'markdown', required: false },
  },
  proof: [{ id: 'review_verdict', field: 'decision', equals: 'approve' }],
  on: { fail: 'code' },
});
const merge = pipelineStepSchema.parse({
  id: 'merge', kind: 'merge', role: 'merge',
  output: { merged_sha: { type: 'git_sha' } },
  proof: [{ id: 'merged_sha', field: 'merged_sha' }],
});
const SHA = 'a'.repeat(40);

test('a complete output is accepted, and its proof reads the verdict', () => {
  const pass = readUserStepOutput(review, { output: { decision: 'approve', risk: 2 }, comment: 'looks good' });
  assert.deepEqual(pass, { ok: true, output: { decision: 'approve', risk: 2, summary: 'looks good' }, verdict: 'pass', mergedSha: null });
  const fail = readUserStepOutput(review, { output: { decision: 'reject' }, comment: 'no' });
  assert.equal(fail.ok && fail.verdict, 'changes_requested');
});

test('a required field missing and a field of the wrong type are named, values never repeated', () => {
  const missing = readUserStepOutput(review, { output: {}, comment: 'x' });
  assert.equal(missing.ok, false);
  assert.deepEqual(!missing.ok && missing.issues, [{ path: ['output', 'decision'], message: 'required by the step\'s contract (enum)' }]);

  const secret = 'sk-live-0123456789';
  const wrong = readUserStepOutput(review, { output: { decision: secret, risk: 'high', screenshots: ['ftp://x'] } });
  assert.equal(wrong.ok, false);
  const issues = !wrong.ok ? wrong.issues : [];
  assert.deepEqual(issues.map((i) => i.path.join('.')), ['output.decision', 'output.risk', 'output.screenshots']);
  assert.match(issues[0]!.message, /expected one of: approve, reject/);
  assert.ok(!JSON.stringify(issues).includes(secret));
});

test('a field the contract does not declare is refused, counted but not named', () => {
  const r = readUserStepOutput(review, { output: { decision: 'approve', api_key_here: 'x' } });
  assert.equal(r.ok, false);
  const message = !r.ok ? r.issues[0]!.message : '';
  assert.match(message, /one field not in the step's contract \(it hands over: decision, risk, screenshots, summary\)/);
  assert.ok(!message.includes('api_key_here'));
});

test('the closing fields fill the contract: verdict, merged sha, comment', () => {
  const dup = pipelineStepSchema.parse({
    id: 'review', kind: 'review', role: 'review',
    output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] }, summary: { type: 'markdown', required: false } },
    proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
  });
  const viaVerdict = readUserStepOutput(dup, { verdict: 'pass', comment: 'ok' });
  assert.deepEqual(viaVerdict, { ok: true, output: { verdict: 'pass', summary: 'ok' }, verdict: 'pass', mergedSha: null });
  const viaSha = readUserStepOutput(merge, { mergedSha: SHA });
  assert.deepEqual(viaSha, { ok: true, output: { merged_sha: SHA }, verdict: null, mergedSha: SHA });
  // A verdict outside the step's own values is refused like any enum value.
  const foreign = readUserStepOutput(review, { verdict: 'pass' });
  assert.equal(foreign.ok, false);
});

test('an explicit summary wins over the closing comment', () => {
  const r = readUserStepOutput(review, {
    output: { decision: 'approve', summary: 'Handover: the login flow is covered.' },
    comment: 'Reviewed the diff, ran the tests.',
  });
  assert.deepEqual(r, {
    ok: true,
    output: { decision: 'approve', summary: 'Handover: the login flow is covered.' },
    verdict: 'pass',
    mergedSha: null,
  });
  // An empty summary is a summary left out: the comment stands in.
  const blank = readUserStepOutput(review, { output: { decision: 'approve', summary: '  ' }, comment: 'ok' });
  assert.equal(blank.ok && blank.output.summary, 'ok');
});

test('a verdict or sha given twice must agree', () => {
  const r = readUserStepOutput(merge, { output: { merged_sha: SHA }, mergedSha: 'b'.repeat(40) });
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.issues[0]!.message : '', /differs from the merged sha given with the closing/);
});

test('an output that is not an object, or too large, is refused as a whole', () => {
  for (const output of ['text', [1], 3]) {
    const r = readUserStepOutput(review, { output });
    assert.deepEqual(!r.ok && r.issues, [{ path: ['output'], message: 'expected an object of named fields' }]);
  }
  const big = readUserStepOutput(review, { output: { decision: 'approve', summary: 'x'.repeat(70_000) } });
  assert.equal(!big.ok && big.issues[0]!.path.join('.'), 'output');
});
