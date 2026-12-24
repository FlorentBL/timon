/**
 * What each pipeline of a plan does with the job's branch, as the planner card
 * says it (`series-plan-landings.ts`), and the `landings` its answer sends:
 * only what the daemon would not take by itself.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerLandings, defaultOverride, pipelineBranchPlans, type LandingPipeline } from './series-plan-landings';
import type { SeriesPlanLanding } from '../components/series-plan-form';
import type { PipelineStepView } from '../plugins-client/kanban/pipeline-types';

const step = (id: string, kind: PipelineStepView['kind'], extra: Partial<PipelineStepView> = {}): PipelineStepView => ({
  id, kind, instructions: '', output: {}, proof: [], on: {}, maxIterations: 3, terminal: false, scope: 'part', createdBy: 'daemon', ...extra,
});
const code = [step('code', 'code', { terminal: true })];
const own = (id: string, landing?: LandingPipeline['landing'], steps = code): LandingPipeline => ({ id, builtin: false, steps, ...(landing ? { landing } : {}) });
const PR: SeriesPlanLanding = { project: 'acme', mode: 'pr', prefix: 'feat/', branch: 'feat/job', base_ref: 'origin/main', target: 'main' };
const LOCAL: SeriesPlanLanding = { ...PR, mode: 'local', base_ref: 'main' };

test('each pipeline lands as it says, else as its project; a further branch adds the pipeline id', () => {
  const pipelines = [
    { id: 'full', builtin: true, steps: [] },
    own('kept', { branch: 'job', finish: 'keep' }),
    own('flat', { branch: 'target' }),
    own('write', undefined, [step('doc', 'doc', { terminal: true })]),
  ];
  const local = pipelineBranchPlans(LOCAL, pipelines);
  assert.equal(local.get('full')!.kind, 'target', 'a built-in follows a project that merges locally');
  assert.deepEqual(local.get('kept'), { kind: 'branch', branch: 'feat/job', branchKind: 'new', finish: 'keep', pr: false, prDecides: false, first: true });
  assert.deepEqual(local.get('flat'), { kind: 'target', target: 'main', suggested: 'feat/job-flat' });
  assert.deepEqual(local.get('write'), { kind: 'none' });

  const pr = pipelineBranchPlans(PR, pipelines);
  const branchOf = (id: string) => { const p = pr.get(id)!; return p.kind === 'branch' ? p.branch : null; };
  assert.equal(branchOf('full'), 'feat/job');
  assert.equal(branchOf('kept'), 'feat/job-kept');
  assert.equal(pr.get('flat')!.kind, 'target', 'its own landing wins over the project');
});

test('the answer names a pipeline only for what the daemon would not take by itself', () => {
  const pipelines = [own('kept', { branch: 'job', finish: 'keep' }), own('plain')];
  const plans = pipelineBranchPlans(PR, pipelines);
  assert.deepEqual(answerLandings(PR, plans, pipelines, {}), {}, 'untouched: nothing');
  const kept = plans.get('kept')!;
  if (kept.kind === 'none') throw new Error('kept has a branch');
  // Merging a pipeline that keeps is said; keeping one that merges too.
  const overrides = { kept: { ...defaultOverride(PR, kept), finish: 'merge' as const } };
  assert.deepEqual(answerLandings(PR, plans, pipelines, overrides), { kept: { finish: 'merge' } });
});
