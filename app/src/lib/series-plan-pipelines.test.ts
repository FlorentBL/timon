/**
 * The pipeline rules of the series planner card, apart from the DOM: the
 * roles it shows follow the chosen pipeline's agent steps (the mode's table
 * for a built-in, as before), the rows are pre-filled from the steps' models,
 * a group may follow another pipeline only where each part is a chain of its
 * own, and a built-in leaves the answer as it always was.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  answerPipelines, groupPipelineChoices, groupPipelinesAllowed, planChain, planGroupRoles, planMode, planPipelineOptions,
  planRoleBindings, planRoles, resolvePlanPipeline, stepDefault, whereOfMode, type PlanPipelineOption,
} from './series-plan-pipelines';
import type { KanbanPipelineView, PipelineStepView } from '@/plugins-client/kanban/pipeline-types';

function step(s: Partial<PipelineStepView> & Pick<PipelineStepView, 'id' | 'kind'>): PipelineStepView {
  return {
    role: s.kind, instructions: '', output: {}, proof: [], on: {}, maxIterations: 3, terminal: false, scope: 'part', createdBy: 'daemon', ...s,
  };
}
function view(id: string, name: string, builtin: boolean, steps: PipelineStepView[]): KanbanPipelineView {
  return { id, name, version: 1, builtin, steps, owner_user_id: builtin ? null : 'u1', created_at: null, updated_at: null };
}

const uiFlow = view('ui-flow', 'UI change', false, [
  step({ id: 'code', kind: 'code', on: { pass: 'review' }, model: 'sonnet' }),
  step({ id: 'review', kind: 'review', on: { fail: 'code' }, maxIterations: 2, terminal: true, backend: 'claude', model: 'opus', fallbackBackend: 'codex', fallbackModel: 'gpt-5.5' }),
]);
const options = planPipelineOptions([view('alpha', 'Alpha', false, [step({ id: 'code', kind: 'code', terminal: true })]), uiFlow]);
const byId = (id: string) => options.find((o) => o.id === id)!;

test('the list keeps the three built-ins first, even when the daemon gave none, then the person\'s own by name', () => {
  assert.deepEqual(options.map((o) => o.id), ['full', 'code-self', 'code-group', 'alpha', 'ui-flow']);
  // A built-in the daemon did not list still draws its chain.
  assert.deepEqual(planChain(byId('code-group')), { part: [{ kind: 'code', loopMax: null }], job: [{ kind: 'merge', loopMax: null }] });
  assert.deepEqual(planChain(byId('ui-flow')).part, [{ kind: 'code', loopMax: null }, { kind: 'review', loopMax: 2 }]);
});

test('a place and a pipeline give the mode the daemon expects, and back', () => {
  assert.equal(planMode('here', 'ui-flow'), 'sequential-here');
  assert.equal(planMode('new', 'full'), 'sequential-new-mission');
  assert.equal(planMode('kanban', 'code-self'), 'kanban-code-self');
  assert.equal(planMode('kanban', 'code-group'), 'kanban-code-group');
  assert.equal(planMode('kanban', 'ui-flow'), 'kanban-full');
  assert.deepEqual(whereOfMode('kanban-code-group'), { where: 'kanban', pipeline: 'code-group' });
  assert.deepEqual(whereOfMode('sequential-here'), { where: 'here', pipeline: 'full' });
});

test('the roles follow the agent steps of the chosen pipeline; a built-in keeps the rows it always had', () => {
  assert.deepEqual(planRoles('kanban', byId('full')), ['orchestrator', 'code', 'review', 'merge', 'doc']);
  assert.deepEqual(planRoles('kanban', byId('code-self')), ['orchestrator', 'code', 'doc']);
  assert.deepEqual(planRoles('kanban', byId('ui-flow')), ['orchestrator', 'code', 'review']);
  assert.deepEqual(planRoles('new', byId('ui-flow')), ['orchestrator', 'mission']);
  // A group: its own pipeline's roles, else the series ones; none outside the Kanban.
  assert.deepEqual(planGroupRoles('kanban', byId('full'), byId('ui-flow')), ['code', 'review']);
  assert.deepEqual(planGroupRoles('kanban', byId('ui-flow'), null), ['code', 'review']);
  assert.deepEqual(planGroupRoles('kanban', byId('ui-flow'), byId('full')), ['code', 'review', 'merge', 'doc']);
  assert.deepEqual(planGroupRoles('kanban', byId('full'), byId('code-self')), ['code', 'doc']);
  assert.deepEqual(planGroupRoles('here', byId('full'), null), []);
});

test('the rows are pre-filled from the models the steps set', () => {
  const ui = byId('ui-flow');
  assert.deepEqual(stepDefault(ui, 'review', 'main'), { type: 'pair', pair: { backend: 'claude', model: 'opus' } });
  assert.deepEqual(stepDefault(ui, 'review', 'fallback'), { type: 'pair', pair: { backend: 'codex', model: 'gpt-5.5' } });
  // A model without its backend rides on the backend that runs the step.
  assert.deepEqual(stepDefault(ui, 'code', 'main', 'claude'), { type: 'pair', pair: { backend: 'claude', model: 'sonnet' } });
  assert.deepEqual(stepDefault(ui, 'code', 'main'), { type: 'model', model: 'sonnet' });
  assert.equal(stepDefault(ui, 'code', 'fallback'), undefined);
  assert.equal(stepDefault(ui, 'merge', 'main'), undefined);
  assert.equal(stepDefault(null, 'code', 'main'), undefined);
});

test('a fallback the pipeline turns off, or names by its backend alone, is said as such', () => {
  const off: PlanPipelineOption = { id: 'off', name: 'Off', builtin: false, steps: [
    step({ id: 'code', kind: 'code', fallbackBackend: 'none' }),
    step({ id: 'review', kind: 'review', backend: 'codex', fallbackBackend: 'claude' }),
  ] };
  assert.deepEqual(stepDefault(off, 'code', 'fallback'), { type: 'none' });
  assert.deepEqual(stepDefault(off, 'review', 'fallback'), { type: 'backend', backend: 'claude' });
  assert.deepEqual(stepDefault(off, 'review', 'main'), { type: 'backend', backend: 'codex' });
});

test('the rows follow the project role each step runs on, as the dispatcher reads it', () => {
  const onMerge: PlanPipelineOption = { id: 'on-merge', name: 'On merge', builtin: false, steps: [
    step({ id: 'code', kind: 'code' }),
    step({ id: 'review', kind: 'review', role: 'merge', model: 'opus' }),
    step({ id: 'merge', kind: 'merge', model: 'haiku' }),
  ] };
  // The review step runs on `merge`: no reviewer row, one merger row for both.
  assert.deepEqual(planRoles('kanban', onMerge), ['orchestrator', 'code', 'merge']);
  assert.deepEqual(planRoleBindings(onMerge).map((b) => [b.role, b.steps.map((s) => s.kind)]), [['code', ['code']], ['merge', ['review', 'merge']]]);
  // Two steps sharing a role with different models: each is said.
  assert.deepEqual(stepDefault(onMerge, 'merge', 'main', 'claude'), {
    type: 'mixed',
    steps: [
      { kind: 'review', value: { type: 'pair', pair: { backend: 'claude', model: 'opus' } } },
      { kind: 'merge', value: { type: 'pair', pair: { backend: 'claude', model: 'haiku' } } },
    ],
  });
  // Steps that agree read as one value.
  const agree: PlanPipelineOption = { ...onMerge, steps: onMerge.steps.map((s) => (s.kind === 'code' ? s : { ...s, model: 'opus' })) };
  assert.deepEqual(stepDefault(agree, 'merge', 'main', 'claude'), { type: 'pair', pair: { backend: 'claude', model: 'opus' } });

  const research: PlanPipelineOption = { id: 'r', name: 'R', builtin: false, steps: [
    step({ id: 'code', kind: 'code', role: 'research', model: 'gpt-5.5', backend: 'codex' }),
    // Not a task type: the step runs on its kind, as `stepRoleOf` says.
    step({ id: 'review', kind: 'review', role: 'security' }),
    // Created by the pilot: on its kind, and its models are not read.
    step({ id: 'doc', kind: 'doc', role: 'merge', scope: 'job', createdBy: 'pilot', model: 'ignored' }),
  ] };
  assert.deepEqual(planRoles('kanban', research), ['orchestrator', 'review', 'doc', 'research']);
  assert.deepEqual(planGroupRoles('kanban', byId('full'), research), ['review', 'doc', 'research']);
  assert.deepEqual(stepDefault(research, 'research', 'main'), { type: 'pair', pair: { backend: 'codex', model: 'gpt-5.5' } });
  assert.equal(stepDefault(research, 'doc', 'main'), undefined);
  // A built-in the daemon did not list keeps one row per kind.
  assert.deepEqual(planRoleBindings(byId('full')).map((b) => b.role), ['code', 'review', 'merge', 'doc']);
});

test('a group may follow another pipeline only where each part is a chain of its own', () => {
  assert.equal(groupPipelinesAllowed('kanban', byId('full')), true);
  assert.equal(groupPipelinesAllowed('kanban', byId('ui-flow')), true);
  assert.equal(groupPipelinesAllowed('kanban', byId('code-group')), false);
  assert.equal(groupPipelinesAllowed('here', byId('full')), false);
  assert.deepEqual(groupPipelineChoices(options).map((o) => o.id), ['full', 'code-self', 'alpha', 'ui-flow']);
});

test('the answer names a pipeline only when it is not a built-in, and a group only when it differs', () => {
  assert.deepEqual(answerPipelines('kanban', byId('full'), { simple: null, complex: byId('ui-flow') }), { groups: { complex: 'ui-flow' } });
  assert.deepEqual(answerPipelines('kanban', byId('ui-flow'), { simple: byId('ui-flow') }), { pipeline: 'ui-flow', groups: {} });
  assert.deepEqual(answerPipelines('kanban', byId('code-group'), { simple: byId('ui-flow') }), { groups: {} });
  assert.deepEqual(answerPipelines('new', byId('ui-flow'), { simple: byId('full') }), { groups: {} });
});

test('a pipeline the list no longer has is said missing once the list is read, never before', () => {
  assert.deepEqual(resolvePlanPipeline('gone', options, 'loaded'), { option: null, missing: 'gone', unresolved: false });
  assert.equal(resolvePlanPipeline('ui-flow', options, 'loaded').option?.name, 'UI change');
  assert.deepEqual(resolvePlanPipeline(undefined, options, 'loaded'), { option: null, missing: null, unresolved: false });
  // Before the list is read, or when it could not be: kept, never judged missing.
  for (const list of ['loading', 'failed'] as const) {
    const kept = resolvePlanPipeline('gone', options, list);
    assert.equal(kept.missing, null);
    assert.equal(kept.unresolved, true);
    assert.equal(kept.option?.id, 'gone');
  }
  // A built-in is always known.
  assert.equal(resolvePlanPipeline('code-self', planPipelineOptions([]), 'failed').unresolved, false);
});

test('a pipeline that cannot run in the project is kept in the list with why, and resolves like a deleted one', async () => {
  const { unavailableText } = await import('./series-plan-pipelines');
  const reason = { step: 'review', kind: 'review', reason: 'no_agent' } as const;
  const listed = [uiFlow, { ...view('elsewhere', 'Elsewhere', false, []), unavailable: { step: 'code', kind: 'code', reason: 'agent_elsewhere', agent: 'x' } as const }];
  const opts = planPipelineOptions(listed, { 'ui-flow': reason });
  assert.deepEqual(opts.find((o) => o.id === 'ui-flow')!.unavailable, reason, 'the form\'s availability');
  assert.equal(opts.find((o) => o.id === 'elsewhere')!.unavailable?.reason, 'agent_elsewhere', 'the list\'s own');
  assert.equal(opts.find((o) => o.id === 'full')!.unavailable, undefined, 'a built-in is never judged');
  assert.deepEqual(resolvePlanPipeline('ui-flow', opts, 'loaded'), { option: null, missing: 'ui-flow', unresolved: false, unavailable: reason });
  assert.deepEqual(unavailableText(reason), { key: 'taskForm.pipelineUnavailable.noAgent', vars: { kind: 'review' } });
  assert.deepEqual(unavailableText({ step: 'code', kind: 'code', reason: 'agent_elsewhere', agent: 'x' }),
    { key: 'taskForm.pipelineUnavailable.agentElsewhere', vars: { agent: 'x', kind: 'code' } });
  assert.deepEqual(unavailableText({ step: 'merge', kind: 'merge', reason: 'agent_other_repo', agent: 'y' }),
    { key: 'taskForm.pipelineUnavailable.agentOtherRepo', vars: { agent: 'y', kind: 'merge' } });
  assert.deepEqual(unavailableText({ step: 'merge', kind: 'merge', reason: 'runner_other_repo' }),
    { key: 'taskForm.pipelineUnavailable.runnerOtherRepo', vars: { kind: 'merge' } });
});
