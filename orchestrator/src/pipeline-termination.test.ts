/**
 * Every pipeline the validation accepts stops, whatever its steps answer.
 *
 * The argument: every task of a chain is a visit of its step, `nextStep`
 * refuses a visit past the step's budget (`visitBudgetOf`), and that budget is
 * at most `MAX_VISITS`. A chain thus never holds more tasks than the sum of its
 * steps' budgets. Checked here on random graphs that passed
 * `pipelineDefinitionSchema`, each run by an adversary that takes any answer
 * keeping the chain alive, on the counts the daemon itself reads
 * (`chainCountsOf`).
 *
 * `npm test -- src/pipeline-termination.test.ts`
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_VISITS, pipelineDefinitionSchema, visitBudgetOf, type PipelineDefinition } from './pipeline-definition.js';
import { chainCountsOf } from './pipeline-chain.js';
import { nextStep, partStepById, type ApprovalState, type ChainNext, type StepOutcome } from './pipeline-evaluator.js';

/** A small seeded generator (mulberry32): the same graphs on every run. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = seeded(20261224);
const below = (n: number): number => Math.floor(random() * n);
const pick = <T>(items: readonly T[]): T => items[below(items.length)]!;

const verdict = { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } };
const verdictProof = { id: 'review_verdict', field: 'verdict', equals: 'pass' };

/** A random graph: any kind anywhere, any arrow to any step, any bounds. */
function randomPipeline(): unknown {
  const size = 2 + below(5);
  const ids = Array.from({ length: size }, (_, i) => `s${i}`);
  const terminal = 1 + below(size - 1);
  return {
    id: 'random', name: 'Random', version: 1, builtin: false,
    steps: ids.map((id, i) => {
      const kind = i === 0 ? 'code' : pick(['code', 'review', 'review', 'human', 'merge']);
      const others = ids.filter((other) => other !== id);
      const approved = kind !== 'human' && random() < 0.3;
      const fails = kind === 'review' || kind === 'human' || approved;
      const timed = kind === 'human' && random() < 0.5;
      return {
        id, kind,
        ...(kind === 'human' ? {} : { role: kind }),
        ...(kind === 'review' || kind === 'human' ? { output: verdict } : {}),
        ...(kind === 'merge' ? { output: { merged_sha: { type: 'git_sha' } } } : {}),
        proof: [
          ...(kind === 'review' || kind === 'human' ? [verdictProof] : []),
          ...(kind === 'merge' ? [{ id: 'merged_sha', field: 'merged_sha' }] : []),
          ...(approved ? [{ id: 'approved_by_human' }] : []),
        ],
        on: {
          ...(i === terminal && random() < 0.5 ? {} : { pass: pick(others) }),
          ...(fails ? { fail: pick(others) } : {}),
          ...(timed ? { timeout: pick(others) } : {}),
        },
        ...(timed ? { deadlineHours: 1 } : {}),
        maxIterations: 1 + below(10),
        ...(random() < 0.3 ? { maxVisits: 1 + below(MAX_VISITS) } : {}),
        terminal: i === terminal,
      };
    }),
  };
}

type Row = { id: string; parent_task_id: string | null; step: string };
type Answer = { outcome: StepOutcome; approval?: ApprovalState };
const ANSWERS: readonly Answer[] = [
  { outcome: 'pass', approval: 'approved' }, { outcome: 'pass', approval: 'changes_requested' },
  { outcome: 'fail' }, { outcome: 'timeout' },
];

/** Runs a chain on answers that keep it going while any does; its tasks. */
function longestRun(definition: PipelineDefinition, limit: number): Row[] {
  const rows: Row[] = [{ id: 't0', parent_task_id: null, step: definition.steps[0]!.id }];
  let iteration = 1;
  while (rows.length <= limit) {
    const last = rows[rows.length - 1]!;
    const counts = chainCountsOf(rows, definition, (row) => partStepById(definition, row.step), last.id);
    const spawned = ANSWERS
      .map((answer) => nextStep(definition, { step: last.step, iteration, counts, ...answer }))
      .filter((next): next is Extract<ChainNext, { kind: 'spawned' }> => next.kind === 'spawned');
    if (spawned.length === 0) return rows;
    const next = pick(spawned);
    iteration = next.iteration;
    rows.push({ id: `t${rows.length}`, parent_task_id: last.id, step: next.step.id });
  }
  return rows;
}

test('every pipeline the validation accepts stops within its visit budgets', () => {
  let accepted = 0;
  let looped = 0;
  for (let tries = 0; tries < 40_000 && accepted < 400; tries++) {
    const parsed = pipelineDefinitionSchema.safeParse(randomPipeline());
    if (!parsed.success) continue;
    accepted++;
    const definition = parsed.data;
    const bound = definition.steps.reduce((sum, step) => sum + visitBudgetOf(step), 0);
    for (let run = 0; run < 5; run++) {
      const rows = longestRun(definition, bound);
      const shown = (): string => JSON.stringify(definition.steps.map(({ id, kind, on, maxIterations, maxVisits }) => ({ id, kind, on, maxIterations, maxVisits })));
      assert.ok(rows.length <= bound, `more than ${bound} tasks: ${shown()}`);
      const { visits, sentBack } = chainCountsOf(rows, definition, (row) => partStepById(definition, row.step));
      for (const step of definition.steps) {
        assert.ok(visits(step.id) <= visitBudgetOf(step), `${step.id} within its visit budget: ${shown()}`);
        assert.ok(sentBack(step.id) < step.maxIterations, `${step.id} within its own rounds: ${shown()}`);
      }
      if (rows.length > definition.steps.length) looped++;
    }
  }
  assert.ok(accepted >= 200, `enough accepted graphs to mean something, got ${accepted}`);
  assert.ok(looped >= 200, `and enough of them looped, got ${looped}`);
});

test('a step no round bound covers still stops: the budget holds without `maxVisits`', () => {
  const parsed = pipelineDefinitionSchema.parse({
    id: 'widest', name: 'Every bound at its widest', version: 1, builtin: false,
    steps: [
      { id: 'code', kind: 'code', role: 'code', on: { pass: 'a' } },
      ...['a', 'b', 'c'].map((id, i, all) => ({
        id, kind: 'review', role: 'review', maxIterations: 10, output: verdict, proof: [verdictProof],
        on: { pass: all[i + 1] ?? 'merge', fail: 'code' },
      })),
      {
        id: 'merge', kind: 'merge', role: 'merge', terminal: true,
        output: { merged_sha: { type: 'git_sha' } }, proof: [{ id: 'merged_sha', field: 'merged_sha' }],
      },
    ],
  });
  for (let run = 0; run < 50; run++) {
    const rows = longestRun(parsed, 1000);
    assert.ok(rows.filter((row) => row.step === 'code').length <= MAX_VISITS);
    assert.ok(rows.length <= MAX_VISITS * parsed.steps.length);
  }
});
