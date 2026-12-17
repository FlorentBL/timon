/**
 * A manual synthesis (POST /api/memory/synthesize) that starts while the
 * nightly pass is still waiting on the curator model must not run a second
 * pass over the same raw facts: it joins the running one.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { runExclusivePass, runSynthesisNow } = await import('./memory-synthesize.js');

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (e: Error) => void } {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('a pass started while another runs joins it instead of curating the facts twice', async () => {
  const gate = deferred();
  let runs = 0;
  const pass = async () => { runs++; await gate.promise; };

  const nightly = runExclusivePass(pass);
  const manual = runExclusivePass(pass);
  assert.equal(runs, 1, 'the overlapping caller must not start a second pass');

  gate.resolve();
  await Promise.all([nightly, manual]);
  assert.equal(runs, 1);
});

test('the next pass runs normally once the previous one finished', async () => {
  let runs = 0;
  const pass = async () => { runs++; };
  await runExclusivePass(pass);
  await runExclusivePass(pass);
  assert.equal(runs, 2);
});

test('a failed pass releases the lock and the joined caller sees the failure', async () => {
  const gate = deferred();
  const failing = runExclusivePass(async () => { await gate.promise; });
  const joined = runExclusivePass(async () => { throw new Error('must not run'); });
  gate.reject(new Error('curator down'));
  await assert.rejects(failing, /curator down/);
  await assert.rejects(joined, /curator down/);

  let ran = false;
  await runExclusivePass(async () => { ran = true; });
  assert.ok(ran, 'a failure must not leave the lock held');
});

test('runSynthesisNow goes through the lock (nothing to curate on an empty home)', async () => {
  await runSynthesisNow();
  await Promise.all([runSynthesisNow(), runSynthesisNow()]);
});
