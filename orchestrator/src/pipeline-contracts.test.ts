/**
 * Tests of the built-in contract parsers (pipeline-contracts.ts): each step
 * kind reads its output from today's task fields, never refuses a closing,
 * and hands over exactly the fields its built-in step declares.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  readBuiltinStepOutput, readCodeOutput, readDocOutput, readMergeOutput, readReviewOutput, readStepOutput, type ContractSource,
} from './pipeline-contracts.js';
import { CHAIN_STEP_KINDS } from './pipeline-definition.js';
import { BUILTIN_PIPELINES } from './pipeline-modes.js';
import { parseReviewVerdict } from './review-verdict.js';

const task = (done_comment: string | null, merged_commit_sha: string | null = null): ContractSource =>
  ({ done_comment, merged_commit_sha });

test('code: the close comment is the summary, the merged sha is carried when present', () => {
  assert.deepEqual(readCodeOutput(task('  feature done, tests green \n')), {
    ok: true, output: { summary: 'feature done, tests green', merged_sha: null },
  });
  // code-self: the abbreviated sha is kept as written (no strict check in this slice).
  assert.deepEqual(readCodeOutput(task('merged', 'fe2dd84')), { ok: true, output: { summary: 'merged', merged_sha: 'fe2dd84' } });
  // An automatic close may carry nothing: still a usable output.
  assert.deepEqual(readCodeOutput(task(null)), { ok: true, output: { summary: null, merged_sha: null } });
  assert.deepEqual(readCodeOutput(task('   ')), { ok: true, output: { summary: null, merged_sha: null } });
});

test('review: the verdict line decides, the JSON details are informative', () => {
  assert.deepEqual(readReviewOutput(task('verdict: pass\nLooks good.')), {
    ok: true, output: { verdict: 'pass', findings: null, suggested_fixes: null },
  });
  const comment = [
    'verdict: changes_requested',
    '{"verdict":"changes_requested","findings":["missing test",{"file":"a.ts"}],"suggested_fixes":"add the test"}',
  ].join('\n');
  assert.deepEqual(readReviewOutput(task(comment)), {
    ok: true,
    output: { verdict: 'changes_requested', findings: ['missing test', '{"file":"a.ts"}'], suggested_fixes: 'add the test' },
  });
  // Synonyms are read as today's parser reads them.
  assert.deepEqual(readReviewOutput(task('verdict: lgtm')), {
    ok: true, output: { verdict: 'pass', findings: null, suggested_fixes: null },
  });
  // A truncated JSON is repaired as the coder's feedback is today: the
  // recoverable details survive the cut.
  assert.deepEqual(readReviewOutput(task('verdict: changes_requested\n{"findings":["a","b')), {
    ok: true, output: { verdict: 'changes_requested', findings: ['a', 'b'], suggested_fixes: null },
  });
  assert.deepEqual(readReviewOutput(task('verdict: changes_requested\n{"findings":["a"],"suggested_fixes":"fix the te')), {
    ok: true, output: { verdict: 'changes_requested', findings: ['a'], suggested_fixes: 'fix the te' },
  });
});

test('review: changes requested always hands over the feedback today\'s parser gives the coder', () => {
  // The plain-text paragraph, when there is no usable JSON.
  assert.deepEqual(readReviewOutput(task('verdict: changes_requested\nsuggested_fixes: rename x\n\nThanks.')), {
    ok: true, output: { verdict: 'changes_requested', findings: null, suggested_fixes: 'rename x' },
  });
  // Nothing structured: the whole comment, as the coder receives it.
  const bare = 'verdict: changes_requested\nThe tests do not run.';
  assert.deepEqual(readReviewOutput(task(bare)), {
    ok: true, output: { verdict: 'changes_requested', findings: null, suggested_fixes: bare },
  });
  const { feedback } = parseReviewVerdict(bare);
  assert.equal(feedback, bare);
  // A pass hands over no invented feedback.
  assert.deepEqual(readReviewOutput(task('verdict: pass\nThe tests do not run.')), {
    ok: true, output: { verdict: 'pass', findings: null, suggested_fixes: null },
  });
});

test('review: an unreadable verdict is reported, never guessed', () => {
  for (const comment of [null, '', 'I reviewed it.', '{"verdict":"maybe"}', '{broken']) {
    assert.deepEqual(readReviewOutput(task(comment)), { ok: false, reason: 'unreadable_verdict' }, String(comment));
  }
});

test('merge: the merged sha is the output, its absence is reported', () => {
  const sha = 'a'.repeat(40);
  assert.deepEqual(readMergeOutput(task('merged into main', sha)), { ok: true, output: { merged_sha: sha } });
  assert.deepEqual(readMergeOutput(task('merged into main')), { ok: false, reason: 'missing_merged_sha' });
  assert.deepEqual(readMergeOutput(task('merged', '  ')), { ok: false, reason: 'missing_merged_sha' });
});

test('doc: the close comment is the summary', () => {
  assert.deepEqual(readDocOutput(task('docs updated')), { ok: true, output: { summary: 'docs updated' } });
  assert.deepEqual(readDocOutput(task(null)), { ok: true, output: { summary: null } });
});

test('readStepOutput dispatches to the parser of the kind', () => {
  const t = task('verdict: pass', 'b'.repeat(40));
  assert.deepEqual(readStepOutput('code', t), readCodeOutput(t));
  assert.deepEqual(readStepOutput('review', t), readReviewOutput(t));
  assert.deepEqual(readStepOutput('merge', t), readMergeOutput(t));
  assert.deepEqual(readStepOutput('doc', t), readDocOutput(t));
});

test('each parser hands over only fields its built-in step declares, the required ones always', () => {
  const t = task('verdict: changes_requested\n{"findings":["x"],"suggested_fixes":"y"}', 'c'.repeat(40));
  for (const def of BUILTIN_PIPELINES) {
    for (const step of def.steps) {
      const reading = readBuiltinStepOutput(step, t);
      assert.ok(reading.ok, `${def.id}/${step.id}`);
      const declared = Object.keys(step.output);
      const handed = Object.entries(reading.output).filter(([, v]) => v !== null).map(([k]) => k);
      const undeclared = handed.filter((key) => !declared.includes(key));
      assert.deepEqual(undeclared, [], `${def.id}/${step.id}`);
      for (const [key, field] of Object.entries(step.output)) {
        if (field.required) assert.ok(handed.includes(key), `${def.id}/${step.id} misses the required "${key}"`);
      }
    }
  }
  // `chore` is a step run by an agent type that touches no repository: no
  // built-in has one.
  assert.deepEqual([...CHAIN_STEP_KINDS], ['code', 'review', 'merge', 'doc', 'chore']);
});

test('a merged sha stored on a code task reaches the next step only where the contract declares it', () => {
  // The close route accepts a merged sha on any code task: only code-self declares it.
  for (const sha of ['d'.repeat(40), 'fe2dd84']) {
    for (const def of BUILTIN_PIPELINES) {
      const code = def.steps.find((step) => step.kind === 'code');
      assert.ok(code, def.id);
      const reading = readBuiltinStepOutput(code, task('done', sha));
      assert.ok(reading.ok, def.id);
      if (def.id === 'code-self') {
        assert.equal(reading.output.merged_sha, sha, `${def.id} keeps the sha as written`);
      } else {
        assert.ok(!('merged_sha' in reading.output), `${def.id} must not hand over an undeclared merged_sha`);
      }
      if ('summary' in code.output) assert.equal(reading.output.summary, 'done', `${def.id} keeps its declared summary`);
    }
  }
});
