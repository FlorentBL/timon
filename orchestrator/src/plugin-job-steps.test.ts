/**
 * Tests of the plugin step runner (plugin-job-steps.ts) and the hold it puts
 * on a job's dependents (plugin-job-state.ts, task-deps-gate.ts): a
 * registered kind runs once the job's parts are complete and its outcome
 * drives the job; a timeout, a crash, a proof that does not hold fail it; a
 * plugin that went away makes it wait, never a built-in fallback.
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

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-plugin-job-steps-test-'));

const { db, dbApi } = await import('./db.js');
const { createKanbanPipeline } = await import('./kanban-pipelines.js');
const { registerPluginProof, registerPluginStepKind, resetStepRegistryForTests } = await import('./kanban-step-registry.js');
const { advancePluginJob, runPluginStep } = await import('./plugin-job-steps.js');
const { pluginJobHold, pluginJobOf } = await import('./plugin-job-state.js');
const { taskDepsGate } = await import('./task-deps-gate.js');
type TaskRow = import('./db.js').TaskRow;

type Run = (
  ctx: { config: Record<string, unknown>; signal: AbortSignal }, job: { id: string; parts: { title: string }[] }, ownerUserId: string | null,
) => unknown;

function register(run: Run, opts: { timeoutMs?: number; check?: (value: unknown) => unknown; proofTimeoutMs?: number; pluginId?: string } = {}) {
  const pluginId = opts.pluginId ?? 'acme-notes';
  const kind = registerPluginStepKind(pluginId, '1.0.0', {
    id: 'post_summary', label: 'Post a summary', scope: 'job',
    configFields: { title: { type: 'text' } }, outputFields: { posted: { type: 'boolean' } },
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
  }, run);
  const proof = registerPluginProof(pluginId, '1.0.0', {
    id: 'is_true', label: 'Is true', fieldType: 'boolean', ...(opts.proofTimeoutMs ? { timeoutMs: opts.proofTimeoutMs } : {}),
  },
    opts.check ?? ((value: unknown) => value === true));
  return () => { kind.dispose(); proof.dispose(); };
}

const PASS: Run = async () => ({ outcome: 'pass', output: { posted: true } });

let pipelineId = '';

function reset(): void {
  db.exec('DELETE FROM kanban_pipelines');
  db.exec('DELETE FROM plugin_job_steps');
  resetStepRegistryForTests();
  // The pipeline is saved while its plugin is there.
  const dispose = register(PASS);
  pipelineId = createKanbanPipeline({
    name: `Notes ${randomUUID().slice(0, 6)}`,
    steps: [
      { id: 'code', kind: 'code', role: 'code', terminal: true },
      {
        id: 'summary', kind: 'acme-notes:post_summary', scope: 'job', config: { title: 'Weekly' },
        output: { posted: { type: 'boolean' } }, proof: [{ id: 'acme-notes:is_true', field: 'posted' }],
      },
    ],
  }, null, { checkModels: () => [] }).definition.id;
  dispose();
}

type PartOpts = { title?: string; groupId?: string; ownerUserId?: string; project?: string; deps?: string[]; done?: boolean };

/** A code root following the pipeline, started (its copy frozen) and, unless `done: false`, finished. */
function part(opts: PartOpts = {}): TaskRow {
  const rootId = randomUUID();
  dbApi.createTask(rootId, opts.title ?? 'Add the export', 'tester', {
    type: 'code', pipeline: pipelineId, groupId: opts.groupId ?? null, ownerUserId: opts.ownerUserId ?? null,
    project: opts.project ?? null, deps: opts.deps ?? [],
  });
  dbApi.updateTaskStatus(rootId, 'IN_PROGRESS');
  // The first launch freezes the chain's copy.
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'tester', 'plugin job steps');
  dbApi.assignTaskMission(rootId, missionId);
  if (opts.done !== false) dbApi.updateTaskStatus(rootId, 'DONE', { doneComment: 'done' });
  return dbApi.getTask(rootId)!;
}

/** A started and finished code root following the pipeline, and a task that depends on it. */
function job(opts: PartOpts = {}): { root: TaskRow; dependent: TaskRow } {
  const root = part(opts);
  const dependentId = randomUUID();
  dbApi.createTask(dependentId, 'Next', 'tester', { type: 'chore', deps: [root.id], ownerUserId: opts.ownerUserId ?? null });
  return { root, dependent: dbApi.getTask(dependentId)! };
}

test('the frozen copy records the plugin, and a registered kind runs once the parts are complete', async () => {
  reset();
  const titles: string[] = [];
  register(async (ctx, j) => {
    titles.push(String(ctx.config.title), ...j.parts.map((p) => p.title));
    return { outcome: 'pass', output: { posted: true } };
  });
  const { root, dependent } = job();
  const copy = dbApi.chainDefinitionOf(root);
  assert.equal(copy.source, 'frozen');
  assert.deepEqual(copy.definition.plugins?.['acme-notes:post_summary'], { plugin: 'acme-notes', version: '1.0.0' });
  // Before the step ran, the dependent waits for it.
  const held = taskDepsGate(dependent);
  assert.equal(held.ok, false);
  assert.match(held.ok ? '' : held.waitingFor ?? '', /waits for the plugin step "summary" of its job, which has not run yet/);
  assert.equal(await advancePluginJob(pluginJobOf(root)), 'passed');
  assert.deepEqual(titles, ['Weekly', 'Add the export']);
  assert.equal(taskDepsGate(dependent).ok, true);
  const [row] = dbApi.listPluginJobSteps(root.id);
  assert.equal(row?.status, 'passed');
  assert.equal(row?.plugin_id, 'acme-notes');
  assert.deepEqual(JSON.parse(row!.output!), { posted: true });
});

test('a fail outcome, a proof that does not hold or an output off contract fail the step and hold the dependents', async () => {
  for (const [run, check, reason] of [
    [async () => ({ outcome: 'fail', output: { posted: false } }), undefined, 'outcome_fail'],
    [async () => ({ outcome: 'pass', output: { posted: false } }), undefined, 'proof_failed'],
    [async () => ({ outcome: 'pass', output: { posted: 'yes' } }), undefined, 'invalid_output'],
    [async () => ({ outcome: 'maybe' }), undefined, 'invalid_result'],
    [PASS, () => { throw new Error('boom'); }, 'proof_failed'],
  ] as [Run, ((v: unknown) => unknown) | undefined, string][]) {
    reset();
    register(run, { check });
    const { root, dependent } = job();
    assert.equal(await advancePluginJob(pluginJobOf(root)), 'failed', reason);
    const [row] = dbApi.listPluginJobSteps(root.id);
    assert.equal(row?.reason, reason);
    assert.equal(row?.notified, 1);
    const gate = taskDepsGate(dependent);
    assert.equal(gate.ok, false, reason);
    assert.match(gate.ok ? '' : gate.waitingFor ?? '', new RegExp(`failed \\(${reason}\\)`));
    // A failed step is not run again on its own.
    assert.equal(await advancePluginJob(pluginJobOf(root)), 'failed');
  }
});

test('a run that outlives its time or throws is a fail, and its error text is never repeated', async () => {
  reset();
  let aborted = false;
  register((ctx) => new Promise(() => { ctx.signal.addEventListener('abort', () => { aborted = true; }); }), { timeoutMs: 1000 });
  const slow = job();
  assert.equal(await advancePluginJob(pluginJobOf(slow.root)), 'failed');
  assert.equal(dbApi.listPluginJobSteps(slow.root.id)[0]?.reason, 'timeout');
  assert.equal(aborted, true);

  reset();
  register(() => { const err = new Error('token ghp_leaked_value'); err.name = 'ghp_leaked_name'; throw err; });
  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
  try {
    const crash = job();
    assert.equal(await advancePluginJob(pluginJobOf(crash.root)), 'failed');
    assert.equal(dbApi.listPluginJobSteps(crash.root.id)[0]?.reason, 'crashed');
  } finally {
    console.error = original;
  }
  assert.ok(logged.some((l) => /plugin acme-notes\) of job .* threw \(code: crashed\)/.test(l)));
  assert.ok(!logged.some((l) => l.includes('ghp_leaked_value') || l.includes('ghp_leaked_name')));
  const notes = db.prepare(`SELECT title, body FROM notifications`).all() as { title: string; body: string }[];
  assert.ok(notes.length > 0);
  assert.ok(!notes.some((n) => n.body.includes('ghp_leaked_value') || n.body.includes('ghp_leaked_name')));

  // The same for a proof that throws an error with a name of its own.
  reset();
  register(PASS, { check: () => { const err = new Error('ghp_proof_value'); err.name = 'ghp_proof_name'; throw err; } });
  const proofLogged: string[] = [];
  console.error = (...args: unknown[]) => { proofLogged.push(args.map(String).join(' ')); };
  try {
    const thrown = job();
    assert.equal(await advancePluginJob(pluginJobOf(thrown.root)), 'failed');
  } finally {
    console.error = original;
  }
  assert.ok(proofLogged.some((l) => /proof acme-notes:is_true \(plugin acme-notes\) .* threw \(code: proof_failed\)/.test(l)));
  assert.ok(!proofLogged.some((l) => l.includes('ghp_proof_value') || l.includes('ghp_proof_name')));
});

test('an answer that comes after the deadline is a timeout, and the late result is never applied', async () => {
  // Resolves on its own, after the deadline: the timer answers, the result is dropped.
  reset();
  let resolved = false;
  register(() => new Promise((r) => setTimeout(() => { resolved = true; r({ outcome: 'pass', output: { posted: true } }); }, 1300)), { timeoutMs: 1000 });
  const late = job();
  assert.equal(await advancePluginJob(pluginJobOf(late.root)), 'failed');
  assert.equal(dbApi.listPluginJobSteps(late.root.id)[0]?.reason, 'timeout');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(resolved, true);
  const [row] = dbApi.listPluginJobSteps(late.root.id);
  assert.equal(row?.status, 'failed');
  assert.equal(row?.reason, 'timeout');
  assert.equal(row?.output, null);
  assert.equal(await advancePluginJob(pluginJobOf(late.root)), 'failed');

  // Blocks the thread after an await, past the deadline, then answers a pass:
  // the timer could not fire, the clock still fails the step.
  reset();
  register(async () => {
    await new Promise((r) => setTimeout(r, 10));
    const until = Date.now() + 1300;
    while (Date.now() < until) { /* blocks the thread past the deadline */ }
    return { outcome: 'pass', output: { posted: true } };
  }, { timeoutMs: 1000 });
  const blocked = job();
  assert.equal(await advancePluginJob(pluginJobOf(blocked.root)), 'failed');
  assert.equal(dbApi.listPluginJobSteps(blocked.root.id)[0]?.reason, 'timeout');
  // The daemon goes on once the thread is back: a timer still fires.
  await new Promise((r) => setTimeout(r, 1));
});

test('a proof gone while the run was awaited makes the step wait, and back, only the proofs run', async () => {
  reset();
  let runs = 0;
  let proof: { dispose: () => void } | null = null;
  const addProof = () => registerPluginProof('acme-notes', '1.0.0', { id: 'is_true', label: 'Is true', fieldType: 'boolean' }, (v: unknown) => v === true);
  const kind = registerPluginStepKind('acme-notes', '1.0.0', {
    id: 'post_summary', label: 'Post a summary', scope: 'job',
    configFields: { title: { type: 'text' } }, outputFields: { posted: { type: 'boolean' } },
  }, async () => {
    runs++;
    // The plugin drops its proof while the step's run is in flight.
    proof?.dispose();
    await new Promise((r) => setTimeout(r, 1));
    return { outcome: 'pass', output: { posted: true } };
  });
  proof = addProof();
  const { root, dependent } = job();
  assert.equal(await advancePluginJob(pluginJobOf(root)), 'waiting');
  const [row] = dbApi.listPluginJobSteps(root.id);
  assert.equal(row?.status, 'waiting');
  assert.equal(row?.reason, 'plugin_missing');
  assert.deepEqual(JSON.parse(row!.output!), { posted: true });
  assert.equal(taskDepsGate(dependent).ok, false);
  // Still gone: it keeps waiting, with its output, and the run is not repeated.
  assert.equal(await advancePluginJob(pluginJobOf(root)), 'waiting');
  assert.deepEqual(JSON.parse(dbApi.listPluginJobSteps(root.id)[0]!.output!), { posted: true });
  assert.equal(runs, 1);
  // Back: the proofs are checked on the kept output, the run is not repeated.
  proof = null;
  const back = addProof();
  assert.equal(await advancePluginJob(pluginJobOf(root)), 'passed');
  assert.equal(runs, 1);
  assert.equal(taskDepsGate(dependent).ok, true);
  back.dispose();
  kind.dispose();
});

test('a proof gone while it is pending makes the step wait, whatever it answers, and back, the run is not repeated', async () => {
  for (const answer of ['true', 'false', 'rejected'] as const) {
    reset();
    let runs = 0;
    let checks = 0;
    let proof: { dispose: () => void } | null = null;
    const kind = registerPluginStepKind('acme-notes', '1.0.0', {
      id: 'post_summary', label: 'Post a summary', scope: 'job',
      configFields: { title: { type: 'text' } }, outputFields: { posted: { type: 'boolean' } },
    }, async () => { runs++; return { outcome: 'pass', output: { posted: true } }; });
    // The plugin drops its proof while the check is in flight, then answers.
    const pending = (): Promise<unknown> => {
      checks++;
      proof?.dispose();
      return new Promise((resolve, reject) => setTimeout(() => {
        if (answer === 'rejected') reject(new Error('gone'));
        else resolve(answer === 'true');
      }, 1));
    };
    proof = registerPluginProof('acme-notes', '1.0.0', { id: 'is_true', label: 'Is true', fieldType: 'boolean' }, pending);
    const { root, dependent } = job();
    assert.equal(await advancePluginJob(pluginJobOf(root)), 'waiting', answer);
    const [row] = dbApi.listPluginJobSteps(root.id);
    assert.equal(row?.status, 'waiting', answer);
    assert.equal(row?.reason, 'plugin_missing', answer);
    assert.deepEqual(JSON.parse(row!.output!), { posted: true });
    assert.equal(taskDepsGate(dependent).ok, false);
    assert.equal(checks, 1);
    // Back: only the proof runs, on the kept output.
    proof = null;
    const back = registerPluginProof('acme-notes', '1.0.0', { id: 'is_true', label: 'Is true', fieldType: 'boolean' }, (v: unknown) => v === true);
    assert.equal(await advancePluginJob(pluginJobOf(root)), 'passed', answer);
    assert.equal(runs, 1, answer);
    assert.equal(taskDepsGate(dependent).ok, true);
    back.dispose();
    kind.dispose();
  }
});

test('a kind gone during a run that passed makes the step wait with its output, and back, it resumes without running again', async () => {
  db.exec('DELETE FROM plugin_job_steps');
  resetStepRegistryForTests();
  let runs = 0;
  let kind: { dispose: () => void } | null = null;
  const addKind = (run: () => Promise<unknown>) => registerPluginStepKind('acme-notes', '1.0.0', {
    id: 'post_summary', label: 'Post a summary', scope: 'job', outputFields: { posted: { type: 'boolean' } },
  }, run);
  const dropping = async () => {
    runs++;
    // The plugin goes away while its run is awaited, then answers a pass.
    kind?.dispose();
    await new Promise((r) => setTimeout(r, 1));
    return { outcome: 'pass', output: { posted: true } };
  };
  kind = addKind(dropping);
  // A pipeline whose plugin step has no proof.
  pipelineId = createKanbanPipeline({
    name: `No proof ${randomUUID().slice(0, 6)}`,
    steps: [
      { id: 'code', kind: 'code', role: 'code', terminal: true },
      { id: 'summary', kind: 'acme-notes:post_summary', scope: 'job', output: { posted: { type: 'boolean' } } },
    ],
  }, null, { checkModels: () => [] }).definition.id;
  const { root, dependent } = job();
  assert.equal(await advancePluginJob(pluginJobOf(root)), 'waiting');
  const [row] = dbApi.listPluginJobSteps(root.id);
  assert.equal(row?.status, 'waiting');
  assert.equal(row?.reason, 'plugin_missing');
  assert.deepEqual(JSON.parse(row!.output!), { posted: true });
  assert.equal(taskDepsGate(dependent).ok, false);
  assert.equal(runs, 1);
  // Back: the kept output passes the step, the run (maybe a remote write) is not repeated.
  kind = null;
  const back = addKind(async () => { runs++; return { outcome: 'pass', output: { posted: true } }; });
  assert.equal(await advancePluginJob(pluginJobOf(root)), 'passed');
  assert.equal(runs, 1);
  assert.equal(dbApi.listPluginJobSteps(root.id)[0]?.status, 'passed');
  assert.equal(taskDepsGate(dependent).ok, true);
  back.dispose();
});

test('a run or a proof that holds the daemon\'s thread is interrupted at its deadline and fails', async () => {
  reset();
  let aborted = false;
  register((ctx) => { ctx.signal.addEventListener('abort', () => { aborted = true; }); for (;;) { /* never yields */ } }, { timeoutMs: 1000 });
  const stalled = job();
  const startedAt = Date.now();
  assert.equal(await advancePluginJob(pluginJobOf(stalled.root)), 'failed');
  assert.ok(Date.now() - startedAt < 5_000, 'the deadline, not the loop, ended it');
  assert.equal(dbApi.listPluginJobSteps(stalled.root.id)[0]?.reason, 'timeout');
  assert.equal(aborted, true);

  // Asynchronous first, then stuck: the timer answers for the step.
  reset();
  register(async () => { await new Promise((r) => setTimeout(r, 10)); return new Promise(() => {}); }, { timeoutMs: 1000 });
  const late = job();
  assert.equal(await advancePluginJob(pluginJobOf(late.root)), 'failed');
  assert.equal(dbApi.listPluginJobSteps(late.root.id)[0]?.reason, 'timeout');

  reset();
  register(PASS, { check: () => { for (;;) { /* never yields */ } }, proofTimeoutMs: 200 });
  const proof = job();
  const proofStartedAt = Date.now();
  assert.equal(await advancePluginJob(pluginJobOf(proof.root)), 'failed');
  assert.ok(Date.now() - proofStartedAt < 5_000);
  assert.equal(dbApi.listPluginJobSteps(proof.root.id)[0]?.reason, 'timeout');
  // The daemon goes on: a timer still fires.
  await new Promise((r) => setTimeout(r, 1));
});

test('a proof that answers after its deadline fails the step with a timeout, and its late answer is ignored', async () => {
  reset();
  let answered = false;
  register(PASS, {
    check: () => new Promise((r) => setTimeout(() => { answered = true; r(true); }, 1300)),
    proofTimeoutMs: 1000,
  });
  const { root, dependent } = job();
  assert.equal(await advancePluginJob(pluginJobOf(root)), 'failed');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(answered, true);
  const [row] = dbApi.listPluginJobSteps(root.id);
  assert.equal(row?.status, 'failed');
  assert.equal(row?.reason, 'timeout');
  assert.equal(taskDepsGate(dependent).ok, false);
  assert.equal(await advancePluginJob(pluginJobOf(root)), 'failed');
});

test('a remote-writing kind writes only for a step a person\'s decision covers', async () => {
  reset();
  let runs = 0;
  const kind = registerPluginStepKind('acme-forge', '1.0.0', {
    id: 'open_mr', label: 'Open a merge request', scope: 'job', writesRemote: true, outputFields: { posted: { type: 'boolean' } },
  }, async () => { runs++; return { outcome: 'pass', output: { posted: true } }; });
  const step = { id: 'mr', kind: 'acme-forge:open_mr', scope: 'job', output: { posted: { type: 'boolean' } }, proof: [] };
  const definition = (remoteWrites?: Record<string, unknown>) => ({
    id: 'forge', name: 'Forge', version: 1, builtin: false,
    steps: [{ id: 'code', kind: 'code', role: 'code', terminal: true, proof: [] }, step],
    ...(remoteWrites ? { remoteWrites } : {}),
  }) as never;
  const jobView = { id: 'j', project: null, pipeline: { id: 'forge', version: 1 }, parts: [], outputs: {} };
  const at = { userId: 'alice', name: 'Alice', at: 1 };
  for (const record of [undefined, at, { ...at, steps: [] }, { ...at, steps: ['other'] }]) {
    assert.equal((await runPluginStep(definition(record), step as never, jobView)).reason, 'remote_writes_unrecorded', JSON.stringify(record));
  }
  assert.equal(runs, 0);
  assert.equal((await runPluginStep(definition({ ...at, steps: ['mr'] }), step as never, jobView)).status, 'passed');
  assert.equal(runs, 1);
  kind.dispose();
});

test('a group id reused by another account never joins its job: own parts, own state, own identity', async () => {
  reset();
  const seen: { job: string; parts: string[]; owner: string | null }[] = [];
  register(async (_ctx, j, owner) => { seen.push({ job: j.id, parts: j.parts.map((p) => p.title), owner }); return { outcome: 'pass', output: { posted: true } }; });
  const groupId = randomUUID();
  const mine = job({ groupId, ownerUserId: 'alice', project: 'shop', title: 'Alice part' });
  const theirs = part({ groupId, ownerUserId: 'mallory', project: 'shop', title: 'Mallory part' });
  const elsewhere = part({ groupId, ownerUserId: 'alice', project: 'other', title: 'Other project part' });
  const aliceJob = pluginJobOf(mine.root);
  assert.deepEqual(aliceJob.roots.map((r) => r.id), [mine.root.id]);
  assert.notEqual(aliceJob.id, pluginJobOf(theirs).id);
  assert.notEqual(aliceJob.id, pluginJobOf(elsewhere).id);
  assert.notEqual(aliceJob.id, groupId);

  assert.equal(await advancePluginJob(aliceJob), 'passed');
  assert.deepEqual(seen, [{ job: aliceJob.id, parts: ['Alice part'], owner: 'alice' }]);
  // Mallory's job has its own state: Alice's pass does not release it.
  assert.equal(dbApi.listPluginJobSteps(pluginJobOf(theirs).id).length, 0);
  assert.equal(taskDepsGate(mine.dependent).ok, true);
  const malloryDependent = randomUUID();
  dbApi.createTask(malloryDependent, 'Next', 'tester', { type: 'chore', deps: [theirs.id], ownerUserId: 'mallory' });
  assert.equal(taskDepsGate(dbApi.getTask(malloryDependent)!).ok, false);
});

test('a later part of the job is never held by its plugin steps; a dependent outside it is', async () => {
  reset();
  register(PASS);
  const groupId = randomUUID();
  const first = part({ groupId, ownerUserId: 'alice', title: 'First part' });
  const secondId = randomUUID();
  dbApi.createTask(secondId, 'Second part', 'tester', { type: 'code', pipeline: pipelineId, groupId, ownerUserId: 'alice', deps: [first.id] });
  const outsideId = randomUUID();
  dbApi.createTask(outsideId, 'After the job', 'tester', { type: 'chore', deps: [first.id, secondId], ownerUserId: 'alice' });

  // The second part may start: the plugin steps wait for it, not the reverse.
  assert.equal(taskDepsGate(dbApi.getTask(secondId)!).ok, true);
  assert.equal(await advancePluginJob(pluginJobOf(first)), 'idle');
  assert.equal(taskDepsGate(dbApi.getTask(outsideId)!).ok, false);

  // It runs and ends; the job's plugin steps run and release the dependent outside it.
  dbApi.updateTaskStatus(secondId, 'IN_PROGRESS');
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'tester', 'plugin job steps');
  dbApi.assignTaskMission(secondId, missionId);
  dbApi.updateTaskStatus(secondId, 'DONE', { doneComment: 'done' });
  const outsideHeld = taskDepsGate(dbApi.getTask(outsideId)!);
  assert.equal(outsideHeld.ok, false);
  assert.match(outsideHeld.ok ? '' : outsideHeld.waitingFor ?? '', /plugin step "summary"/);
  assert.equal(await advancePluginJob(pluginJobOf(first)), 'passed');
  assert.equal(taskDepsGate(dbApi.getTask(outsideId)!).ok, true);
});

test('a plugin that went away makes the job wait, never a built-in fallback, and it runs once the plugin is back', async () => {
  reset();
  const { root, dependent } = job();
  assert.equal(await advancePluginJob(pluginJobOf(root)), 'waiting');
  const [row] = dbApi.listPluginJobSteps(root.id);
  assert.equal(row?.reason, 'plugin_missing');
  assert.equal(row?.notified, 1);
  const gate = taskDepsGate(dependent);
  assert.equal(gate.ok, false);
  assert.match(gate.ok ? '' : gate.waitingFor ?? '', /waits \(plugin_missing\)/);
  // Another plugin providing the same name is not the one the copy records.
  const definition = dbApi.chainDefinitionOf(root).definition;
  const step = definition.steps[1]!;
  const outcome = await runPluginStep({ ...definition, plugins: { ...definition.plugins, 'acme-notes:post_summary': { plugin: 'someone-else', version: '1' } } },
    step, { id: 'j', project: null, pipeline: { id: 'p', version: 1 }, parts: [], outputs: {} });
  assert.equal(outcome.reason, 'plugin_missing');
  // Back: the step runs and the job is released.
  register(PASS);
  assert.equal(await advancePluginJob(pluginJobOf(root)), 'passed');
  assert.equal(taskDepsGate(dependent).ok, true);
});

test('a part run again reopens the job: its plugin steps run anew once it is complete', async () => {
  reset();
  let runs = 0;
  register(async () => { runs++; return { outcome: 'pass', output: { posted: true } }; });
  const { root } = job();
  await advancePluginJob(pluginJobOf(root));
  dbApi.updateTaskStatus(root.id, 'IN_PROGRESS');
  assert.equal(await advancePluginJob(pluginJobOf(dbApi.getTask(root.id)!)), 'reopened');
  assert.deepEqual(dbApi.listPluginJobSteps(root.id), []);
  dbApi.updateTaskStatus(root.id, 'DONE', { doneComment: 'again' });
  assert.equal(await advancePluginJob(pluginJobOf(dbApi.getTask(root.id)!)), 'passed');
  assert.equal(runs, 2);
});

test('a built-in chain is never held by the plugin step gate', () => {
  reset();
  const id = randomUUID();
  dbApi.createTask(id, 'Built-in', 'tester', { type: 'code', pipeline: 'code-self' });
  dbApi.updateTaskStatus(id, 'IN_PROGRESS');
  assert.equal(pluginJobHold(dbApi.getTask(id)!), null);
});
