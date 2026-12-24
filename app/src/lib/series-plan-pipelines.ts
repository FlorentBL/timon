/**
 * The pipeline side of the series planner (`series-plan-form.tsx`): where the
 * job runs, which Kanban pipeline its parts follow (for the whole series, then
 * per group), the roles the card shows for it and the models its steps
 * already set.
 *
 * Pure on purpose: the card and its tests share these rules. They mirror
 * `orchestrator/src/series-plan.ts` (`planRoles`, `planGroupRoles`,
 * `partPipeline`), which judges the answer again: a drift shows as a refused
 * plan, never as a plan the person did not see.
 */
import type { ModelPick } from '@/components/model-picker';
import type {
  SeriesPlanGroupRole, SeriesPlanMode, SeriesPlanRole,
} from '@/components/series-plan-form';
import type {
  KanbanPipelineView, PipelineLanding, PipelineStepKind, PipelineStepView, PipelineUnavailable,
} from '@/plugins-client/kanban/pipeline-types';

/** Where the work runs: the three choices at the top of the card. */
export type PlanWhere = 'here' | 'new' | 'kanban';

export const BUILTIN_PLAN_PIPELINES = ['full', 'code-self', 'code-group'] as const;
export type BuiltinPlanPipeline = (typeof BUILTIN_PLAN_PIPELINES)[number];
export const DEFAULT_PLAN_PIPELINE: BuiltinPlanPipeline = 'full';

export function isBuiltinPlanPipeline(id: string | undefined | null): id is BuiltinPlanPipeline {
  return (BUILTIN_PLAN_PIPELINES as readonly string[]).includes(id ?? '');
}

/** The roles each mode shows: the daemon's `ROLES_BY_MODE`, to the role. */
export const ROLES_BY_MODE: Readonly<Record<SeriesPlanMode, readonly SeriesPlanRole[]>> = {
  'sequential-here': ['orchestrator'],
  'sequential-new-mission': ['orchestrator', 'mission'],
  'kanban-full': ['orchestrator', 'code', 'review', 'merge', 'doc'],
  'kanban-code-self': ['orchestrator', 'code', 'doc'],
  'kanban-code-group': ['orchestrator', 'code', 'merge', 'doc'],
};

/** The daemon's `SERIES_PLAN_GROUP_ROLES`: every task type, the project roles
 *  a step may run on. */
const GROUP_ROLES: readonly SeriesPlanGroupRole[] = ['code', 'review', 'merge', 'doc', 'research', 'chore'];

function isTaskRole(value: string | undefined): value is SeriesPlanGroupRole {
  return (GROUP_ROLES as readonly string[]).includes(value ?? '');
}

function isGroupRole(role: SeriesPlanRole): role is SeriesPlanGroupRole {
  return (GROUP_ROLES as readonly string[]).includes(role);
}

/** The mode an answer sends for a place and a series pipeline: a pipeline of
 *  the person's own runs a whole chain, so it rides on `kanban-full`. */
export function planMode(where: PlanWhere, pipeline: string): SeriesPlanMode {
  if (where === 'here') return 'sequential-here';
  if (where === 'new') return 'sequential-new-mission';
  if (pipeline === 'code-self') return 'kanban-code-self';
  if (pipeline === 'code-group') return 'kanban-code-group';
  return 'kanban-full';
}

/** The place and the built-in pipeline a mode stands for (a draft, a mode
 *  read back). */
export function whereOfMode(mode: SeriesPlanMode): { where: PlanWhere; pipeline: BuiltinPlanPipeline } {
  switch (mode) {
    case 'sequential-here': return { where: 'here', pipeline: DEFAULT_PLAN_PIPELINE };
    case 'sequential-new-mission': return { where: 'new', pipeline: DEFAULT_PLAN_PIPELINE };
    case 'kanban-code-self': return { where: 'kanban', pipeline: 'code-self' };
    case 'kanban-code-group': return { where: 'kanban', pipeline: 'code-group' };
    default: return { where: 'kanban', pipeline: 'full' };
  }
}

/** The steps the built-ins run, for when the daemon's list could not be read:
 *  the card still draws their chain and their roles. */
const BUILTIN_CHAINS: Record<BuiltinPlanPipeline, { part: PipelineStepKind[]; job: PipelineStepKind[] }> = {
  full: { part: ['code', 'review', 'merge', 'doc'], job: [] },
  'code-self': { part: ['code'], job: [] },
  'code-group': { part: ['code'], job: ['merge'] },
};

/** One entry of the card's pipeline list. */
export type PlanPipelineOption = {
  id: string;
  /** The stored name; a built-in's is translated by the card. */
  name: string;
  builtin: boolean;
  /** Empty for a built-in the daemon's list did not give. */
  steps: PipelineStepView[];
  /** How its work lands, when it says (an own pipeline only). */
  landing?: PipelineLanding;
  /** Why it cannot run in the job's project (a step's named agent is
   *  elsewhere, a post has no agent): offered disabled, with the reason. */
  unavailable?: PipelineUnavailable;
};

/** Why each pipeline cannot run in the project, by id: the series plan form's
 *  `pipeline_availability`, or the list's own `unavailable` (`?project=`). */
export type PipelineAvailability = Readonly<Record<string, PipelineUnavailable>>;

/** The reason a pipeline is offered disabled, as a dictionary key and its values. */
export function unavailableText(u: PipelineUnavailable): { key: string; vars: Record<string, string> } {
  if (u.reason === 'no_agent_type') return { key: 'taskForm.pipelineUnavailable.noAgentType', vars: { agentType: u.agentType } };
  if (u.reason === 'agent_elsewhere') return { key: 'taskForm.pipelineUnavailable.agentElsewhere', vars: { agent: u.agent, kind: u.kind } };
  if (u.reason === 'agent_other_repo') return { key: 'taskForm.pipelineUnavailable.agentOtherRepo', vars: { agent: u.agent, kind: u.kind } };
  if (u.reason === 'runner_other_repo') return { key: 'taskForm.pipelineUnavailable.runnerOtherRepo', vars: { kind: u.kind } };
  if (u.reason === 'template_unresolved') return { key: 'taskForm.pipelineUnavailable.templateUnresolved', vars: { kind: u.kind, step: u.step } };
  return { key: 'taskForm.pipelineUnavailable.noAgent', vars: { kind: u.kind } };
}

/** Why a project's default pipeline is not applied, as the daemon says it
 *  (`orchestrator/src/project-default-pipeline.ts`). */
export type ProjectDefaultRefusal =
  | { pipeline: string; reason: 'not_found' | 'grouped' }
  | { pipeline: string; reason: 'unavailable'; unavailable: PipelineUnavailable };

/** That reason, as a dictionary key and its values. */
export function projectDefaultRefusalText(r: ProjectDefaultRefusal): { key: string; vars: Record<string, string> } {
  if (r.reason === 'unavailable') return unavailableText(r.unavailable);
  return { key: r.reason === 'grouped' ? 'kanbanPipelines.projectDefault.grouped' : 'kanbanPipelines.projectDefault.notFound', vars: {} };
}

/**
 * The card's list: the built-ins first (always, even when the daemon's list
 * could not be read), then the person's own pipelines by name.
 */
export function planPipelineOptions(listed: readonly KanbanPipelineView[], availability: PipelineAvailability = {}): PlanPipelineOption[] {
  const why = (p: Pick<KanbanPipelineView, 'id' | 'unavailable'>) => {
    const u = Object.prototype.hasOwnProperty.call(availability, p.id) ? availability[p.id] : p.unavailable;
    return u ? { unavailable: u } : {};
  };
  const builtin = BUILTIN_PLAN_PIPELINES.map((id) => {
    const found = listed.find((p) => p.id === id && p.builtin);
    return { id, name: found?.name ?? id, builtin: true, steps: found?.steps ?? [] };
  });
  const mine = listed
    .filter((p) => !p.builtin)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((p) => ({ id: p.id, name: p.name, builtin: false, steps: p.steps, ...(p.landing ? { landing: p.landing } : {}), ...why(p) }));
  return [...builtin, ...mine];
}

/** A step of the chain as the card draws it: its kind, and the bound of the
 *  loop back when its `fail` returns to an earlier step. */
export type PlanChainStep = { kind: PipelineStepKind; loopMax: number | null };

/** The chain of one part, then the steps run once per job. */
export function planChain(option: PlanPipelineOption): { part: PlanChainStep[]; job: PlanChainStep[] } {
  if (option.steps.length === 0) {
    const chain = isBuiltinPlanPipeline(option.id) ? BUILTIN_CHAINS[option.id] : { part: [], job: [] };
    return {
      part: chain.part.map((kind) => ({ kind, loopMax: kind === 'review' ? 3 : null })),
      job: chain.job.map((kind) => ({ kind, loopMax: null })),
    };
  }
  const index = new Map(option.steps.map((s, i) => [s.id, i]));
  const at = (step: PipelineStepView, i: number): PlanChainStep => {
    const back = step.on.fail !== undefined && (index.get(step.on.fail) ?? i) < i;
    return { kind: step.kind, loopMax: back ? step.maxIterations : null };
  };
  return {
    part: option.steps.flatMap((s, i) => (s.scope === 'part' ? [at(s, i)] : [])),
    job: option.steps.flatMap((s, i) => (s.scope === 'job' ? [at(s, i)] : [])),
  };
}

/** One step kind that runs on a role, and the step behind it (none when the
 *  daemon chains no step of that kind: its task reads no step models). */
export type PlanRoleStep = { kind: PipelineStepKind; step: PipelineStepView | null };

/** One project role a pipeline runs on, with the steps that run on it. */
export type PlanRoleBinding = { role: SeriesPlanGroupRole; steps: PlanRoleStep[] };

/**
 * The project roles a pipeline's steps run on, as the dispatcher resolves them
 * (`stepRoleOf`, `taskRoleOf`): the role a step the daemon chains declares
 * when it is a task type, else its kind. The daemon chains the first part
 * step of each kind; any other step (once per job, created by the pilot) runs
 * on the role of its kind. Mirrors `pipelineRoleBindings` in
 * `orchestrator/src/series-plan.ts`, in the card's order.
 */
export function planRoleBindings(option: PlanPipelineOption): PlanRoleBinding[] {
  const byRole = new Map<SeriesPlanGroupRole, PlanRoleStep[]>();
  const add = (role: SeriesPlanGroupRole, entry: PlanRoleStep) => {
    const list = byRole.get(role) ?? [];
    if (list.some((s) => s.kind === entry.kind)) return;
    list.push(entry);
    byRole.set(role, list);
  };
  if (option.steps.length === 0) {
    // A built-in the daemon's list did not give: its chain, each on its kind.
    const chain = planChain(option);
    for (const { kind } of [...chain.part, ...chain.job]) if (isTaskRole(kind)) add(kind, { kind, step: null });
  }
  for (const step of option.steps) {
    // A GitHub step has no task of a role: the pull request task runs on the
    // merge role as any last task, the wait steps on none.
    if (!isTaskRole(step.kind)) continue;
    const chained = option.steps.find((s) => s.kind === step.kind && s.scope === 'part' && s.createdBy === 'daemon') === step;
    add(chained && isTaskRole(step.role) ? step.role : step.kind, { kind: step.kind, step: chained ? step : null });
  }
  return GROUP_ROLES.flatMap((role) => {
    const steps = byRole.get(role);
    return steps ? [{ role, steps }] : [];
  });
}

/** Each fallback scope (a task kind) the plan writes for `roles`, and the role
 *  whose row writes it; the last one wins. Mirrors `scopeRoles` in
 *  `orchestrator/src/series-plan.ts`. */
function fallbackScopeRoles(option: PlanPipelineOption, roles: readonly SeriesPlanRole[]): Map<string, SeriesPlanRole> {
  const bindings = option.builtin ? null : planRoleBindings(option);
  const map = new Map<string, SeriesPlanRole>();
  for (const role of roles) {
    const binding = bindings?.find((b) => b.role === role);
    const scopes = binding ? binding.steps.map((s) => s.kind) : [role === 'mission' ? 'orchestrator' : role];
    for (const scope of scopes) map.set(scope, role);
  }
  return map;
}

/** A group role whose fallback cannot run as its card shows it. */
export type UnsureGroupFallback = { role: SeriesPlanRole; seriesRole: SeriesPlanRole };

/**
 * The rows of a group on its own pipeline whose fallback the plan cannot make
 * run as shown. A fallback rule is read by task kind; when the group runs a
 * kind on another role than the series, the plan gives the group the fallback
 * its card shows (`groupKindFallbacks` in `orchestrator/src/series-plan.ts`).
 * When the card shows none chosen (no pick for the role, no step fallback)
 * while the series sets one on that kind for another role, no rule can undo
 * it: that is said under the group. `has(role)`: a fallback is picked for the
 * role, in the series (only its visible roles) or in the group.
 */
export function unsureGroupFallbacks(
  series: PlanPipelineOption,
  seriesRoles: readonly SeriesPlanRole[],
  seriesHas: (role: SeriesPlanRole) => boolean,
  group: PlanPipelineOption,
  groupRoles: readonly SeriesPlanRole[],
  groupHas: (role: SeriesPlanRole) => boolean,
): UnsureGroupFallback[] {
  const seriesKinds = fallbackScopeRoles(series, seriesRoles);
  const stepFallback = new Set(group.builtin ? [] : planRoleBindings(group)
    .flatMap((b) => b.steps.filter((s) => s.step?.fallbackBackend).map((s) => s.kind as string)));
  const out: UnsureGroupFallback[] = [];
  for (const [kind, role] of fallbackScopeRoles(group, groupRoles)) {
    const seriesRole = seriesKinds.get(kind);
    if (!seriesRole || seriesRole === role || groupHas(role)) continue;
    if (seriesRoles.includes(role) && seriesHas(role)) continue;
    if (stepFallback.has(kind) || !seriesHas(seriesRole)) continue;
    if (!out.some((u) => u.role === role && u.seriesRole === seriesRole)) out.push({ role, seriesRole });
  }
  return out;
}

/** The group roles a pipeline's steps run on, in the card's order. */
function stepRoles(option: PlanPipelineOption): SeriesPlanGroupRole[] {
  return planRoleBindings(option).map((binding) => binding.role);
}

/**
 * The roles of the general rows: the mode's table for a sequential job or a
 * built-in (the rows it always had), the pilot then the agent steps for a
 * pipeline of the person's own.
 */
export function planRoles(where: PlanWhere, pipeline: PlanPipelineOption): readonly SeriesPlanRole[] {
  const mode = planMode(where, pipeline.id);
  if (where !== 'kanban' || pipeline.builtin) return ROLES_BY_MODE[mode];
  return ['orchestrator', ...stepRoles(pipeline)];
}

/** The roles a group sets: those of its own pipeline, else the series ones. */
export function planGroupRoles(
  where: PlanWhere, series: PlanPipelineOption, group: PlanPipelineOption | null,
): SeriesPlanGroupRole[] {
  if (where !== 'kanban') return [];
  if (!group) return planRoles(where, series).filter(isGroupRole);
  if (group.builtin) return ROLES_BY_MODE[planMode('kanban', group.id)].filter(isGroupRole);
  return stepRoles(group);
}

/** May a group follow another pipeline than the series one? Only where each
 *  part is a chain of its own: never under `code-group`, whose grouped merge
 *  gathers the whole job, nor outside the Kanban. */
export function groupPipelinesAllowed(where: PlanWhere, series: PlanPipelineOption): boolean {
  return where === 'kanban' && series.id !== 'code-group';
}

/** The pipelines a group may pick: every one but `code-group`. */
export function groupPipelineChoices(options: readonly PlanPipelineOption[]): PlanPipelineOption[] {
  return options.filter((o) => o.id !== 'code-group');
}

/**
 * What the pipeline already sets for a cell of a role, as the card draws it:
 * a pair; a backend alone (its default model); a model alone (the backend that
 * runs the step); `none`, a fallback the pipeline turns off; or `mixed`, when
 * the steps sharing the role set different things, each said. Absent: the
 * pipeline sets nothing there, and the role's own setting applies.
 */
export type StepDefault =
  | { type: 'pair'; pair: ModelPick }
  | { type: 'backend'; backend: string }
  | { type: 'model'; model: string }
  | { type: 'none' }
  | { type: 'mixed'; steps: Array<{ kind: PipelineStepKind; value: StepDefault | null }> };

type PlainStepDefault = Exclude<StepDefault, { type: 'mixed' }>;

function cellOf(step: PipelineStepView | null, column: 'main' | 'fallback', roleBackend: string | undefined): PlainStepDefault | null {
  if (!step) return null;
  if (column === 'main') {
    const backend = step.backend ?? roleBackend;
    if (step.model && backend) return { type: 'pair', pair: { backend, model: step.model } };
    if (step.model) return { type: 'model', model: step.model };
    return step.backend ? { type: 'backend', backend: step.backend } : null;
  }
  if (step.fallbackBackend === 'none') return { type: 'none' };
  if (step.fallbackBackend && step.fallbackModel) return { type: 'pair', pair: { backend: step.fallbackBackend, model: step.fallbackModel } };
  return step.fallbackBackend ? { type: 'backend', backend: step.fallbackBackend } : null;
}

/**
 * The pipeline's setting for one cell of `role`: the steps that run on the
 * role, read as the dispatcher reads them (a step's models sit below the
 * series setting, a step's `none` turns its fallback off). `roleBackend`: the
 * backend a model without one rides on, the role's own today.
 */
export function stepDefault(
  option: PlanPipelineOption | null,
  role: SeriesPlanRole,
  column: 'main' | 'fallback',
  roleBackend?: string,
): StepDefault | undefined {
  if (!option) return undefined;
  const binding = planRoleBindings(option).find((b) => b.role === role);
  if (!binding) return undefined;
  const cells = binding.steps.map((s) => ({ kind: s.kind, value: cellOf(s.step, column, roleBackend) }));
  if (cells.every((c) => c.value === null)) return undefined;
  const first = JSON.stringify(cells[0]!.value);
  if (cells.every((c) => JSON.stringify(c.value) === first)) return cells[0]!.value!;
  return { type: 'mixed', steps: cells };
}

/** Where the card stands with the daemon's list of pipelines. */
export type PlanPipelineListState = 'loading' | 'loaded' | 'failed';

/** Every role a step may run on, for a pipeline whose steps are not known yet. */
export const PLAN_GROUP_ROLES: readonly SeriesPlanGroupRole[] = GROUP_ROLES;

/**
 * A pipeline named by a draft, a plan or a preset. One the list read no
 * longer has is `missing`: the series and a group alike fall back to `full`,
 * and the card says so. Nothing is judged before the list is read, nor when
 * it could not be read: the id stays selected, `unresolved`, with no steps
 * known, and the card holds the launch until it is.
 */
export function resolvePlanPipeline(
  id: string | undefined, options: readonly PlanPipelineOption[], list: PlanPipelineListState,
): { option: PlanPipelineOption | null; missing: string | null; unresolved: boolean; unavailable?: PipelineUnavailable } {
  if (id === undefined) return { option: null, missing: null, unresolved: false };
  const found = options.find((o) => o.id === id);
  // One that cannot run in the job's project falls back like a deleted one,
  // with why: a plan, a draft or a preset may still name it.
  if (found?.unavailable) return { option: null, missing: id, unresolved: false, unavailable: found.unavailable };
  if (found) return { option: found, missing: null, unresolved: false };
  if (list !== 'loaded') return { option: { id, name: id, builtin: false, steps: [] }, missing: null, unresolved: true };
  return { option: null, missing: id, unresolved: false };
}

/** The pipeline fields of the answer: none for a built-in series pipeline (its
 *  mode says it, and the answer stays the one it always was), and a group's
 *  only when it differs from the series one and the mode allows it. */
export function answerPipelines(
  where: PlanWhere,
  series: PlanPipelineOption,
  groups: Readonly<Record<string, PlanPipelineOption | null>>,
): { pipeline?: string; groups: Record<string, string> } {
  if (where !== 'kanban') return { groups: {} };
  const out: { pipeline?: string; groups: Record<string, string> } = { groups: {} };
  if (!series.builtin) out.pipeline = series.id;
  if (!groupPipelinesAllowed(where, series)) return out;
  for (const [name, group] of Object.entries(groups)) {
    if (group && group.id !== series.id && group.id !== 'code-group') out.groups[name] = group.id;
  }
  return out;
}
