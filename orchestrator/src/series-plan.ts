/**
 * Series plan: the TYPED form that replaces the never-ending list of multiple-choice questions.
 * The agent opens it with the MCP tool `kanban_plan` (formerly `ask_series_plan`); the
 * form keeps its `kind: 'series_plan'`, persisted in the events.
 *
 * WHY A TYPED FORM. The "parallel split" (how to run a big
 * job: sequential or Kanban, with which models and which fallbacks) went
 * through four generic questions (`ask_user` at the time) that the agent wrote itself.
 * Two structural defects:
 *   1. the agent LISTED the fallback models from memory — so it offered
 *      non-existent or stale backend/model pairs, which nothing validated;
 *   2. the UI could render nothing better than a pile of radio buttons, because
 *      it only saw free text. Recognising it from the text would have been
 *      worse: the slightest rewording of the preamble would have broken the rendering
 *      silently.
 *
 * Here the agent sends ONLY the job's context (`SeriesPlanForm`). The UI
 * builds the menus from `GET /api/backends/catalog` — a single source, so
 * a model added to a profile appears without a rebuild — and returns a structured
 * `SeriesPlanAnswer`. This module is the shared contract: validation on the
 * way out, validation on the way back, and translation of the plan into CLI commands.
 *
 * The agent APPLIES the plan itself (deliberate choice: the UI collects, it
 * does not run). `seriesPlanCommands()` gives it the exact commands so
 * that this application does not rely on its memory of the flags.
 */

import { isTaskType, type FallbackScope, type TaskType } from './db.js';
import { isBuiltinPipelineId, PIPELINES } from './pipeline-modes.js';
import { rootTaskTypeOf } from './pipeline-definition.js';
import type {
  SeriesPlanAnswer, SeriesPlanBlocDestination, SeriesPlanBlocProposal, SeriesPlanBranch, SeriesPlanFinish,
  SeriesPlanGroupConfig, SeriesPlanGroupRole as ContractGroupRole,
  SeriesPlanMode as ContractMode, SeriesPlanRole as ContractRole, SeriesPlanRoleConfig,
} from './plugins/sdk-contract/questions.js';
import type { TaskType as ContractTaskType } from './plugins/sdk-contract/tasks.js';
import type { Assert, Equals } from './type-equality.js';
export type {
  SeriesPlanAnswer, SeriesPlanBlocDestination, SeriesPlanBlocProposal, SeriesPlanBranch, SeriesPlanFinish,
  SeriesPlanGroupConfig, SeriesPlanRoleConfig,
} from './plugins/sdk-contract/questions.js';

/** An execution mode = a tile of the grid, on the UI side. */
export const SERIES_PLAN_MODES = [
  /** Everything in the current mission. No task, no spawn. */
  'sequential-here',
  /** 1→1 handoff to a new mission (blank context), the current one
   *  staying on standby for the final synthesis. */
  'sequential-new-mission',
  /** N tasks code en worktrees → review → merge. */
  'kanban-full',
  /** N code tasks, each merging its own branch. */
  'kanban-code-self',
  /** N code tasks + a final merge task that consolidates the group. */
  'kanban-code-group',
] as const;
export type SeriesPlanMode = (typeof SERIES_PLAN_MODES)[number];
/** The public contract spells the modes out; compilation fails if they part. */
type _SeriesPlanModesMatchContract = Assert<Equals<SeriesPlanMode, ContractMode>>;

/**
 * Role configurable in the form.
 *
 * `mission` is not a `TaskType`: it is the new mission of the
 * `sequential-new-mission` mode. Its fallback is nevertheless set on the
 * `orchestrator` scope — it drives its own job. The main model of the
 * roles that ARE task types is set for the series (`timon series role
 * set`), never in `roles.json`.
 *
 * `research` and `chore` are never a row of a built-in: they only show when a
 * step of a pipeline of the person's own runs on that project role.
 */
export const SERIES_PLAN_ROLES = ['orchestrator', 'mission', 'code', 'review', 'merge', 'doc', 'research', 'chore'] as const;
export type SeriesPlanRole = (typeof SERIES_PLAN_ROLES)[number];
type _SeriesPlanRolesMatchContract = Assert<Equals<SeriesPlanRole, ContractRole>>;

/** "role: model ▾ | fallback ▾" lines to display, per mode. The UI derives its
 *  rendering from it; the validator uses it to refuse an off-topic role (a
 *  reviewer configured on a pipeline without review = a dead setting). */
export const ROLES_BY_MODE: Readonly<Record<SeriesPlanMode, readonly SeriesPlanRole[]>> = Object.freeze({
  'sequential-here': ['orchestrator'],
  'sequential-new-mission': ['orchestrator', 'mission'],
  'kanban-full': ['orchestrator', 'code', 'review', 'merge', 'doc'],
  'kanban-code-self': ['orchestrator', 'code', 'doc'],
  // The grouped merge keeps a final `merge` task: the line must stay.
  'kanban-code-group': ['orchestrator', 'code', 'merge', 'doc'],
});

/** Matching `tasks.pipeline` value, or `null` for the sequential modes
 *  (no task created). */
export const PIPELINE_BY_MODE: Readonly<Record<SeriesPlanMode, string | null>> = Object.freeze({
  'sequential-here': null,
  'sequential-new-mission': null,
  'kanban-full': 'full',
  'kanban-code-self': 'code-self',
  'kanban-code-group': 'code-group',
});

/** Roles a GROUP of slices can set: those that are task types, the project
 *  roles a step may run on (`stepRoleOf`). `orchestrator` and `mission` drive
 *  the whole series — a model per group makes no sense for them, they stay
 *  global. */
export const SERIES_PLAN_GROUP_ROLES = ['code', 'review', 'merge', 'doc', 'research', 'chore'] as const;
export type SeriesPlanGroupRole = (typeof SERIES_PLAN_GROUP_ROLES)[number];
type _SeriesPlanGroupRolesMatchContract = Assert<Equals<SeriesPlanGroupRole, ContractGroupRole>>;
/** Every task type is a group role: the dispatcher reads a series choice by
 *  the role a task runs on, so a role the plan could not set would be a step
 *  whose model the person cannot choose. Stated against the contract's
 *  `TaskType`, which `db.ts` already pins to its own. */
type _GroupRolesAreTaskTypes = Assert<Equals<SeriesPlanGroupRole, ContractTaskType>>;

/** What the plan needs of a pipeline's steps (`pipeline-definition.ts`): its
 *  kind, the project role it declares, whether the daemon chains it, and the
 *  models it sets. `scope` and `createdBy` take the schema's defaults when
 *  absent. */
export type PlanPipelineStep = {
  kind: string;
  role?: string;
  /** The agent the step names (`pipeline-step-runner.ts`): a code step's goes
   *  on the plan's code tasks. */
  agent?: string;
  scope?: string;
  createdBy?: string;
  backend?: string;
  model?: string;
  fallbackBackend?: string;
  fallbackModel?: string;
};

/** The steps of a pipeline the asking account sees, or null when it sees none
 *  by that id. The planner passes one that reads the database; without it, a
 *  pipeline of a person's own is taken to run the whole `full` chain, as
 *  before the roles followed its steps. */
export type PlanPipelineLookup = (id: string) => { steps: readonly PlanPipelineStep[] } | null;

/** The models one step sets, as the planner hands them back. */
export type PlanStepModels = Pick<PlanPipelineStep, 'backend' | 'model' | 'fallbackBackend' | 'fallbackModel'>;

/** One step kind that runs on a role, with the models its step sets. */
export type PlanPipelineRoleStep = { kind: SeriesPlanGroupRole } & PlanStepModels;

/** One project role a pipeline runs on, and the steps (by kind) that run on
 *  it: several steps may share a role, each with its own models. */
export type PlanPipelineRole = { role: SeriesPlanGroupRole; steps: PlanPipelineRoleStep[] };

/**
 * The project roles a pipeline's steps run on, as the dispatcher resolves them
 * (`stepRoleOf`, `taskRoleOf`): the role a step the daemon chains declares
 * when it is a task type, else its kind. The daemon chains every part step;
 * a task of any other step (once per job, or created by the pilot) runs on
 * the role of its kind and reads no step models. In the form's order, each
 * role with the kinds that run on it (the first step of a kind on a role
 * stands for the others).
 */
export function pipelineRoleBindings(steps: readonly PlanPipelineStep[]): PlanPipelineRole[] {
  const byRole = new Map<SeriesPlanGroupRole, PlanPipelineRoleStep[]>();
  for (const step of steps) {
    const kind = step.kind;
    if (!isTaskType(kind)) continue;
    const chained = (step.scope ?? 'part') === 'part' && (step.createdBy ?? 'daemon') === 'daemon';
    const role: SeriesPlanGroupRole = chained && isTaskType(step.role) ? step.role : kind;
    const list = byRole.get(role) ?? [];
    if (list.some((s) => s.kind === kind)) continue;
    const entry: PlanPipelineRoleStep = { kind };
    if (chained) {
      for (const key of ['backend', 'model', 'fallbackBackend', 'fallbackModel'] as const) {
        if (step[key] !== undefined) entry[key] = step[key];
      }
    }
    list.push(entry);
    byRole.set(role, list);
  }
  return SERIES_PLAN_GROUP_ROLES.flatMap((role) => {
    const list = byRole.get(role);
    return list ? [{ role, steps: list }] : [];
  });
}

/** The group roles a pipeline's steps run on, in the form's order. */
export function pipelineGroupRoles(steps: readonly PlanPipelineStep[]): SeriesPlanGroupRole[] {
  return pipelineRoleBindings(steps).map((binding) => binding.role);
}

/** The steps of a pipeline of the person's own, or null for a built-in, an
 *  absent id, or one the lookup does not know: those keep the mode's table. */
function userPipelineSteps(pipeline: string | undefined, lookup?: PlanPipelineLookup): readonly PlanPipelineStep[] | null {
  if (pipeline === undefined || isBuiltinPipelineId(pipeline)) return null;
  return lookup?.(pipeline)?.steps ?? null;
}

/**
 * The roles a plan shows and sets for its general settings: the mode's table
 * for a built-in (to the byte: the built-ins' commands never move), the
 * pilot then the roles its steps run on for a pipeline of a person's own.
 */
export function planRoles(mode: SeriesPlanMode, pipeline: string | undefined, lookup?: PlanPipelineLookup): readonly SeriesPlanRole[] {
  if (!PIPELINE_BY_MODE[mode]) return ROLES_BY_MODE[mode];
  const steps = userPipelineSteps(pipeline, lookup);
  return steps ? ['orchestrator', ...pipelineGroupRoles(steps)] : ROLES_BY_MODE[mode];
}

/** The roles a group sets: those of its own pipeline, else the series ones. */
export function planGroupRoles(
  mode: SeriesPlanMode,
  seriesPipeline: string | undefined,
  groupPipeline: string | undefined,
  lookup?: PlanPipelineLookup,
): SeriesPlanGroupRole[] {
  if (groupPipeline === undefined) return planRoles(mode, seriesPipeline, lookup).filter(isGroupRole);
  if (groupPipeline === 'code-self') return ROLES_BY_MODE['kanban-code-self'].filter(isGroupRole);
  return planRoles('kanban-full', isBuiltinPipelineId(groupPipeline) ? undefined : groupPipeline, lookup).filter(isGroupRole);
}

/**
 * The `series_fallbacks` scopes a role's fallback is set on. A fallback rule
 * is read by task type (`dispatcher.ts`), a model choice by role: for a
 * pipeline of the person's own, a role's fallback goes on the kinds of the
 * steps that run on it (a review step on the `merge` role takes it from scope
 * `review`). A built-in keeps one scope per role, to the byte.
 */
function roleFallbackScopes(role: SeriesPlanRole, steps: readonly PlanPipelineStep[] | null): FallbackScope[] {
  const binding = steps ? pipelineRoleBindings(steps).find((b) => b.role === role) : undefined;
  return binding ? binding.steps.map((s) => s.kind) : [fallbackScopeForRole(role)];
}

/** Each fallback scope a plan writes, and the role whose row writes it: the
 *  last one wins, as the rule written last does. */
function scopeRoles(roles: readonly SeriesPlanRole[], steps: readonly PlanPipelineStep[] | null): Map<FallbackScope, SeriesPlanRole> {
  const map = new Map<FallbackScope, SeriesPlanRole>();
  for (const role of roles) for (const scope of roleFallbackScopes(role, steps)) map.set(scope, role);
  return map;
}

type PlanFallback = Pick<SeriesPlanRoleConfig, 'fallbackBackend' | 'fallbackModel'>;

function fallbackOf(cfg: PlanFallback | undefined): PlanFallback | undefined {
  return cfg?.fallbackBackend ? { fallbackBackend: cfg.fallbackBackend, fallbackModel: cfg.fallbackModel } : undefined;
}

function sameFallback(a: PlanFallback | undefined, b: PlanFallback | undefined): boolean {
  return a?.fallbackBackend === b?.fallbackBackend && (a?.fallbackModel ?? '') === (b?.fallbackModel ?? '');
}

/**
 * The fallbacks a group must set for itself so that what runs is what its
 * card shows. A fallback rule is read by task kind, the card shows a group's
 * rows by role: when the group's pipeline runs a kind on another role than
 * the series pipeline does, the series rule of that kind was written for the
 * wrong role. For each such kind with no fallback of the group's own, the
 * group gets the one its card shows (the series pick of its role, else its
 * step's fallback) as a rule of its own. `unsure`: kinds where the card shows
 * nothing chosen but a series rule of another role would apply, which no rule
 * can undo. A group whose kinds map as the series' gets nothing: it inherits
 * as before, and a built-in plan's commands do not move.
 */
export function groupKindFallbacks(
  seriesRoles: readonly SeriesPlanRole[],
  seriesSteps: readonly PlanPipelineStep[] | null,
  seriesPicks: Partial<Record<SeriesPlanRole, PlanFallback>>,
  groupRoles: readonly SeriesPlanRole[],
  groupSteps: readonly PlanPipelineStep[] | null,
  groupPicks: Partial<Record<SeriesPlanRole, PlanFallback>>,
): { set: { scope: FallbackScope; cfg: PlanFallback }[]; unsure: FallbackScope[] } {
  const seriesKinds = scopeRoles(seriesRoles, seriesSteps);
  const stepFallbacks = new Map<FallbackScope, PlanFallback>();
  for (const binding of groupSteps ? pipelineRoleBindings(groupSteps) : []) {
    for (const step of binding.steps) {
      const fb = fallbackOf(step);
      if (fb) stepFallbacks.set(step.kind, fb);
    }
  }
  const set: { scope: FallbackScope; cfg: PlanFallback }[] = [];
  const unsure: FallbackScope[] = [];
  for (const [scope, role] of scopeRoles(groupRoles, groupSteps)) {
    const seriesRole = seriesKinds.get(scope);
    if (seriesRole === role || fallbackOf(groupPicks[role])) continue;
    const applied = seriesRole ? fallbackOf(seriesPicks[seriesRole]) : undefined;
    const shown = (seriesRoles.includes(role) ? fallbackOf(seriesPicks[role]) : undefined) ?? stepFallbacks.get(scope);
    if (sameFallback(shown, applied)) continue;
    if (shown) set.push({ scope, cfg: shown });
    else unsure.push(scope);
  }
  return { set, unsure };
}

/** Series modes whose parts may follow another pipeline per group: each part
 *  is a chain of its own there. The grouped merge of `code-group` gathers
 *  every part of the job, so its groups keep the series pipeline. */
const GROUP_PIPELINE_MODES: readonly SeriesPlanMode[] = ['kanban-full', 'kanban-code-self'];

/** What the agent sends: the job's context, nothing more. */
export type SeriesPlanVolet = {
  title: string;
  description?: string;
  /** Short name of the group of slices ("simple", "complexe"…), proposed by
   *  the agent when the slices differ in difficulty: the form then offers
   *  model settings PER GROUP, the general settings per role
   *  staying the default. Without a group, nothing changes. */
  group?: string;
};
export type SeriesPlanForm = {
  kind: 'series_plan';
  /** Title of the job, shown at the head of the form. */
  chantier: string;
  /** Proposed split. One Kanban task per slice in the Kanban modes. */
  volets: SeriesPlanVolet[];
  /** The job's integration branch the agent proposes (`feat/topic` or
   *  `topic`), for a project that lands through pull requests. Ignored by any
   *  other project; the person answering may change it. */
  branch?: string;
  /** The Kanban pipeline the agent proposes for the parts (a built-in or the
   *  id of one the person wrote): the card opens on it. The daemon keeps it
   *  only when the account sees it and may use it; the person may pick
   *  another. Absent: the card opens on `full`, as before the field. */
  pipeline?: string;
  /** The pipeline proposed per group, under the same rule; never
   *  `code-group`, whose grouped merge gathers the whole job. */
  group_pipelines?: Record<string, string>;
  /** What the agent proposes per bloc (a part's `group`, else its title):
   *  why, where it goes, whether it is ready, what is missing. Absent: every
   *  bloc is ready, with no proposal. */
  blocs?: Record<string, SeriesPlanBlocProposal>;
  /** Open the dialog even when the account's default plan would be applied
   *  without asking (one launch). */
  ask?: boolean;
};

/** A proposed branch name is a ref, not a paragraph (`plan-landing.ts`). */
export const MAX_PLAN_BRANCH_FIELD_CHARS = 200;

/** Defect of a branch field (form or answer), or null. Whether the name is a
 *  usable branch depends on the project, so it is checked where it is read. */
function branchFieldDefect(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string') return 'field `branch` is not a string';
  if (value.length > MAX_PLAN_BRANCH_FIELD_CHARS) {
    return `field \`branch\` of ${value.length} characters (maximum ${MAX_PLAN_BRANCH_FIELD_CHARS})`;
  }
  if (GROUP_NAME_CONTROL_CHARS.test(value)) return 'field `branch` holds a control character';
  return null;
}

export const SERIES_PLAN_BRANCH_KINDS = ['new', 'existing'] as const;
export const SERIES_PLAN_FINISHES = ['merge', 'keep'] as const;
type _SeriesPlanBranchKindsMatchContract = Assert<Equals<(typeof SERIES_PLAN_BRANCH_KINDS)[number], SeriesPlanBranch['kind']>>;
type _SeriesPlanFinishesMatchContract = Assert<Equals<(typeof SERIES_PLAN_FINISHES)[number], SeriesPlanFinish>>;

/** Defect of the answer's `branch`: the earlier string, or `{ kind, name }`. */
function answerBranchDefect(value: unknown): string | null {
  if (value === undefined || typeof value === 'string') return branchFieldDefect(value);
  if (!isRecord(value)) return 'field `branch` is neither a string nor an object';
  if (!(SERIES_PLAN_BRANCH_KINDS as readonly unknown[]).includes(value.kind)) {
    return `field \`branch.kind\` must be one of ${SERIES_PLAN_BRANCH_KINDS.join(', ')}`;
  }
  for (const key of Object.keys(value)) {
    if (key !== 'kind' && key !== 'name') return `field \`branch.${key}\` is unknown`;
  }
  if (typeof value.name !== 'string' || value.name.trim() === '') return 'field `branch.name` missing or empty';
  return branchFieldDefect(value.name)?.replace('`branch`', '`branch.name`') ?? null;
}

/**
 * The branch the answer chose, in one shape. The earlier bare string is a new
 * branch; `legacy` says so, since that form only ever applied to a project
 * that lands through pull requests.
 */
export function planBranchChoice(
  branch: SeriesPlanAnswer['branch'],
): (SeriesPlanBranch & { legacy: boolean }) | null {
  if (branch === undefined) return null;
  if (typeof branch === 'string') return branch.trim() ? { kind: 'new', name: branch, legacy: true } : null;
  return { kind: branch.kind, name: branch.name, legacy: false };
}

const MAX_VOLETS = 12;
/** A group name is a tab label and a command flag: short. */
export const MAX_GROUP_NAME_CHARS = 60;
/** A group is a bloc of the planner (slice 12): a plan of twelve single-part
 *  blocs is a plan, so the cap is the parts' own. */
export const MAX_GROUPS = MAX_VOLETS;
/** A group name ends up between single quotes in a shell command
 *  (`seriesPlanCommands`): `shellQuote` neutralises the single quote, not a
 *  line break nor a NUL. No control character, anywhere. */
export const GROUP_NAME_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function isSeriesPlanMode(v: unknown): v is SeriesPlanMode {
  return typeof v === 'string' && (SERIES_PLAN_MODES as readonly string[]).includes(v);
}

/**
 * Validates the form SENT BY THE AGENT. Same contract as
 * `validateAskUserPayload`: `null` if renderable, otherwise the named defect, meant
 * to be read again by the faulty agent.
 */
export function validateSeriesPlanForm(form: unknown): string | null {
  if (!isRecord(form)) return 'the form is not an object';
  if (form.kind !== 'series_plan') return 'field `kind` missing or other than `series_plan`';
  if (typeof form.chantier !== 'string' || form.chantier.trim() === '') {
    return 'field `chantier` missing or empty';
  }
  const { volets } = form;
  if (!Array.isArray(volets)) return 'field `volets` missing or not an array';
  if (volets.length === 0) return 'array `volets` is empty — describe at least one part';
  if (volets.length > MAX_VOLETS) return `${volets.length} parts (maximum ${MAX_VOLETS})`;
  for (let i = 0; i < volets.length; i++) {
    const v = volets[i];
    if (!isRecord(v)) return `part ${i + 1}: not an object`;
    if (typeof v.title !== 'string' || v.title.trim() === '') {
      return `part ${i + 1}: field \`title\` missing or empty`;
    }
    if (v.description !== undefined && typeof v.description !== 'string') {
      return `part ${i + 1}: field \`description\` is not a string`;
    }
    if (v.group !== undefined) {
      if (typeof v.group !== 'string' || v.group.trim() === '') {
        return `part ${i + 1}: field \`group\` is empty or not a string`;
      }
      if (v.group.length > MAX_GROUP_NAME_CHARS) {
        return `part ${i + 1}: group name of ${v.group.length} characters (maximum ${MAX_GROUP_NAME_CHARS})`;
      }
      if (GROUP_NAME_CONTROL_CHARS.test(v.group)) {
        return `part ${i + 1}: group name with a control character (line break, tab, NUL…)`;
      }
    }
  }
  const groups = planGroupNames(volets as SeriesPlanVolet[]);
  if (groups.length > MAX_GROUPS) return `${groups.length} part groups (maximum ${MAX_GROUPS})`;
  if (form.ask !== undefined && typeof form.ask !== 'boolean') return 'field `ask` is not a boolean';
  return branchFieldDefect(form.branch)
    ?? formPipelineDefect(form.pipeline, form.group_pipelines, groups)
    ?? formBlocsDefect(form.blocs, planBlocNames(volets as SeriesPlanVolet[]));
}

/**
 * The shape of the pipelines a form proposes: ids, and groups the form has.
 * Whether the account may use them is judged when the card opens
 * (`permissions.ts`), where one it may not is dropped without a word: the
 * card must not say which pipelines exist. The value is never repeated.
 */
function formPipelineDefect(pipeline: unknown, groupPipelines: unknown, groups: readonly string[]): string | null {
  if (pipeline !== undefined && (typeof pipeline !== 'string' || !PIPELINE_ID.test(pipeline))) {
    return 'field `pipeline` is not a pipeline id';
  }
  if (groupPipelines === undefined) return null;
  if (!isRecord(groupPipelines)) return 'field `group_pipelines` is not an object';
  for (const [group, id] of Object.entries(groupPipelines)) {
    if (!groups.includes(group)) return `field \`group_pipelines\` names a group no part has`;
    if (typeof id !== 'string' || !PIPELINE_ID.test(id)) return `field \`group_pipelines\`, group \`${group}\`: not a pipeline id`;
    if (id === 'code-group') return `field \`group_pipelines\`, group \`${group}\`: a group cannot follow \`code-group\``;
  }
  return null;
}

/**
 * The pipelines a form proposes that the card may open on: the series one
 * when `usable` says so, and each group's when it is usable and the series
 * one lets its parts follow another (not `code-group`). What is dropped is
 * dropped silently, as an unknown id would be.
 */
export function usableFormPipelines(
  form: Pick<SeriesPlanForm, 'pipeline' | 'group_pipelines'>,
  usable: (id: string) => boolean,
): Pick<SeriesPlanForm, 'pipeline' | 'group_pipelines'> {
  const out: Pick<SeriesPlanForm, 'pipeline' | 'group_pipelines'> = {};
  if (form.pipeline !== undefined && usable(form.pipeline)) out.pipeline = form.pipeline;
  if (out.pipeline === 'code-group' || !form.group_pipelines) return out;
  const groups = Object.fromEntries(Object.entries(form.group_pipelines)
    .filter(([, id]) => id !== 'code-group' && id !== (out.pipeline ?? 'full') && usable(id)));
  if (Object.keys(groups).length > 0) out.group_pipelines = groups;
  return out;
}

/** Distinct group names, in the order of first appearance of the slices.
 *  A slice without a group (or whose `group` is not a string) does not count. */
export function planGroupNames(volets: ReadonlyArray<{ group?: string | null }>): string[] {
  const names: string[] = [];
  for (const v of volets) {
    if (typeof v.group === 'string' && v.group.trim() !== '' && !names.includes(v.group)) names.push(v.group);
  }
  return names;
}

/* ────────────────────────────────────────────────────────────────────────────
   Blocs (slice 12). A bloc is a set of parts that leave together: one
   destination, one set of models. It is the plan group widened rather than a
   parallel notion: a part's `group` names its bloc, a part without one is a
   bloc of its own named by its title. A Kanban bloc becomes a group with its
   own pipeline (`blocPlanView`), so the commands, the pipeline checks and the
   landing are the ones a grouped plan already gets.
   ──────────────────────────────────────────────────────────────────────────── */

/** A bloc's reason or what it is missing: one line of the card. */
export const MAX_BLOC_LINE_CHARS = 300;
/** The person's answer to a held bloc, relayed to the pilot. */
export const MAX_BLOC_NOTE_CHARS = 2000;
/** What a bloc destination says in a form: a pipeline id, or one of these. */
export const BLOC_SEQUENTIAL_DESTINATIONS = ['here', 'new-mission'] as const;
export const BLOC_DESTINATION_KINDS = ['pipeline', 'here', 'new-mission', 'wait'] as const;
type _BlocKindsMatchContract = Assert<Equals<(typeof BLOC_DESTINATION_KINDS)[number], SeriesPlanBlocDestination['kind']>>;

/** The bloc a part belongs to: its group, else its title. */
export function blocOf(volet: { title: string; group?: string | null }): string {
  return typeof volet.group === 'string' && volet.group.trim() !== '' ? volet.group : volet.title;
}

/** Distinct bloc names, in the order of first appearance of the parts. */
export function planBlocNames(volets: ReadonlyArray<{ title: string; group?: string | null }>): string[] {
  const names: string[] = [];
  for (const v of volets) {
    const name = blocOf(v);
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

function blocLineDefect(label: string, value: unknown, max: number): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string') return `${label} is not a string`;
  if (value.length > max) return `${label} of ${value.length} characters (maximum ${max})`;
  if (GROUP_NAME_CONTROL_CHARS.test(value)) return `${label} holds a control character`;
  return null;
}

/** Defect of a destination a form proposes: `here`, `new-mission` or a
 *  pipeline id, never `code-group`. The value is never repeated. */
function blocProposalDestinationDefect(label: string, value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string') return `${label} is not a string`;
  if ((BLOC_SEQUENTIAL_DESTINATIONS as readonly string[]).includes(value)) return null;
  if (!PIPELINE_ID.test(value)) return `${label} is neither \`here\`, \`new-mission\` nor a pipeline id`;
  return value === 'code-group' ? `${label}: a bloc cannot follow \`code-group\`, whose grouped merge gathers the whole job` : null;
}

/** Defect of the form's `blocs`: bloc names the parts have, known fields. */
function formBlocsDefect(blocs: unknown, names: readonly string[]): string | null {
  if (blocs === undefined) return null;
  if (!isRecord(blocs)) return 'field `blocs` is not an object';
  for (const [name, proposal] of Object.entries(blocs)) {
    if (!names.includes(name)) return 'field `blocs` names a bloc no part has (a bloc is a part\'s `group`, else its title)';
    const label = `bloc \`${name}\``;
    if (!isRecord(proposal)) return `${label}: not an object`;
    for (const key of Object.keys(proposal)) {
      if (!['reason', 'destination', 'ready', 'missing'].includes(key)) return `${label}: field \`${key}\` is unknown`;
    }
    if (proposal.ready !== undefined && typeof proposal.ready !== 'boolean') return `${label}: field \`ready\` is not a boolean`;
    const defect = blocLineDefect(`${label}: field \`reason\``, proposal.reason, MAX_BLOC_LINE_CHARS)
      ?? blocLineDefect(`${label}: field \`missing\``, proposal.missing, MAX_BLOC_LINE_CHARS)
      ?? blocProposalDestinationDefect(`${label}: field \`destination\``, proposal.destination);
    if (defect) return defect;
  }
  return null;
}

/** What the card shows of one bloc: the proposal, its destination filled.
 *  `not_found`: the pipeline the pilot proposed for it, which this account
 *  does not have; `destination` is then what the bloc falls back to. */
export type ResolvedBlocProposal = {
  destination: string; ready: boolean; reason?: string; missing?: string; not_found?: string;
  /** Its destination is the project's default pipeline: nobody named one for it. */
  project_default?: true;
};

/**
 * The destination of a bloc the pilot proposed none for: the account's saved
 * default plan (its mode, whose pipeline is the mode's built-in), else `full`.
 * The grouped merge of `code-group` gathers the whole job, which a bloc cannot
 * ask for (TODO #24): its default bloc follows `full`.
 */
export function defaultBlocDestination(mode: SeriesPlanMode | null | undefined): string {
  if (mode === 'sequential-here') return 'here';
  if (mode === 'sequential-new-mission') return 'new-mission';
  if (mode === 'kanban-code-self') return 'code-self';
  return 'full';
}

/**
 * Every bloc of a form, in the parts' order, as the card opens it. A bloc's
 * destination is the one its proposal names, else its group's pipeline
 * (`group_pipelines`), else the form's pipeline, else `fallback`: the first of
 * these the account has (`usable`, for a pipeline id). A pipeline the bloc's
 * own proposal names that the account does not have is kept as `not_found`,
 * for the card to say which one it fell back from: the id is the pilot's own
 * word, and "not found" reads the same for a pipeline that does not exist and
 * for another account's. A form without `blocs` reads as one where every bloc
 * is ready with no proposal. `fromProject`: `fallback` is the project's
 * default pipeline, and a bloc that falls to it says so (`project_default`).
 * Applying it again to its own output changes nothing.
 */
export function resolveFormBlocs(
  form: Pick<SeriesPlanForm, 'volets' | 'blocs' | 'pipeline' | 'group_pipelines'>,
  fallback: string,
  usable: (id: string) => boolean = () => true,
  fromProject = false,
): Record<string, ResolvedBlocProposal> {
  const valid = (dest: string | undefined): dest is string => dest !== undefined && blocProposalDestinationDefect('', dest) === null;
  const fits = (dest: string | undefined): dest is string => valid(dest)
    && ((BLOC_SEQUENTIAL_DESTINATIONS as readonly string[]).includes(dest) || usable(dest));
  const out: Record<string, ResolvedBlocProposal> = {};
  for (const name of planBlocNames(form.volets)) {
    const proposal: SeriesPlanBlocProposal & { not_found?: unknown; project_default?: unknown } = form.blocs?.[name] ?? {};
    const named = [proposal.destination, form.group_pipelines?.[name], form.pipeline].find(fits);
    const destination = named ?? fallback;
    const bloc: ResolvedBlocProposal = { destination, ready: proposal.ready !== false };
    // Read again from its own output, a bloc keeps the mark its destination came with.
    if ((named === undefined && fromProject) || (proposal.project_default === true && named === proposal.destination)) bloc.project_default = true;
    if (proposal.reason) bloc.reason = proposal.reason;
    if (proposal.missing) bloc.missing = proposal.missing;
    const notFound = valid(proposal.destination) && !fits(proposal.destination) ? proposal.destination
      : typeof proposal.not_found === 'string' && PIPELINE_ID.test(proposal.not_found) ? proposal.not_found : undefined;
    if (notFound) bloc.not_found = notFound;
    out[name] = bloc;
  }
  return out;
}

/** A form destination as the answer spells it. */
export function blocDestinationOf(destination: string): SeriesPlanBlocDestination {
  if (destination === 'here') return { kind: 'here' };
  if (destination === 'new-mission') return { kind: 'new-mission' };
  return { kind: 'pipeline', pipeline: destination };
}

/**
 * The answer's blocs, every bloc of the form present: one the answer leaves
 * out keeps the card's proposal (held back when the pilot held it), else the
 * `full` pipeline. Unknown names are kept, for the validation to refuse.
 */
export function completeAnswerBlocs(
  blocs: Record<string, SeriesPlanBlocDestination>,
  names: readonly string[],
  proposals: Readonly<Record<string, ResolvedBlocProposal>> = {},
): Record<string, SeriesPlanBlocDestination> {
  const out: Record<string, SeriesPlanBlocDestination> = {};
  for (const name of names) {
    const proposal = proposals[name];
    out[name] = blocs[name]
      ?? (proposal ? (proposal.ready ? blocDestinationOf(proposal.destination) : { kind: 'wait' }) : { kind: 'pipeline', pipeline: 'full' });
  }
  for (const [name, dest] of Object.entries(blocs)) if (!(name in out)) out[name] = dest;
  return out;
}

/** Defect of one destination of the answer, or null. */
function answerBlocDestinationDefect(label: string, dest: unknown): string | null {
  if (!isRecord(dest)) return `${label}: the destination is not an object`;
  if (!(BLOC_DESTINATION_KINDS as readonly unknown[]).includes(dest.kind)) {
    return `${label}: field \`kind\` must be one of ${BLOC_DESTINATION_KINDS.join(', ')}`;
  }
  const allowed = dest.kind === 'pipeline' ? ['kind', 'pipeline'] : dest.kind === 'wait' ? ['kind', 'note'] : ['kind'];
  for (const key of Object.keys(dest)) if (!allowed.includes(key)) return `${label}: field \`${key}\` is unknown`;
  if (dest.kind === 'pipeline') {
    if (typeof dest.pipeline !== 'string' || !PIPELINE_ID.test(dest.pipeline)) return `${label}: field \`pipeline\` is not a pipeline id`;
    if (dest.pipeline === 'code-group') return `${label}: a bloc cannot follow \`code-group\`, whose grouped merge gathers the whole job`;
  }
  if (dest.kind === 'wait') {
    if (dest.note !== undefined && typeof dest.note !== 'string') return `${label}: field \`note\` is not a string`;
    if (typeof dest.note === 'string' && dest.note.length > MAX_BLOC_NOTE_CHARS) {
      return `${label}: field \`note\` of ${dest.note.length} characters (maximum ${MAX_BLOC_NOTE_CHARS})`;
    }
  }
  return null;
}

/** What an answer with blocs becomes: the plan the grouped machinery runs,
 *  and where each bloc goes. */
export type BlocPlanView = {
  /** The plan as a grouped answer: `kanban-full` with a group per Kanban bloc
   *  (its pipeline when not `full`, its models), else the sequential mode of
   *  its blocs. */
  answer: SeriesPlanAnswer;
  /** The parts of the Kanban blocs, bloc by bloc, each grouped by its bloc
   *  when that bloc needs its group (a pipeline of its own, models). */
  volets: SeriesPlanVolet[];
  /** The pipeline of each of `volets`, by index: its bloc's. */
  voletPipelines: string[];
  /** Groups whose name cannot be printed as a plan group (a part title too
   *  long, or with a control character): their parts follow their pipeline,
   *  and carry no `--plan-group`. */
  quiet: Set<string>;
  blocs: Record<string, SeriesPlanBlocDestination>;
  kanban: string[];
  here: string[];
  newMission: string[];
  waiting: string[];
};

/** Whether a bloc name can be printed as `--plan-group` (`PlanGroupSchema`). */
function printableGroup(name: string): boolean {
  return name.trim() !== '' && name.trim().length <= MAX_GROUP_NAME_CHARS && !GROUP_NAME_CONTROL_CHARS.test(name);
}

/** Whether a group setting sets anything. */
function setsModels(cfg: SeriesPlanRoleConfig | undefined): boolean {
  return !!cfg && Object.values(cfg).some((v) => typeof v === 'string' && v !== '');
}

/** The plan an answer with (complete) blocs runs as. */
export function blocPlanView(answer: SeriesPlanAnswer, volets: readonly SeriesPlanVolet[]): BlocPlanView {
  const blocs = answer.blocs ?? {};
  const names = planBlocNames(volets);
  const kanban = names.filter((n) => blocs[n]?.kind === 'pipeline');
  const here = names.filter((n) => blocs[n]?.kind === 'here');
  const newMission = names.filter((n) => blocs[n]?.kind === 'new-mission');
  const waiting = names.filter((n) => blocs[n]?.kind === 'wait');
  const mode: SeriesPlanMode = kanban.length ? 'kanban-full' : newMission.length ? 'sequential-new-mission' : 'sequential-here';
  const groups: Record<string, SeriesPlanGroupConfig> = {};
  for (const name of kanban) {
    const dest = blocs[name] as { kind: 'pipeline'; pipeline: string };
    const { mission: _mission, pipeline: _pipeline, ...cfg } = answer.groups?.[name] ?? {};
    const group: SeriesPlanGroupConfig = { ...cfg };
    if (dest.pipeline !== 'full') group.pipeline = dest.pipeline;
    if (Object.keys(group).length > 0) groups[name] = group;
  }
  const quiet = new Set<string>();
  const kanbanVolets: SeriesPlanVolet[] = [];
  const voletPipelines: string[] = [];
  for (const name of kanban) {
    const pipeline = (blocs[name] as { kind: 'pipeline'; pipeline: string }).pipeline;
    for (const v of volets) {
      if (blocOf(v) !== name) continue;
      const grouped = (typeof v.group === 'string' && v.group.trim() !== '') || name in groups;
      const { group: _group, ...rest } = v;
      kanbanVolets.push(grouped ? { ...rest, group: name } : rest);
      voletPipelines.push(pipeline);
      if (grouped && !printableGroup(name)) quiet.add(name);
    }
  }
  // `mission` is the model of the new missions; it stays a series role only
  // where the plan runs as the sequential mode that knows it.
  const roles = { ...answer.roles };
  if (mode !== 'sequential-new-mission') delete roles.mission;
  const effective: SeriesPlanAnswer = { mode, roles };
  if (Object.keys(groups).length > 0) effective.groups = groups;
  for (const key of ['note', 'branch', 'finish', 'resolves_issues', 'landings'] as const) {
    if (answer[key] !== undefined) (effective as Record<string, unknown>)[key] = answer[key];
  }
  return { answer: effective, volets: kanbanVolets, voletPipelines, quiet, blocs, kanban, here, newMission, waiting };
}

/**
 * The account's default plan as the answer to a form with blocs, or null when
 * a bloc is held back (the dialog must open then). Each bloc goes where the
 * card would have opened it; a role the blocs never run is left out, as the
 * default plan leaves out a role outside its mode.
 */
export function blocDefaultPlan(
  plan: SeriesPlanAnswer,
  volets: readonly SeriesPlanVolet[],
  proposals: Readonly<Record<string, ResolvedBlocProposal>>,
): SeriesPlanAnswer | null {
  const names = planBlocNames(volets);
  if (names.some((name) => proposals[name]?.ready === false)) return null;
  const blocs = completeAnswerBlocs({}, names, proposals);
  const view = blocPlanView({ ...plan, blocs }, volets);
  const allowed: readonly SeriesPlanRole[] = [...ROLES_BY_MODE[view.answer.mode], ...(view.newMission.length ? ['mission' as const] : [])];
  const roles: SeriesPlanAnswer['roles'] = {};
  for (const role of allowed) {
    const cfg = plan.roles[role];
    if (!cfg) continue;
    if (role === 'mission' && view.kanban.length) {
      if (cfg.backend || cfg.model) roles.mission = { ...(cfg.backend ? { backend: cfg.backend } : {}), ...(cfg.model ? { model: cfg.model } : {}) };
    } else {
      roles[role] = cfg;
    }
  }
  return { ...plan, roles, blocs };
}

/**
 * Validates an answer against the form it answers: by `mode` as before when
 * it has no `blocs`; by bloc otherwise. A bloc answer is checked as itself
 * (known blocs, destinations, models only where a bloc can have them), then
 * as the grouped plan it runs as, with the same refusals. `proposals` are the
 * card's, to fill the blocs the answer leaves out.
 */
export function validateSeriesPlanAnswerFor(
  answer: unknown,
  volets: readonly SeriesPlanVolet[],
  lookup?: PlanPipelineLookup,
  proposals?: Readonly<Record<string, ResolvedBlocProposal>>,
): string | null {
  if (isRecord(answer) && answer.launch !== undefined && typeof answer.launch !== 'boolean') {
    return 'field `launch` is not a boolean';
  }
  if (!isRecord(answer) || answer.blocs === undefined) return validateSeriesPlanAnswer(answer, planGroupNames(volets), lookup);
  if (!isSeriesPlanMode(answer.mode)) return `unknown mode: ${String(answer.mode)}`;
  if (answer.pipeline !== undefined && (typeof answer.pipeline !== 'string' || !PIPELINE_ID.test(answer.pipeline))) {
    return 'field `pipeline` is not a pipeline id';
  }
  if (!isRecord(answer.blocs)) return 'field `blocs` is not an object';
  const names = planBlocNames(volets);
  for (const [name, dest] of Object.entries(answer.blocs)) {
    if (!names.includes(name)) return `unknown bloc: ${name}`;
    const defect = answerBlocDestinationDefect(`bloc \`${name}\``, dest);
    if (defect) return defect;
  }
  const blocs = completeAnswerBlocs(answer.blocs as Record<string, SeriesPlanBlocDestination>, names, proposals);
  if (answer.groups !== undefined && !isRecord(answer.groups)) return 'field `groups` is not an object';
  const groups = (answer.groups ?? {}) as Record<string, unknown>;
  for (const [name, cfgs] of Object.entries(groups)) {
    if (!names.includes(name)) return `unknown group: ${name}`;
    if (!isRecord(cfgs)) return `group \`${name}\`: the configuration is not an object`;
    const dest = blocs[name]!;
    const label = `bloc \`${name}\``;
    const models = Object.entries(cfgs).filter(([key, cfg]) => key !== 'pipeline' && setsModels(cfg as SeriesPlanRoleConfig));
    if (dest.kind === 'wait' && models.length) return `${label} waits: it carries no models until it leaves`;
    if (dest.kind === 'here' && models.length) return `${label} is coded in this mission, whose model is already running: it sets no models`;
    if (dest.kind === 'new-mission') {
      const other = Object.keys(cfgs).find((key) => key !== 'mission');
      if (other) return `${label} goes to a new mission: it sets the \`mission\` model only, not \`${other}\``;
    }
    if (cfgs.mission !== undefined) {
      if (dest.kind !== 'new-mission') return `${label}: \`mission\` is the model of a new mission, and this bloc does not go to one`;
      const defect = roleConfigDefect(`${label}, \`mission\``, cfgs.mission);
      if (defect) return defect;
      const mission = cfgs.mission as SeriesPlanRoleConfig;
      if (mission.fallbackBackend || mission.fallbackModel) {
        return `${label}: a new mission takes a backend and a model, its fallback is the series pilot's (\`roles.orchestrator\`)`;
      }
    }
    if (dest.kind === 'pipeline') {
      if (cfgs.pipeline !== undefined && cfgs.pipeline !== dest.pipeline) {
        return `${label}: its pipeline is its destination, \`groups\` cannot name another`;
      }
      if (models.length && !printableGroup(name)) {
        return `${label}: a part title of more than ${MAX_GROUP_NAME_CHARS} characters, or with a control character, `
          + 'cannot carry models of its own: give the part a short `group`';
      }
    }
  }
  const view = blocPlanView({ ...(answer as SeriesPlanAnswer), blocs }, volets);
  const roles = isRecord(answer.roles) ? answer.roles : {};
  if (roles.mission !== undefined) {
    if (!view.newMission.length) return 'role `mission` is the model of a new mission, and no bloc goes to one';
    const mission = roles.mission as SeriesPlanRoleConfig;
    if (view.kanban.length && isRecord(mission) && (mission.fallbackBackend || mission.fallbackModel)) {
      return 'role `mission`: a new mission beside Kanban blocs takes a backend and a model, its fallback is the series pilot\'s (`roles.orchestrator`)';
    }
  }
  return validateSeriesPlanAnswer(view.answer, Object.keys(view.answer.groups ?? {}), lookup);
}

/** Defect of a line setting (`SeriesPlanRoleConfig`), or `null`. `label`
 *  names the line in the refusal: "role `code`", "group `simple`, role `code`". */
function roleConfigDefect(label: string, cfg: unknown): string | null {
  if (!isRecord(cfg)) return `${label}: the configuration is not an object`;
  for (const field of ['backend', 'model', 'fallbackBackend', 'fallbackModel']) {
    const value = cfg[field];
    if (value !== undefined && typeof value !== 'string') {
      return `${label}: field \`${field}\` is not a string`;
    }
  }
  // A half-filled fallback translates into no command: setting it
  // would give the illusion of a net that does not exist.
  const hasBackend = typeof cfg.fallbackBackend === 'string' && cfg.fallbackBackend !== '';
  const hasModel = typeof cfg.fallbackModel === 'string' && cfg.fallbackModel !== '';
  if (hasModel && !hasBackend) return `${label}: \`fallbackModel\` without \`fallbackBackend\``;
  return null;
}

/**
 * Validates the answer SENT UP BY THE UI, before it reaches the agent.
 *
 * This guard is not symmetrical paranoia: an unknown `mode` or an
 * off-mode role would make the agent apply a configuration that matches
 * nothing the user saw on screen — exactly the class of bug this
 * form is meant to remove. Refuse rather than let it through.
 */
export function validateSeriesPlanAnswer(
  answer: unknown,
  knownGroups: Iterable<string> = [],
  lookup?: PlanPipelineLookup,
): string | null {
  if (!isRecord(answer)) return 'the answer is not an object';
  if (!isSeriesPlanMode(answer.mode)) return `unknown mode: ${String(answer.mode)}`;
  const pipelineDefect = answerPipelineDefect(answer.mode, answer.pipeline);
  if (pipelineDefect) return pipelineDefect;
  const seriesPipeline = answer.pipeline as string | undefined;
  const allowed = planRoles(answer.mode, seriesPipeline, lookup);
  const outside = (role: string) => (seriesPipeline !== undefined && !isBuiltinPipelineId(seriesPipeline)
    ? `role \`${role}\` is not a step of the chosen pipeline`
    : `role \`${role}\` is outside mode \`${answer.mode}\``);
  const roles = answer.roles ?? {};
  if (!isRecord(roles)) return 'field `roles` is not an object';
  for (const [role, cfg] of Object.entries(roles)) {
    if (!(SERIES_PLAN_ROLES as readonly string[]).includes(role)) return `unknown role: ${role}`;
    if (!allowed.includes(role as SeriesPlanRole)) return outside(role);
    const defect = roleConfigDefect(`role \`${role}\``, cfg);
    if (defect) return defect;
  }
  // A group the form did not emit is a setting that matches
  // no slice: it would never be applied, refuse it.
  if (answer.groups !== undefined) {
    if (!isRecord(answer.groups)) return 'field `groups` is not an object';
    const known = new Set(knownGroups);
    for (const [group, cfgs] of Object.entries(answer.groups)) {
      if (!known.has(group)) return `unknown group: ${group}`;
      if (!isRecord(cfgs)) return `group \`${group}\`: the configuration is not an object`;
      const groupPipelineDefect = groupPipelineFieldDefect(answer.mode, cfgs.pipeline);
      if (groupPipelineDefect) return `group \`${group}\`: ${groupPipelineDefect}`;
      const groupAllowed: readonly string[] = planGroupRoles(
        answer.mode, seriesPipeline, cfgs.pipeline as string | undefined, lookup,
      );
      for (const [role, cfg] of Object.entries(cfgs)) {
        if (role === 'pipeline') continue;
        if (!(SERIES_PLAN_GROUP_ROLES as readonly string[]).includes(role)) {
          return (SERIES_PLAN_ROLES as readonly string[]).includes(role)
            ? `group \`${group}\`: role \`${role}\` is not set per group`
            : `group \`${group}\`: unknown role: ${role}`;
        }
        if (!groupAllowed.includes(role)) {
          return cfgs.pipeline !== undefined
            ? `group \`${group}\`: role \`${role}\` is not a step of the group's pipeline`
            : `group \`${group}\`: ${outside(role)}`;
        }
        const defect = roleConfigDefect(`group \`${group}\`, role \`${role}\``, cfg);
        if (defect) return defect;
      }
    }
  }
  if (answer.note !== undefined && typeof answer.note !== 'string') {
    return 'field `note` is not a string';
  }
  if (answer.resolves_issues !== undefined && typeof answer.resolves_issues !== 'boolean') {
    return 'field `resolves_issues` is not a boolean';
  }
  if (answer.finish !== undefined && !(SERIES_PLAN_FINISHES as readonly unknown[]).includes(answer.finish)) {
    return `field \`finish\` must be one of ${SERIES_PLAN_FINISHES.join(', ')}`;
  }
  return answerBranchDefect(answer.branch) ?? landingsDefect(answer.landings);
}

/** Beyond this, `landings` names more pipelines than a plan has blocs. */
const MAX_PLAN_LANDINGS = 12;

/** Defect of the answer's `landings`, judged on its shape: whether a branch
 *  can serve depends on the project, checked where it is read. */
function landingsDefect(value: unknown): string | null {
  if (value === undefined) return null;
  if (!isRecord(value)) return 'field `landings` is not an object';
  const entries = Object.entries(value);
  if (entries.length > MAX_PLAN_LANDINGS) return `field \`landings\` names more than ${MAX_PLAN_LANDINGS} pipelines`;
  for (const [id, entry] of entries) {
    if (!PIPELINE_ID.test(id)) return 'field `landings` has a key that is not a pipeline id';
    const at = `landings.${id}`;
    if (!isRecord(entry)) return `field \`${at}\` is not an object`;
    for (const key of Object.keys(entry)) {
      if (key !== 'branch' && key !== 'finish' && key !== 'resolves_issues') return `field \`${at}.${key}\` is unknown`;
    }
    if (entry.branch !== undefined) {
      // Only the explicit `{ kind, name }`: the bare string is the earlier
      // top-level form, which no client of `landings` ever sent.
      if (!isRecord(entry.branch)) return `field \`${at}.branch\` is not an object`;
      const defect = answerBranchDefect(entry.branch);
      if (defect) return defect.replace('`branch', `\`${at}.branch`);
    }
    if (entry.finish !== undefined && !(SERIES_PLAN_FINISHES as readonly unknown[]).includes(entry.finish)) {
      return `field \`${at}.finish\` must be one of ${SERIES_PLAN_FINISHES.join(', ')}`;
    }
    if (entry.resolves_issues !== undefined && typeof entry.resolves_issues !== 'boolean') {
      return `field \`${at}.resolves_issues\` is not a boolean`;
    }
  }
  return null;
}

/** A Kanban pipeline id as `kanban-pipelines.ts` writes one. */
const PIPELINE_ID = /^[a-z][a-z0-9_-]{0,39}$/;

/**
 * The pipeline an answer names, judged on its shape only: whether the person
 * may use it is the caller's to check (`permissions.ts`, with the database),
 * and the task creation checks it again. A user pipeline runs a whole chain of
 * its own, so it replaces the chain of `kanban-full` only: the code-only modes
 * shape their commands around their built-in (a grouped merge, a self-merge).
 * The value is never repeated: it is free text the form sent.
 */
function answerPipelineDefect(mode: SeriesPlanMode, pipeline: unknown): string | null {
  if (pipeline === undefined) return null;
  if (typeof pipeline !== 'string' || !PIPELINE_ID.test(pipeline)) return 'field `pipeline` is not a pipeline id';
  if (isBuiltinPipelineId(pipeline)) {
    return pipeline === PIPELINE_BY_MODE[mode] ? null : `field \`pipeline\` does not match mode \`${mode}\``;
  }
  return mode === 'kanban-full' ? null : `a Kanban pipeline of your own needs mode \`kanban-full\`, not \`${mode}\``;
}

/**
 * The pipeline a group names instead of the series one. Each part of a
 * `kanban-full` or `kanban-code-self` job is a chain of its own, so a group may
 * follow `full`, `code-self` or a pipeline of the person's own; `code-group`
 * needs the one grouped merge of the whole job, and a sequential job creates
 * no task. Same shape rule, and the same silence on the value, as the series
 * field.
 */
function groupPipelineFieldDefect(mode: SeriesPlanMode, pipeline: unknown): string | null {
  if (pipeline === undefined) return null;
  if (typeof pipeline !== 'string' || !PIPELINE_ID.test(pipeline)) return 'field `pipeline` is not a pipeline id';
  if (!GROUP_PIPELINE_MODES.includes(mode)) return `a pipeline per group needs mode \`kanban-full\` or \`kanban-code-self\`, not \`${mode}\``;
  return pipeline === 'code-group' ? 'a group cannot follow `code-group`: its grouped merge gathers the whole job' : null;
}

/** Every pipeline id an answer names, series first, then the groups in the
 *  order of their parts: what the planner checks the account may use. */
export function planPipelineIds(answer: Pick<SeriesPlanAnswer, 'pipeline' | 'groups'>, volets: readonly SeriesPlanVolet[] = []): string[] {
  const ids: string[] = [];
  if (answer.pipeline !== undefined) ids.push(answer.pipeline);
  for (const name of planGroupNames(volets)) {
    const id = answer.groups?.[name]?.pipeline;
    if (id !== undefined && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** The pipeline a part runs through: its group's, else the series one, else
 *  the mode's built-in; null for a sequential mode. */
export function partPipeline(answer: Pick<SeriesPlanAnswer, 'mode' | 'pipeline' | 'groups'>, group: string | undefined): string | null {
  const builtin = PIPELINE_BY_MODE[answer.mode];
  if (!builtin) return null;
  return (group !== undefined ? answer.groups?.[group]?.pipeline : undefined) ?? answer.pipeline ?? builtin;
}

/**
 * The user pipelines the parts of the job really follow, each once, sorted:
 * a series pipeline every group replaces does not count, and a built-in never
 * has GitHub steps. What the planner reads the job's GitHub steps from
 * (`job-landing-policy.ts`): if one of them opens a pull request (an
 * `open_pr` step), the whole job lands through one, whatever its project's
 * own setting (`plan-landing.ts`), since the job has one integration branch
 * and one last task.
 */
export function planPartPipelineIds(
  answer: Pick<SeriesPlanAnswer, 'mode' | 'pipeline' | 'groups'>,
  volets: readonly SeriesPlanVolet[],
): string[] {
  const groups = volets.length ? volets.map((v) => v.group) : [undefined];
  const ids = new Set<string>();
  for (const group of groups) {
    const id = partPipeline(answer, group);
    if (id && !isBuiltinPipelineId(id)) ids.add(id);
  }
  return [...ids].sort();
}

/**
 * The agent the entry step of a pipeline of the person's own names, or null
 * (a built-in, or an entry step that runs on its post): the plan's code task
 * stands for that step and is created for it, as the dispatcher would route
 * it there anyway.
 */
/** The type of a part's root task: it follows the pipeline's entry step
 *  (`rootTaskTypeOf`), a code task for a built-in or an unknown id. */
function rootTaskType(pipeline: string, lookup?: PlanPipelineLookup): 'code' | 'chore' {
  const steps = userPipelineSteps(pipeline, lookup);
  return steps ? rootTaskTypeOf({ steps }) : 'code';
}

function codeStepAgent(pipeline: string, lookup?: PlanPipelineLookup): string | null {
  const entry = userPipelineSteps(pipeline, lookup)?.[0];
  const chained = entry && (entry.scope ?? 'part') === 'part' && (entry.createdBy ?? 'daemon') === 'daemon';
  return chained ? entry.agent ?? null : null;
}

/** Roles of the form whose main model is set for the series: those that
 *  are task types. `orchestrator` and `mission` are missions, not
 *  tasks — their model does not go through the dispatcher. */
export function seriesRoleScope(role: SeriesPlanRole): TaskType | null {
  return isTaskType(role) ? role : null;
}

/** `series_fallbacks` scope targeted by a role of the form. */
export function fallbackScopeForRole(role: SeriesPlanRole): FallbackScope {
  // The new mission drives its own job: it is an orchestrator.
  if (role === 'mission' || role === 'orchestrator') return 'orchestrator';
  return isTaskType(role) ? role : '*';
}

function shellQuote(value: string): string {
  return /^[a-zA-Z0-9._/@:-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

function isGroupRole(role: SeriesPlanRole): role is SeriesPlanGroupRole {
  return (SERIES_PLAN_GROUP_ROLES as readonly string[]).includes(role);
}

/** `--group '<name>'` only appears for a group setting: the global
 *  command keeps exactly its previous shape. */
function groupFlag(group: string | undefined): string {
  return group === undefined ? '' : ` --group ${shellQuote(group)}`;
}

function fallbackSetCommand(scope: FallbackScope, cfg: SeriesPlanRoleConfig, group?: string): string {
  const model = cfg.fallbackModel ? ` --model ${shellQuote(cfg.fallbackModel)}` : '';
  return `timon series fallback set --scope ${shellQuote(scope)}${groupFlag(group)} `
    + `--backend ${shellQuote(cfg.fallbackBackend!)}${model}`;
}

function roleSetCommand(scope: TaskType, cfg: SeriesPlanRoleConfig, group?: string): string {
  return `timon series role set --scope ${scope}${groupFlag(group)}`
    + (cfg.backend ? ` --backend ${shellQuote(cfg.backend)}` : '')
    + (cfg.model ? ` --model ${shellQuote(cfg.model)}` : '');
}

/**
 * A job whose project lands through a pull request (`plan-landing.ts`): every
 * task of the plan starts from `branch`, and a last task opens the pull request.
 */
export type SeriesPlanLanding = {
  /** The job's integration branch, `feat/<topic>`. */
  branch: string;
  /** Title of the job, for the pull request task's title. */
  chantier: string;
  /** The job's project, given to every task (`--project`) when the agent
   *  creating them is not in it. */
  taskProject?: string | null;
  /** The job's last task: `pr` (absent) opens the pull request, `local`
   *  merges the branch into `target` on this machine, `none` leaves the work
   *  on the branch. */
  last?: 'pr' | 'local' | 'none';
  /** The local branch a `local` last task merges into. */
  target?: string;
  /** The project's own setting: one that merges locally gets the neutral
   *  `timon job branch`, as no pull request is ever opened there. Absent:
   *  `pr`, the earlier commands to the byte. */
  projectMode?: 'pr' | 'local';
  /** The job lands through a pull request its pipeline opens, although its
   *  project merges locally: it gets `timon pr branch`, as its landing does. */
  forced?: boolean;
};

/** The command that gives a sequential job its branch and a worktree on it:
 *  named after the job's own landing, not the project's setting alone. */
export function jobBranchCommand(landing: Pick<SeriesPlanLanding, 'projectMode' | 'forced'>): string {
  return landing.projectMode === 'local' && !landing.forced ? 'timon job branch' : 'timon pr branch';
}

/** The task that ends the job, or null when the work stays on its branch. */
function lastTaskCommand(landing: SeriesPlanLanding, flags: string, deps: string | null): string | null {
  const last = landing.last ?? 'pr';
  if (last === 'none') return null;
  const after = deps ? ` --deps ${deps}` : '';
  if (last === 'local') {
    const into = landing.target ?? '<target>';
    return `timon task create --type merge --landing local${flags}${after} `
      + `--title ${shellQuote(`Merge into ${into} — ${landing.chantier}`)} --description '<what the job carries>'`;
  }
  return `timon task create --type merge --landing pr${flags}${after} `
    + `--title ${shellQuote(`Pull request — ${landing.chantier}`)} --description '<what the pull request carries>'`;
}

/**
 * Translates the plan into `timon` commands ready to run, in order.
 *
 * The model choices per role become `timon series role set`, set
 * BEFORE the tasks like the fallbacks: it is the only form that also reaches the
 * review, merge, doc and code iterations the orchestrator creates on its own,
 * without writing into `roles.json` (which would change the default of the following
 * jobs). The coder's choice is therefore no longer copied onto each code task.
 *
 * Returned to the agent with its answer: that is what keeps it from rebuilding the
 * flags from memory (`--scope`, `--pipeline`, `--group-id`) and getting one
 * notch wrong. The task creation commands stay TEMPLATES — the agent fills in
 * the titles and briefs of the slices, which only it knows.
 *
 * The PER-GROUP settings follow the global ones, in the same form with
 * `--group '<name>'` (`series role set`, `series fallback set`); the code task
 * of a grouped slice carries `--plan-group '<name>'`, which review, merge, doc and
 * iterations inherit. Without a group, the output is the previous one, to the byte.
 *
 * With `landing` (the project lands through a pull request), every task created
 * carries `--base <branch>` (and `--project <slug>` when the planning agent is
 * not in that project), and a last `merge` task with `--landing pr`, which
 * depends on the code tasks (or on the grouped merge), opens the pull request.
 * A sequential mode creates no task but that last one: its pilot first asks
 * the daemon for the branch and a worktree on it (`timon pr branch`, or
 * `timon job branch` in a project that merges locally), codes
 * there, and creates the pull request task, with no deps, once the work is in
 * the branch. Without `landing`, the output is the previous one, to the byte.
 *
 * `landing.last` changes only that last task: `local` merges the branch into
 * the project's local target (`--landing local`), `none` creates none and the
 * work stays on the branch.
 */
export function seriesPlanCommands(
  answer: SeriesPlanAnswer,
  volets: SeriesPlanVolet[] = [],
  landing: SeriesPlanLanding | null = null,
  lookup?: PlanPipelineLookup,
  opts: SeriesPlanCommandOptions = {},
): string[] {
  const cmds: string[] = [];
  const seriesRoles = planRoles(answer.mode, answer.pipeline, lookup);
  // A fallback rule is read by task type, a model choice by role: see
  // `roleFallbackScopes`. A built-in gives the one scope it always gave.
  const seriesSteps = PIPELINE_BY_MODE[answer.mode] ? userPipelineSteps(answer.pipeline, lookup) : null;
  for (const role of seriesRoles) {
    const cfg = answer.roles[role];
    if (!cfg?.fallbackBackend) continue;
    for (const scope of roleFallbackScopes(role, seriesSteps)) cmds.push(fallbackSetCommand(scope, cfg));
  }

  for (const role of seriesRoles) {
    const cfg = answer.roles[role];
    const scope = seriesRoleScope(role);
    if (!scope || (!cfg?.backend && !cfg?.model)) continue;
    cmds.push(roleSetCommand(scope, cfg));
  }

  // In the order of the slices, not that of the answer's keys: it is the order
  // the agent wrote and the UI displayed. A group's own pipeline decides which
  // of its roles are read.
  for (const name of planGroupNames(volets)) {
    const cfgs = answer.groups?.[name];
    // A quiet group's parts carry no `--plan-group`: a rule for it would
    // match no task.
    if (!cfgs || opts.quiet?.has(name)) continue;
    const groupRoles = planGroupRoles(answer.mode, answer.pipeline, cfgs.pipeline, lookup);
    const groupSteps = cfgs.pipeline !== undefined ? userPipelineSteps(cfgs.pipeline, lookup) : seriesSteps;
    for (const role of groupRoles) {
      const cfg = cfgs[role];
      if (!cfg?.fallbackBackend) continue;
      for (const scope of roleFallbackScopes(role, groupSteps)) cmds.push(fallbackSetCommand(scope, cfg, name));
    }
    // A group on another pipeline: the kinds it runs on another role than
    // the series get the fallback its card shows (see `groupKindFallbacks`).
    if (cfgs.pipeline !== undefined) {
      const own = groupKindFallbacks(
        seriesRoles, seriesSteps, answer.roles,
        groupRoles, groupSteps, Object.fromEntries(groupRoles.map((role) => [role, cfgs[role]])),
      );
      for (const { scope, cfg } of own.set) cmds.push(fallbackSetCommand(scope, cfg, name));
    }
    for (const role of groupRoles) {
      const cfg = cfgs[role];
      if (cfg?.backend || cfg?.model) cmds.push(roleSetCommand(role, cfg, name));
    }
  }

  // The answer's own pipeline replaces the mode's built-in on the code tasks
  // (`answerPipelineDefect` keeps it to `kanban-full`), a group's own replaces
  // it on that group's parts; a sequential mode creates no task and keeps none.
  const pipeline = partPipeline(answer, undefined);
  if (!pipeline && landing) {
    cmds.push(`${jobBranchCommand(landing)} ${shellQuote(landing.branch)}`);
    const last = seriesPlanFinishCommand(answer, landing, opts.earlierTasks);
    if (last && !opts.holdFinish) cmds.push(last);
  }
  if (pipeline) {
    const group = answer.mode === 'kanban-code-group' ? ' --group-id <GROUP>' : '';
    const baseOf = (on: SeriesPlanLanding | null): string => (on ? ` --base ${shellQuote(on.branch)}` : '')
      + (on?.taskProject ? ` --project ${shellQuote(on.taskProject)}` : '');
    const base = baseOf(landing);
    const count = volets.length || 1;
    for (let i = 0; i < count; i++) {
      // A part starts from the branch of its own pipeline when the plan has several.
      const partBase = opts.partLanding ? baseOf(opts.partLanding(i)) : base;
      const title = volets[i]?.title ?? '<part title>';
      const partGroup = volets[i]?.group;
      const planGroup = partGroup && !opts.quiet?.has(partGroup) ? ` --plan-group ${shellQuote(partGroup)}` : '';
      const own = partPipeline(answer, volets[i]?.group) ?? pipeline;
      const coder = codeStepAgent(own, lookup);
      const agent = coder ? ` --agent ${shellQuote(coder)}` : '';
      cmds.push(
        `timon task create --type ${rootTaskType(own, lookup)} --pipeline ${own}${agent}${group}${planGroup}${partBase} `
        + `--title ${shellQuote(title)} --description '<part brief>'`,
      );
    }
    if (answer.mode === 'kanban-code-group') {
      cmds.push(
        `timon task create --type merge --group-id <GROUP>${base} --deps <IDS of the code tasks> `
        + `--title ${shellQuote(`Grouped merge — <chantier>`)} --description '<consolidation>'`,
      );
    }
    const last = landing ? seriesPlanFinishCommand(answer, landing, opts.earlierTasks) : null;
    if (last && !opts.holdFinish) cmds.push(last);
  }
  return cmds;
}

export type SeriesPlanCommandOptions = {
  /** Groups whose parts carry no `--plan-group` (`BlocPlanView.quiet`). */
  quiet?: ReadonlySet<string>;
  /** Leave the job's finishing task out: a bloc still waits. */
  holdFinish?: boolean;
  /** Kanban tasks earlier rounds of the series created: the finishing task
   *  waits for them too, not only for this round's. */
  earlierTasks?: readonly string[];
  /** The plan's pipelines land on several job branches (slice 13): the
   *  landing of each part, by its index in `volets` (null: the part starts
   *  from the project's target). The caller writes each branch's finishing
   *  task; `landing` is then null. */
  partLanding?: (index: number) => SeriesPlanLanding | null;
};

/** The task that ends a job that lands on a branch, as `seriesPlanCommands`
 *  writes it, or null when the work stays on its branch. `earlierTasks` (ids
 *  of earlier rounds' tasks) come first in its deps. `codeTasks` names the
 *  code tasks it waits for, when a plan has several branches. */
export function seriesPlanFinishCommand(
  answer: Pick<SeriesPlanAnswer, 'mode' | 'pipeline' | 'groups'>,
  landing: SeriesPlanLanding,
  earlierTasks: readonly string[] = [],
  codeTasks = '<IDS of the code tasks>',
): string | null {
  const project = landing.taskProject ? ` --project ${shellQuote(landing.taskProject)}` : '';
  const base = ` --base ${shellQuote(landing.branch)}${project}`;
  const deps = (own: string | null): string | null => [...earlierTasks, ...(own ? [own] : [])].join(',') || null;
  if (!partPipeline(answer, undefined)) return lastTaskCommand(landing, base, deps(null));
  const grouped = answer.mode === 'kanban-code-group';
  return lastTaskCommand(
    landing, `${grouped ? ' --group-id <GROUP>' : ''}${base}`,
    deps(grouped ? '<ID of the grouped merge>' : codeTasks),
  );
}

/** What the pilot reads of a bloc that does not go to the Kanban. */
export type PlanBlocEntry = { bloc: string; volets: string[] };
export type PlanWaitingBloc = PlanBlocEntry & { missing?: string; note?: string };

export type BlocPlanCommands = {
  commands: string[];
  /** Blocs the pilot codes in this mission, in order. */
  here: PlanBlocEntry[];
  /** Blocs held back: what the pilot said was missing, the person's answer. */
  waiting: PlanWaitingBloc[];
  /** The finishing task, held back while a bloc waits (one per line when
   *  several branches wait). */
  finishLater?: string;
};

/** One job branch of a plan whose pipelines land on several (slice 13). */
export type PlanJobBranch = {
  landing: SeriesPlanLanding;
  /** The pipelines whose parts start from it. */
  pipelines: readonly string[];
  /** Earlier rounds' tasks on this branch: its finishing task waits for them. */
  earlierTasks: readonly string[];
  /** Its finishing task already exists: no round creates another. */
  finished: boolean;
};

export type BlocPlanCommandOptions = {
  /** The job's finishing task already exists: no round creates another. */
  finished?: boolean;
  /** Several job branches, the first being the one the work coded in this
   *  mission goes on; `landing` is then ignored. */
  branches?: readonly PlanJobBranch[];
};

/**
 * The commands of an answer with blocs, in order: the series settings, then
 * per Kanban bloc its group settings and its task creations (the grouped
 * plan's commands), then one spawn per bloc that goes to a new mission. A
 * bloc coded here is listed, a held bloc too, with the person's note. While a
 * bloc waits, the finishing task is not created: it is handed back for later.
 * `agent` is the pilot's, which the new missions run as.
 */
export function blocPlanCommands(
  view: BlocPlanView,
  allVolets: readonly SeriesPlanVolet[],
  landing: SeriesPlanLanding | null,
  lookup: PlanPipelineLookup | undefined,
  agent: string,
  proposals: Readonly<Record<string, ResolvedBlocProposal>> = {},
  source: Pick<SeriesPlanAnswer, 'roles' | 'groups'> = view.answer,
  earlierTasks: readonly string[] = [],
  more: BlocPlanCommandOptions = {},
): BlocPlanCommands {
  const branches = more.branches?.length ? more.branches : null;
  const branchOf = (pipeline: string | undefined): PlanJobBranch | undefined =>
    pipeline === undefined ? undefined : branches?.find((b) => b.pipelines.includes(pipeline));
  const holdFinish = view.waiting.length > 0 || more.finished === true;
  const commands = branches
    ? seriesPlanCommands(view.answer, view.volets, null, lookup, {
      quiet: view.quiet, partLanding: (i) => branchOf(view.voletPipelines[i])?.landing ?? null,
    })
    : seriesPlanCommands(view.answer, view.volets, landing, lookup, { quiet: view.quiet, holdFinish, earlierTasks });
  // The work coded in this mission beside Kanban blocs needs the job's branch
  // too; a plan with no Kanban bloc already asked for it. With several
  // branches, it goes on the first.
  const primary = branches ? branches[0]!.landing : landing;
  if (primary && view.kanban.length && view.here.length) {
    commands.push(`${jobBranchCommand(primary)} ${shellQuote(primary.branch)}`);
  }
  const partsOf = (name: string) => allVolets.filter((v) => blocOf(v) === name).map((v) => v.title);
  for (const name of view.newMission) {
    const cfg = source.groups?.[name]?.mission ?? source.roles.mission;
    commands.push(
      `timon spawn ${shellQuote(agent)} '<brief of the bloc>' --title ${shellQuote(name)}`
      + (cfg?.backend ? ` --backend ${shellQuote(cfg.backend)}` : '')
      + (cfg?.model ? ` --model ${shellQuote(cfg.model)}` : ''),
    );
  }
  const out: BlocPlanCommands = {
    commands,
    here: view.here.map((bloc) => ({ bloc, volets: partsOf(bloc) })),
    waiting: view.waiting.map((bloc) => {
      const entry: PlanWaitingBloc = { bloc, volets: partsOf(bloc) };
      const missing = proposals[bloc]?.missing;
      if (missing) entry.missing = missing;
      const dest = view.blocs[bloc];
      if (dest?.kind === 'wait' && dest.note) entry.note = dest.note;
      return entry;
    }),
  };
  if (branches) {
    // Each branch gets its finishing task once, in the round that leaves no
    // bloc of its pipelines waiting. A held bloc holds the branch of the
    // pipeline proposed for it; one proposed for a pipeline this round does
    // not use gets a branch of its own later and holds none; one coded in a
    // mission, or with no proposal, holds the first, where that work goes.
    const held = new Set<PlanJobBranch>();
    for (const bloc of view.waiting) {
      const dest = proposals[bloc]?.destination;
      const kanban = dest !== undefined && dest !== 'here' && dest !== 'new-mission';
      const b = branchOf(dest) ?? (kanban ? undefined : branches[0]);
      if (b) held.add(b);
    }
    const later: string[] = [];
    for (const b of branches) {
      if (b.finished) continue;
      const cmd = seriesPlanFinishCommand(view.answer, b.landing, b.earlierTasks, `<IDS of the code tasks on ${b.landing.branch}>`);
      if (!cmd) continue;
      if (held.has(b)) later.push(cmd);
      else commands.push(cmd);
    }
    if (later.length) out.finishLater = later.join('\n');
    return out;
  }
  const finish = holdFinish && !more.finished && landing ? seriesPlanFinishCommand(view.answer, landing, earlierTasks) : null;
  if (finish) out.finishLater = finish;
  return out;
}

/** What an answered planner card keeps (slice 12): its round, how many tasks
 *  earlier rounds launched, and, for a card with blocs, where each bloc went.
 *  The card shows it once submitted, after a reload too. */
export type SeriesPlanReceipt = {
  round: number;
  earlier_tasks: number;
  /** `false`: the person only answered the pilot, nothing left (`launch: false`). */
  launched?: false;
  blocs?: Array<PlanBlocEntry & { destination: SeriesPlanBlocDestination; missing?: string }>;
};

/** Each bloc of an answer with blocs, in the parts' order, with where it
 *  went; a held one keeps what was missing and the person's note. */
export function receiptBlocs(
  view: BlocPlanView,
  allVolets: readonly SeriesPlanVolet[],
  proposals: Readonly<Record<string, ResolvedBlocProposal>> = {},
): NonNullable<SeriesPlanReceipt['blocs']> {
  return planBlocNames(allVolets).map((bloc) => {
    const entry: NonNullable<SeriesPlanReceipt['blocs']>[number] = {
      bloc,
      volets: allVolets.filter((v) => blocOf(v) === bloc).map((v) => v.title),
      destination: view.blocs[bloc] ?? { kind: 'wait' },
    };
    const missing = proposals[bloc]?.missing;
    if (missing && entry.destination.kind === 'wait') entry.missing = missing;
    return entry;
  });
}

/** Checks that `PIPELINE_BY_MODE` does not drift from the authoritative list of
 *  pipelines (`db.ts`). A mode wired to a non-existent pipeline would create
 *  tasks refused at insertion, long after the user's choice. */
export function seriesPlanPipelineDrift(): string | null {
  for (const [mode, pipeline] of Object.entries(PIPELINE_BY_MODE)) {
    if (pipeline && !(PIPELINES as readonly string[]).includes(pipeline)) {
      return `mode ${mode} → unknown pipeline ${pipeline}`;
    }
  }
  return null;
}
