/**
 * A backfill (POST /api/memory/backfill) that starts while another one is still
 * waiting on the model must not run a second pass over the same rules: it joins
 * the running one. The guard is its own flight, separate from the synthesis.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { runBackfill } = await import('./memory-backfill.js');
const { createSingleFlight } = await import('./single-flight.js');
const { runExclusivePass } = await import('./memory-synthesize.js');

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (e: Error) => void } {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('an overlapping caller joins the running run and shares its result', async () => {
  const exclusive = createSingleFlight<number>();
  const gate = deferred();
  let runs = 0;
  const run = async () => { runs++; await gate.promise; return runs; };

  const first = exclusive(run);
  const second = exclusive(run);
  assert.equal(runs, 1, 'the overlapping caller must not start a second run');

  gate.resolve();
  assert.deepEqual(await Promise.all([first, second]), [1, 1]);
});

test('a failed run releases the guard and the joined caller sees the failure', async () => {
  const exclusive = createSingleFlight<void>();
  const gate = deferred();
  const failing = exclusive(async () => { await gate.promise; });
  const joined = exclusive(async () => { throw new Error('must not run'); });
  gate.reject(new Error('model down'));
  await assert.rejects(failing, /model down/);
  await assert.rejects(joined, /model down/);

  let ran = false;
  await exclusive(async () => { ran = true; });
  assert.ok(ran, 'a failure must not leave the guard held');
});

test('two concurrent runBackfill calls share one run (same runId)', async () => {
  const [a, b] = await Promise.all([
    runBackfill({ onlyGlobal: true, dryRun: true }),
    runBackfill({ onlyGlobal: true, dryRun: true }),
  ]);
  assert.equal(a.runId, b.runId, 'the second call must join the first backfill');

  const next = await runBackfill({ onlyGlobal: true, dryRun: true });
  assert.notEqual(next.runId, a.runId, 'a later backfill runs on its own once the first finished');
});

test('a backfill does not join a synthesis pass', async () => {
  const gate = deferred();
  const synthesis = runExclusivePass(async () => { await gate.promise; });
  const result = await runBackfill({ onlyGlobal: true, dryRun: true });
  assert.ok(result.runId, 'the backfill ran while a synthesis pass was in flight');
  gate.resolve();
  await synthesis;
});
