'use client';

/**
 * Series planner: the card an orchestrator opens with the MCP tool
 * `kanban_plan` (formerly `ask_series_plan`) before launching a big piece of
 * work.
 *
 * BLOCS FIRST (slice 12). The pilot cuts the work into blocs, sets of parts
 * that leave together; the useful decision is per bloc: send what is ready
 * into a pipeline now, keep talking about the rest, launch again later. So the
 * card is one stacked card per bloc: its parts on top, and below the Pipeline
 * menu (a pipeline, this mission, a new mission, or held back with a note for
 * the pilot), the main choice, with one Customise button beside it. Models and
 * Integration are two settings of that choice: the button opens them as two
 * tabs of one panel under the row, and says when the bloc carries a change.
 *
 * The menus come from the runtime catalogue and the account's pipelines: a
 * model added to a profile shows up without a rebuild, and nothing stale can
 * be offered.
 *
 * The UI COLLECTS, it does not execute: the answer goes back to the agent,
 * which applies the plan with the exact commands the orchestrator attaches.
 * Once sent, the card is the receipt of what left and where.
 */

import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, GitBranch } from 'lucide-react';
import { AnchoredPopover } from '@/components/anchored-popover';
import { Button } from '@/components/ui/button';
import { ModelPickerPopover, type ModelPick } from '@/components/model-picker';
import { BrandMark } from '@/components/brand-mark';
import { PlanPresetBar, PresetSaveButton, type PresetColumn, type PresetPipelines } from '@/components/series-plan-presets';
import { cn } from '@/lib/utils';
import {
  backendLabel, backendLimits, modelLabel, useBackendCatalog, vendorLabel,
  type BackendCatalog,
} from '@/lib/backends';
import { hasKey, t } from '@/lib/i18n';
import { apiErrorMessage } from '@/lib/api-error';
import { sessionDraftStorage } from '@/lib/ask-user-draft';
import { clearSeriesPlanDraft, loadSeriesPlanDraft, saveSeriesPlanDraft } from '@/lib/series-plan-draft';
import {
  BLOC_HERE, BLOC_NEW_MISSION, BLOC_WAIT, blocAnswer, blocCarriesModels, changedCount, initialBlocChoices,
  hasPilotFeedback, isBlocChoice, isPipelineChoice, planBlocs,
  type BlocChoice, type BlocPicks, type PlanBloc, type PlanReceipt,
} from '@/lib/series-plan-blocs';
import {
  DEFAULT_PLAN_PIPELINE, PLAN_GROUP_ROLES, groupPipelineChoices, planGroupRoles, planPipelineOptions, projectDefaultRefusalText, resolvePlanPipeline,
  stepDefault, unavailableText,
  type PipelineAvailability, type PlanPipelineListState, type PlanPipelineOption, type ProjectDefaultRefusal, type StepDefault,
} from '@/lib/series-plan-pipelines';
import {
  answerLandings, branchChanged, defaultOverride, landsByPr, overrideBranch, overrideChanged, pipelineBranchPlans,
  type LandingOverride, type LandingPipeline, type PipelineBranchPlan,
} from '@/lib/series-plan-landings';
import { blocCrew, memberRoles, type CrewMember, type CrewStepRef, type SeriesPlanCrew } from '@/lib/series-plan-crew';
import { AgentAvatar, useAgentIdentities, type AgentIdentity } from '@/components/agent-avatar';
import { UserAvatar } from '@/components/user-avatar';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { INSPECTOR_FIELD } from '@/plugins-client/kanban/inspector-select';
import { listKanbanPipelines } from '@/plugins-client/kanban/pipeline-api';
import type { KanbanPipelineView, PipelineUnavailable } from '@/plugins-client/kanban/pipeline-types';

/* ── Contract shared with the orchestrator ───────────────────────────────────
 * Mirror of `orchestrator/src/series-plan.ts`. The two packages are separate
 * (no import possible); the duplication is deliberate and must stay aligned:
 * the server validator refuses anything that deviates.
 * ─────────────────────────────────────────────────────────────────────────── */

export type SeriesPlanMode =
  | 'sequential-here'
  | 'sequential-new-mission'
  | 'kanban-full'
  | 'kanban-code-self'
  | 'kanban-code-group';

/** `research` and `chore`: only for a step of a pipeline of the person's own
 *  that runs on that project role. */
export type SeriesPlanRole = 'orchestrator' | 'mission' | 'code' | 'review' | 'merge' | 'doc' | 'research' | 'chore';

/** `group`: the bloc the part belongs to; a part without one is a bloc of its
 *  own, named by its title. */
export type SeriesPlanVolet = { title: string; description?: string; group?: string };

/** The roles a bloc can set: those that are task types. */
export type SeriesPlanGroupRole = 'code' | 'review' | 'merge' | 'doc' | 'research' | 'chore';

/** What applies TODAY, resolved by the orchestrator when the form opens (see
 *  `series-plan-defaults.ts`). Purely informative: do not send it back in the
 *  answer, or "change nothing" would rewrite the config. */
export type SeriesPlanDefaults = Partial<
  Record<SeriesPlanRole, { model?: string; fallback?: string }>
>;

/** The job's branch, attached by the orchestrator for the project the job is
 *  for (`plan-landing.ts`). Absent when the job has no project. Every project
 *  gets the field: a new branch or one the repository has, merged into its
 *  target at the end (through the pull request in a `pr` project) or kept. */
export type SeriesPlanLanding = {
  /** The project whose check route judges a typed name. */
  project: string;
  /** `pr`: the project lands through pull requests; `local`: it merges locally. */
  mode?: 'pr' | 'local';
  /** `feat/`: shown before the field, never typed. */
  prefix: string;
  /** The name the job would get today, already numbered (`-2`). */
  branch: string;
  base_ref: string;
  /** `branch` is the job of the series still under way: the form offers it
   *  first, picked among the existing branches; any other name starts a new job. */
  continues?: boolean;
  /** Why the agent's proposal cannot be used. */
  refusal?: string;
  /** `new` unless the job under way started from a branch it did not cut. */
  kind?: SeriesPlanBranch['kind'];
  /** Where the branch ends up: merged into `target`, or kept. */
  finish?: SeriesPlanFinish;
  target?: string;
  /** The repository's branches a job may start from, newest first. */
  branches?: Array<{ name: string; committed_at: number }>;
  /** In a project that merges locally: what the job becomes when the chosen
   *  pipeline opens a pull request (`open_pr`), and why the project cannot yet. */
  pull_request?: { base_ref: string; refusal?: string };
};

/** Where one bloc goes (`SeriesPlanAnswer.blocs`). */
export type SeriesPlanBlocDestination =
  | { kind: 'pipeline'; pipeline: string }
  | { kind: 'here' }
  | { kind: 'new-mission' }
  | { kind: 'wait'; note?: string };

/** What the pilot proposes for one bloc, its destination filled by the daemon
 *  with the account's default where it proposed none. */
export type SeriesPlanBlocProposal = {
  reason?: string;
  destination?: string;
  ready?: boolean;
  missing?: string;
  /** Set by the daemon: the pipeline the pilot proposed that this account
   *  does not have; `destination` is then what the bloc fell back to. */
  not_found?: string;
  /** Set by the daemon: nobody named its pipeline, `destination` is the
   *  project's default pipeline. */
  project_default?: true;
};

export type SeriesPlanFormPayload = {
  kind: 'series_plan';
  chantier: string;
  volets: SeriesPlanVolet[];
  /** The branch the agent proposed, as it sent it. */
  branch?: string;
  defaults?: SeriesPlanDefaults;
  landing?: SeriesPlanLanding;
  /** A card in the earlier shape: the pipeline the agent proposed for the
   *  whole job, and per group. Read only when `blocs` does not say. */
  pipeline?: string;
  group_pipelines?: Record<string, string>;
  /** Set by the daemon: the account's pipelines that cannot run in the job's
   *  project, each with why. Offered disabled; an answer naming one is refused. */
  pipeline_availability?: PipelineAvailability;
  /** Set by the daemon: who runs each step of each pipeline in the job's
   *  project, and the pilot of a new mission. Shown beside each bloc's menu. */
  crew?: SeriesPlanCrew;
  /** Per bloc, what the pilot proposed (set by the daemon on every card since
   *  slice 12). */
  blocs?: Record<string, SeriesPlanBlocProposal>;
  /** Set by the daemon when the job's project has a default pipeline: its id,
   *  and why it could not be used (the blocs then fell to the next default). */
  project_default?: { pipeline: string; refusal?: ProjectDefaultRefusal };
  /** A later round of the series: its number and how many tasks earlier
   *  rounds launched. Absent on the first round. */
  round?: { number: number; earlier_tasks: number };
};

export type SeriesPlanRoleConfig = {
  backend?: string;
  model?: string;
  fallbackBackend?: string;
  fallbackModel?: string;
};

/** A bloc's models: the rows of its pipeline, or `mission`, the model of the
 *  new mission it goes to (backend and model only). */
export type SeriesPlanGroupConfig = Partial<Record<SeriesPlanGroupRole, SeriesPlanRoleConfig>> & {
  pipeline?: string;
  mission?: SeriesPlanRoleConfig;
};

export type SeriesPlanAnswer = {
  /** With `blocs`, only the saved default plan reads it: the blocs decide. */
  mode: SeriesPlanMode;
  roles: Partial<Record<SeriesPlanRole, SeriesPlanRoleConfig>>;
  /** Models per bloc, keys = bloc names. Absent when no bloc changed any. */
  groups?: Record<string, SeriesPlanGroupConfig>;
  note?: string;
  /** The job's branch, only with a `landing` and a bloc on the Kanban: a new
   *  one (full name, prefix included) or one the repository has. The daemon
   *  checks it again. */
  branch?: SeriesPlanBranch;
  /** Where the branch ends up; sent with `branch`. */
  finish?: SeriesPlanFinish;
  /** The job resolves its ideas' issues entirely: its pull request closes
   *  them (`Fixes`) even when other jobs carry the same idea. Sent when ticked. */
  resolves_issues?: boolean;
  /** A card in the earlier shape: a pipeline of the person's own. */
  pipeline?: string;
  /** Where each bloc goes. */
  blocs?: Record<string, SeriesPlanBlocDestination>;
  /** What the person changed, for this series, of how each pipeline lands,
   *  by pipeline id. The card sends this, never the top-level `branch`,
   *  `finish` and `resolves_issues`, which a saved default plan may still hold. */
  landings?: Record<string, SeriesPlanPipelineLanding>;
  /** `false`: the card only answers the pilot, nothing leaves. */
  launch?: boolean;
};

/** One pipeline's landing as the person changed it (`SeriesPlanAnswer.landings`). */
export type SeriesPlanPipelineLanding = {
  branch?: SeriesPlanBranch;
  finish?: SeriesPlanFinish;
  resolves_issues?: boolean;
};

/** The branch a planned job works on (`SeriesPlanAnswer.branch`). */
export type SeriesPlanBranch = { kind: 'new' | 'existing'; name: string };
/** `merge`: into the target (through the pull request in a `pr` project);
 *  `keep`: the work stays on the branch until it lands from the Jobs widget. */
export type SeriesPlanFinish = 'merge' | 'keep';

/** A pipeline's name: a built-in's translated, a person's as they wrote it. */
function pipelineName(option: Pick<PlanPipelineOption, 'id' | 'name' | 'builtin'>): string {
  const key = `kanbanPipelines.builtinName.${option.id}`;
  return option.builtin && hasKey(key) ? t(key) : option.name;
}

const ROLE_LABEL: Record<SeriesPlanRole, string> = {
  orchestrator: 'taskForm.seriesPlan.roles.orchestrator',
  mission: 'taskForm.seriesPlan.roles.mission',
  code: 'taskForm.seriesPlan.roles.code',
  review: 'taskForm.seriesPlan.roles.review',
  merge: 'taskForm.seriesPlan.roles.merge',
  doc: 'taskForm.seriesPlan.roles.doc',
  research: 'taskForm.seriesPlan.roles.research',
  chore: 'taskForm.seriesPlan.roles.chore',
};

/** Flat, borderless (the maintainer's request): the hierarchy goes through the surface
 *  veil and the focus ring, like `chat/ask-user-form.tsx`. */
const VEIL = 'bg-foreground/[0.04] dark:bg-foreground/[0.07]';
const VEIL_HOVER = 'hover:bg-foreground/[0.07] dark:hover:bg-foreground/[0.12]';
const FOCUS_RING = 'outline-none focus-visible:ring-2 focus-visible:ring-primary/50';
/** Active selection: solid in light mode (a 12% veil on light grey does not
 *  show), tinted in dark mode where it already showed. */
const ACTIVE = 'bg-primary text-primary-foreground dark:bg-primary/20 dark:text-foreground';
/** The surface of a control placed INSIDE an already greyed panel: the page
 *  background, so the value stays readable instead of melting into the
 *  panel's grey. */
const INSET = 'bg-background dark:bg-foreground/[0.10]';
/** The two halves of a bloc card, stacked: the lighter surface holds what the
 *  bloc is, the other what is decided for it; no line between them. */
const BLOC_TOP = 'bg-foreground/[0.025] dark:bg-foreground/[0.05]';
const BLOC_BOTTOM = 'bg-foreground/[0.06] dark:bg-foreground/[0.10]';
/** A held bloc's menu: the amber of "not now", not the red of an error. */
const WAIT_TINT = 'bg-amber-500/15 text-amber-800 dark:text-amber-300';

/** A chosen pair. Absent from the selections table = inherit. */
type Pair = ModelPick;

/** `backend / model`, the format of the resolved defaults (`series-plan-defaults.ts`). */
function pairLabel(pair: Pair | undefined): string | undefined {
  return pair ? `${pair.backend} / ${pair.model}` : undefined;
}

/** The pair of a `backend / model` label (defaults resolved by the daemon). */
function parsePair(label: string | undefined): Pair | undefined {
  if (!label) return undefined;
  const [backend, ...rest] = label.split(' / ');
  const model = rest.join(' / ').trim();
  return backend && model ? { backend: backend.trim(), model } : undefined;
}

/** `Label · Remote` for a backend outside Timon's folder, `· Limited` for
 *  any other declared gap, the bare label otherwise. */
function limitsLabel(catalog: BackendCatalog, id: string, label: string): string {
  const limits = backendLimits(catalog, id);
  if (limits.length === 0) return label;
  return `${label} · ${t(limits.includes('worktree') ? 'llm.remote' : 'llm.limited')}`;
}

/** A model's logo, never its provider's name: "Claude / Codex" spelled out
 *  overflowed a narrow menu, especially on mobile. */
function ModelMark({ catalog, pair, className }: { catalog: BackendCatalog; pair: Pair; className?: string }) {
  const backend = catalog.backends.find((b) => b.id === pair.backend);
  const model = backend?.models.find((m) => m.slug === pair.model);
  return (
    <BrandMark
      brand={model?.brand}
      slug={pair.model}
      fallbackBrand={backend?.brand}
      fallbackIcon={backend?.icon}
      className={cn('size-3.5', className)}
    />
  );
}

/** A pair's text: the model alone. The provider reads from the logo, and in
 *  full in the tooltip, account included, since two accounts can serve the
 *  same model. */
function pairText(catalog: BackendCatalog, pair: Pair): string {
  return modelLabel(catalog, pair.backend, pair.model);
}
function pairTitle(catalog: BackendCatalog, pair: Pair): string {
  const backend = catalog.backends.find((b) => b.id === pair.backend);
  const provider = backend ? vendorLabel(backend) : backendLabel(catalog, pair.backend);
  return limitsLabel(catalog, pair.backend, `${provider} / ${pairText(catalog, pair)}`);
}

/** A pair shown read-only: logo + model, and the sub-account as a badge when
 *  it is one, so two accounts serving the same model read apart without
 *  opening the tooltip (same badge as the ModelPicker's favourites). */
function PairView({ catalog, pair, muted }: { catalog: BackendCatalog; pair: Pair; muted?: boolean }) {
  const account = catalog.backends.find((b) => b.id === pair.backend)?.account?.name;
  return (
    <span className={cn('flex min-w-0 items-center gap-1.5', muted && 'text-muted-foreground')} title={pairTitle(catalog, pair)}>
      <ModelMark catalog={catalog} pair={pair} className="shrink-0" />
      {/* Wraps rather than cut: a column of the Models panel is narrow. */}
      <span className="min-w-0 [overflow-wrap:anywhere]">{pairText(catalog, pair)}</span>
      {account && (
        <span className="max-w-[50%] flex-none truncate rounded bg-muted px-1 py-px text-[9px] font-medium leading-tight text-muted-foreground">
          {account}
        </span>
      )}
    </span>
  );
}

/** A cell's picker: the shared `ModelPickerPopover`. Its "inherit" entry
 *  returns `null`, i.e. no setting for this bloc. A changed cell is tinted:
 *  what the bloc changed reads at a glance. */
function ModelSelect({
  catalog,
  value,
  onChange,
  inheritLabel,
  inheritPair,
  disabled,
  title,
}: {
  catalog: BackendCatalog;
  value: Pair | undefined;
  onChange: (v: Pair | undefined) => void;
  inheritLabel: string;
  /** The pair that will apply if nothing is chosen, when known. */
  inheritPair?: Pair;
  disabled?: boolean;
  title: string;
}) {
  return (
    <ModelPickerPopover
      value={value ?? null}
      onChange={(pick) => onChange(pick ?? undefined)}
      inherit={{ label: inheritLabel }}
      disabled={disabled}
      label={title}
      renderTrigger={(trigger) => (
        <button
          type="button"
          {...trigger}
          title={title}
          data-changed={value ? 'true' : undefined}
          className={cn(
            'flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded px-2 py-1 text-left text-[11.5px] leading-tight transition-colors disabled:cursor-default disabled:opacity-60',
            value ? 'bg-primary/10 font-medium text-primary dark:bg-primary/20' : INSET,
            FOCUS_RING,
          )}
        >
          <span className="flex min-w-0 flex-1">
            {value ? (
              <PairView catalog={catalog} pair={value} />
            ) : inheritPair ? (
              <PairView catalog={catalog} pair={inheritPair} muted />
            ) : (
              <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{inheritLabel}</span>
            )}
          </span>
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      )}
    />
  );
}

/** One step's setting in words, inside a "per step" entry. */
function stepValueText(catalog: BackendCatalog, value: StepDefault): string {
  switch (value.type) {
    case 'pair': return pairText(catalog, value.pair);
    case 'model': return value.model;
    case 'backend': return t('taskForm.seriesPlan.stepBackend', { backend: backendLabel(catalog, value.backend) });
    case 'none': return t('taskForm.seriesPlan.noFallback');
    case 'mixed': return '';
  }
}

/**
 * The inherit entry of a cell the pipeline sets: its words, and the pair to
 * draw when there is one. A fallback the pipeline turns off, a backend alone
 * or steps that differ draw no pair: the project's default would then read as
 * what applies, and it does not.
 */
export function stepInherit(catalog: BackendCatalog, value: StepDefault): { label: string; pair?: Pair } {
  switch (value.type) {
    case 'pair': return { label: t('taskForm.seriesPlan.fromPipeline', { value: pairLabel(value.pair)! }), pair: value.pair };
    case 'model': return { label: t('taskForm.seriesPlan.fromPipeline', { value: value.model }) };
    case 'backend':
      return { label: t('taskForm.seriesPlan.fromPipelineBackend', { backend: backendLabel(catalog, value.backend) }) };
    case 'none': return { label: t('taskForm.seriesPlan.fromPipelineNoFallback') };
    case 'mixed':
      return {
        label: t('taskForm.seriesPlan.fromPipelineMixed', {
          steps: value.steps.map((s) => `${t(`kanbanPipelines.kind.${s.kind}`)}: ${
            s.value ? stepValueText(catalog, s.value) : t('taskForm.seriesPlan.stepUnset')}`).join(', '),
        }),
      };
  }
}

/** The pair a cell shows when nothing is picked: the pipeline's when it sets
 *  one, nothing when it sets something else, the resolved default otherwise. */
function inheritedPair(step: StepDefault | undefined, resolved: string | undefined): Pair | undefined {
  if (step) return step.type === 'pair' ? step.pair : undefined;
  return parsePair(resolved);
}

/** What a cell inherits: the step's setting, else what applies today. */
function inheritOf(
  catalog: BackendCatalog, step: StepDefault | undefined, resolved: string | undefined, column: PresetColumn,
): { label: string; pair?: Pair } {
  if (step) return { ...stepInherit(catalog, step), pair: inheritedPair(step, resolved) };
  if (resolved) return { label: t('taskForm.seriesPlan.current', { value: resolved }), pair: parsePair(resolved) };
  return { label: t(column === 'main' ? 'taskForm.seriesPlan.inheritRole' : 'taskForm.seriesPlan.noFallback') };
}

/** What a cell of `role` inherits in a bloc on `pipeline`: shared by the
 *  Models tab and the crew's tooltips, so both name the same model. */
function cellInherit(
  catalog: BackendCatalog, pipeline: PlanPipelineOption | null, defaults: SeriesPlanDefaults | undefined,
  role: SeriesPlanRole, column: PresetColumn,
): { label: string; pair?: Pair } {
  /** The backend a step model without one rides on: the role's own today. */
  const roleBackend = parsePair(defaults?.[role]?.model)?.backend;
  const step = pipeline ? stepDefault(pipeline, role, column, roleBackend) : undefined;
  return inheritOf(catalog, step, column === 'main' ? defaults?.[role]?.model : defaults?.[role]?.fallback, column);
}

/** What each cell SHOWS: the pick, else the pair it inherits. A preset saves
 *  that, not the picks alone — a column showing the defaults is not empty. */
function shownPicks(
  roles: readonly SeriesPlanRole[],
  picks: BlocPicks,
  inherited: (role: SeriesPlanRole, column: PresetColumn) => Pair | undefined,
): BlocPicks {
  const shown: BlocPicks = {};
  for (const role of roles) {
    for (const column of ['main', 'fallback'] as const) {
      const key = `${role}:${column}`;
      const pair = picks[key] ?? inherited(role, column);
      if (pair) shown[key] = pair;
    }
  }
  return shown;
}

/** Sets or removes (inherit) a selection, without mutating the table. */
function withPick(picks: BlocPicks, key: string, value: Pair | undefined): BlocPicks {
  const next = { ...picks };
  if (value) next[key] = value;
  else delete next[key];
  return next;
}

/** Lays a preset's pairs on a column; a role the preset does not set keeps
 *  its selection. */
function withPairs(picks: BlocPicks, column: PresetColumn, pairs: Partial<Record<SeriesPlanRole, Pair>>): BlocPicks {
  const next = { ...picks };
  for (const [role, pair] of Object.entries(pairs)) {
    if (pair) next[`${role}:${column}`] = pair;
  }
  return next;
}

/** The branch the job ends up in, for a payload older than `target`. */
export function landingTarget(landing: SeriesPlanLanding): string {
  if (landing.target) return landing.target;
  const slash = landing.base_ref.indexOf('/');
  return landing.mode !== 'local' && slash > 0 ? landing.base_ref.slice(slash + 1) : landing.base_ref;
}

/** The repository's branches a job may start from: never its target, which
 *  the daemon refuses. */
export function startableBranches(landing: SeriesPlanLanding): string[] {
  const target = landingTarget(landing);
  const names = (landing.branches ?? []).map((b) => b.name).filter((name) => name !== target);
  // The job under way is offered first, even when the list was cut short.
  return landing.continues ? [landing.branch, ...names.filter((name) => name !== landing.branch)] : names;
}

/** Beyond this many branches, the list gets a search field. */
const BRANCH_SEARCH_FROM = 8;

/** The daemon's verdict on the name in the field. */
export type BranchCheck =
  | { state: 'ok'; branch: string }
  | { state: 'refused'; message: string }
  /** Typed, not judged yet; or the check could not answer (the daemon judges at launch). */
  | { state: 'pending' };

/** A pipeline's branch line: its plan, what the person changed, and the verdict on its branch. */
type BranchState = { plan: Exclude<PipelineBranchPlan, { kind: 'none' }>; override: LandingOverride; changed: boolean; check: BranchCheck };

/** The branch the job under way carries on with: nothing to ask the daemon. */
function carriesOn(landing: SeriesPlanLanding, plan: BranchState['plan'], o: LandingOverride): boolean {
  return plan.kind === 'branch' && plan.first && landing.continues === true && o.kind === 'existing' && o.picked === landing.branch;
}

/**
 * The verdict on a pipeline's branch the card has without asking the daemon,
 * else the branch to ask about. Its default branch was judged when the card
 * opened: the agent's proposal refused, or a name the title could not give,
 * must be changed before the launch.
 */
function knownCheck(landing: SeriesPlanLanding, plan: BranchState['plan'], o: LandingOverride): BranchCheck | SeriesPlanBranch {
  if (o.kind === 'target') return { state: 'ok', branch: '' };
  if (carriesOn(landing, plan, o)) return { state: 'ok', branch: landing.branch };
  if (!branchChanged(landing, plan, o) && plan.kind === 'branch') {
    if (plan.branch.includes('<topic>')) return { state: 'refused', message: t('taskForm.seriesPlan.branch.empty') };
    if (plan.first && plan.branchKind === 'new' && landing.refusal) {
      return { state: 'refused', message: t('apiErrors.plan_branch_refused', { detail: landing.refusal }) };
    }
    return { state: 'ok', branch: plan.branch };
  }
  if (o.kind === 'existing' && o.picked === '') return { state: 'refused', message: t('taskForm.seriesPlan.branch.pickExisting') };
  if (o.kind === 'new' && o.topic.trim() === '') return { state: 'refused', message: t('taskForm.seriesPlan.branch.empty') };
  return overrideBranch(landing, o)!;
}

/** The key a branch's verdict is kept under. */
const checkKey = (branch: SeriesPlanBranch): string => `${branch.kind}:${branch.name}`;

/** Asks the daemon what the name would become; `pending` when it cannot say. */
async function checkBranch(project: string, branch: string, kind: SeriesPlanBranch['kind']): Promise<BranchCheck> {
  try {
    const res = await fetch(`/api/ui/projects/${encodeURIComponent(project)}/integration/branch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ branch, kind }),
    });
    const body: unknown = await res.json().catch(() => null);
    if (res.ok && body && typeof (body as { branch?: unknown }).branch === 'string') {
      return { state: 'ok', branch: (body as { branch: string }).branch };
    }
    if (res.status === 400) return { state: 'refused', message: apiErrorMessage(body, { status: res.status }) };
  } catch { /* offline: the daemon checks the name again at launch */ }
  return { state: 'pending' };
}

/** Two or three exclusive choices side by side, the chosen one filled. */
function Segmented<V extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  testId,
}: {
  label: string;
  value: V;
  options: ReadonlyArray<{ value: V; label: string; title?: string }>;
  onChange: (value: V) => void;
  disabled: boolean;
  testId: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn('flex min-w-0 flex-1 flex-wrap gap-1 rounded p-0.5', INSET)} data-testid={testId}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          disabled={disabled}
          title={o.title}
          onClick={() => onChange(o.value)}
          data-value={o.value}
          className={cn(
            'min-w-0 flex-1 truncate rounded px-2 py-1 text-[11.5px] transition-colors',
            FOCUS_RING,
            o.value === value ? ACTIVE : VEIL_HOVER,
            disabled && 'cursor-default opacity-70',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The repository's branches, newest first, filtered by a search field when long. */
function ExistingBranchList({
  branches,
  picked,
  onPick,
  disabled,
  invalid,
}: {
  branches: string[];
  picked: string;
  onPick: (name: string) => void;
  disabled: boolean;
  invalid: boolean;
}) {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const shown = needle === '' ? branches : branches.filter((name) => name.toLowerCase().includes(needle));
  if (branches.length === 0) {
    return <span className="text-[11.5px] text-muted-foreground" data-testid="plan-branch-none">{t('taskForm.seriesPlan.branch.noBranches')}</span>;
  }
  return (
    <div className={cn('flex min-w-0 flex-1 flex-col gap-1 rounded p-1', INSET, invalid && 'ring-1 ring-inset ring-destructive/60')}>
      {branches.length > BRANCH_SEARCH_FROM && (
        <input
          type="search"
          value={query}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          placeholder={t('taskForm.seriesPlan.branch.search')}
          aria-label={t('taskForm.seriesPlan.branch.search')}
          onChange={(e) => setQuery(e.target.value)}
          className={cn('h-7 w-full rounded px-2 text-[12px] outline-none placeholder:text-muted-foreground/60 [@media_(pointer:coarse)]:text-[16px]', VEIL)}
          data-testid="plan-branch-search"
        />
      )}
      <div role="listbox" aria-label={t('taskForm.seriesPlan.branch.existingList')} className="flex max-h-40 flex-col overflow-y-auto" data-testid="plan-branch-list">
        {shown.map((name) => (
          <button
            key={name}
            type="button"
            role="option"
            aria-selected={name === picked}
            disabled={disabled}
            onClick={() => onPick(name)}
            className={cn(
              'flex min-w-0 items-center gap-1.5 rounded px-2 py-1 text-left text-[12px] transition-colors',
              FOCUS_RING,
              name === picked ? ACTIVE : VEIL_HOVER,
            )}
          >
            <GitBranch aria-hidden className="size-3 shrink-0" />
            <span className="truncate">{name}</span>
          </button>
        ))}
        {shown.length === 0 && (
          <span className="px-2 py-1 text-[11.5px] text-muted-foreground">{t('taskForm.seriesPlan.branch.noMatch')}</span>
        )}
      </div>
    </div>
  );
}

/** What a pipeline does with the branch, with the branch named: the
 *  Integration menu's tooltip. */
function branchLineText(landing: SeriesPlanLanding, state: BranchState): string {
  const target = landingTarget(landing);
  const { plan, override: o } = state;
  if (o.kind === 'target') return t('taskForm.seriesPlan.landing.target', { target });
  const branch = state.check.state === 'ok' && state.check.branch ? state.check.branch : (overrideBranch(landing, o)?.name ?? '');
  if (plan.kind === 'branch' && plan.prDecides) return t('taskForm.seriesPlan.landing.opensPr', { branch, target });
  if (o.finish === 'keep') return t('taskForm.seriesPlan.landing.kept', { branch });
  return landsByPr(landing, plan)
    ? t('taskForm.seriesPlan.landing.pr', { branch, target })
    : t('taskForm.seriesPlan.landing.merged', { branch, target });
}

/** The three ways a pipeline's work reaches the target, as both the editor and
 *  the planner word them. */
type IntegrationChoice = 'target' | 'merge' | 'keep';
const INTEGRATION_CHOICES: readonly IntegrationChoice[] = ['target', 'merge', 'keep'];

function integrationChoice(o: LandingOverride): IntegrationChoice {
  return o.kind === 'target' ? 'target' : o.finish;
}

/** A choice in one line: the Integration menu at rest, and its card's title. */
function integrationSentence(choice: IntegrationChoice, target: string): string {
  return t(`taskForm.seriesPlan.integration.choice.${choice}`, { target });
}

/** What a pipeline's integration lets the person pick: the target only where
 *  the pipeline works there already (the answer cannot take a branch pipeline
 *  off its branch), no other end than its pull request where `open_pr` decides. */
function integrationBlocked(plan: BranchState['plan'], choice: IntegrationChoice): string | null {
  if (choice === 'target' && plan.kind !== 'target') return t('taskForm.seriesPlan.integration.unavailable.target');
  if (choice === 'keep' && plan.kind === 'branch' && plan.prDecides) return t('taskForm.seriesPlan.integration.unavailable.keep');
  return null;
}

/** A choice's line of explanation, for the way this pipeline lands. */
function integrationExplain(landing: SeriesPlanLanding, plan: BranchState['plan'], choice: IntegrationChoice): string {
  const target = landingTarget(landing);
  if (choice !== 'merge') return t(`taskForm.seriesPlan.integration.explain.${choice}`, { target });
  if (plan.kind === 'branch' && plan.prDecides) return t('taskForm.seriesPlan.integration.explain.mergeStep');
  return landsByPr(landing, plan)
    ? t('taskForm.seriesPlan.integration.explain.mergePr', { target })
    : t('taskForm.seriesPlan.integration.explain.merge', { target });
}

/** The override a picked choice gives: onto a branch from the target keeps
 *  the name the job would get; the issues box only stays with a merge. */
function withIntegration(o: LandingOverride, choice: IntegrationChoice): LandingOverride {
  if (choice === 'target') return { ...o, kind: 'target', resolves: false };
  return { ...o, kind: o.kind === 'target' ? 'new' : o.kind, finish: choice, resolves: choice === 'merge' && o.resolves };
}

/**
 * A Kanban bloc's Integration panel: how its pipeline's work reaches the
 * target, overridden for this series. The three choices as cards, the
 * pipeline's own marked; the branch (a new one, named; or one the repository
 * has, picked) only when the work goes on one. The change applies to every
 * bloc of the same pipeline. A new name takes the project's prefix, which is
 * not typed; the daemon judges every name (`POST …/integration/branch`), so the
 * panel never accepts one the plan's answer would refuse.
 */
function IntegrationPanel({
  bloc, landing, state, onReset, onChange, sharedWith, disabled,
}: {
  bloc: string;
  landing: SeriesPlanLanding;
  state: BranchState;
  onReset: () => void;
  onChange: (next: LandingOverride) => void;
  /** The first bloc on the same pipeline, when it is not this one. */
  sharedWith: string | null;
  disabled: boolean;
}) {
  const resolvesId = useId();
  const { plan, override: o, check, changed } = state;
  const refused = check.state === 'refused';
  const target = landingTarget(landing);
  const typed = overrideBranch(landing, o);
  const prDecides = plan.kind === 'branch' && plan.prDecides;
  const offersResolves = o.kind !== 'target' && landsByPr(landing, plan) && o.finish === 'merge';
  const own = integrationChoice(defaultOverride(landing, plan));
  const chosen = integrationChoice(o);
  const set = (patch: Partial<LandingOverride>) => onChange({ ...o, ...patch });
  return (
    <div className="flex flex-col gap-2.5" data-testid="bloc-branch-panel">
      <div
        role="radiogroup"
        aria-label={t('taskForm.seriesPlan.integration.choiceLabel', { bloc })}
        className="grid grid-cols-1 gap-2 min-[700px]:grid-cols-3"
        data-testid="plan-integration"
      >
        {INTEGRATION_CHOICES.map((choice) => {
          const blocked = integrationBlocked(plan, choice);
          const on = choice === chosen;
          return (
            <button
              key={choice}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={disabled || blocked !== null}
              onClick={() => onChange(withIntegration(o, choice))}
              data-value={choice}
              className={cn(
                'flex min-w-0 flex-col gap-0.5 rounded-md px-2.5 py-2 text-left transition-colors disabled:cursor-default',
                FOCUS_RING,
                on ? 'bg-primary/10 ring-1 ring-inset ring-primary/60 dark:bg-primary/20' : cn(VEIL, VEIL_HOVER),
                blocked !== null && 'opacity-55',
              )}
            >
              <span className="text-[12.5px] font-medium leading-snug">
                {integrationSentence(choice, target)}
                {choice === own && (
                  <span className="font-normal text-muted-foreground" data-testid="plan-integration-own">
                    {' · '}{t('taskForm.seriesPlan.integration.own')}
                  </span>
                )}
              </span>
              <span className="text-[11.5px] leading-snug text-muted-foreground">
                {blocked ?? integrationExplain(landing, plan, choice)}
              </span>
            </button>
          );
        })}
      </div>
      {o.kind !== 'target' && (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-start gap-2">
            <span className="pt-1.5 text-[11.5px] text-muted-foreground">{t('taskForm.seriesPlan.branch.label')}</span>
            <div className="w-[180px] shrink-0">
              <Segmented
                label={t('taskForm.seriesPlan.branch.kindLabel')}
                value={o.kind}
                options={[
                  { value: 'new', label: t('taskForm.seriesPlan.branch.kindNew') },
                  { value: 'existing', label: t('taskForm.seriesPlan.branch.kindExisting') },
                ]}
                onChange={(kind) => set({ kind })}
                disabled={disabled}
                testId="plan-branch-kind"
              />
            </div>
            <div className="flex min-w-[200px] flex-1">
              {o.kind === 'existing' ? (
                <ExistingBranchList
                  branches={startableBranches(landing)}
                  picked={o.picked}
                  onPick={(picked) => set({ picked })}
                  disabled={disabled}
                  invalid={refused}
                />
              ) : (
                <div className={cn('flex h-8 min-w-0 flex-1 items-center rounded px-2 text-[12px]', VEIL, refused && 'ring-1 ring-inset ring-destructive/60')}>
                  <span className="shrink-0 text-muted-foreground" data-testid="plan-branch-prefix">{landing.prefix}</span>
                  <input
                    aria-label={t('taskForm.seriesPlan.landing.nameOf', { bloc })}
                    value={o.topic}
                    disabled={disabled}
                    spellCheck={false}
                    autoComplete="off"
                    aria-invalid={refused}
                    onChange={(e) => set({ topic: e.target.value })}
                    className="min-w-0 flex-1 bg-transparent outline-none disabled:opacity-70 [@media_(pointer:coarse)]:text-[16px]"
                    data-testid="plan-branch-input"
                  />
                </div>
              )}
            </div>
          </div>
          {check.state === 'refused' ? (
            <span role="alert" className="text-[10.5px] text-destructive" data-testid="plan-branch-error">{check.message}</span>
          ) : o.kind === 'new' && check.state === 'ok' && typed && check.branch !== typed.name ? (
            <span className="text-[10.5px] text-muted-foreground">
              {t('taskForm.seriesPlan.branch.createdAs', { branch: check.branch })}
            </span>
          ) : carriesOn(landing, plan, o) ? (
            <span className="text-[10.5px] text-muted-foreground" data-testid="plan-branch-continues">{t('taskForm.seriesPlan.branch.continues')}</span>
          ) : null}
          {offersResolves && (
            <div className="flex items-center gap-2 pt-0.5" title={t('taskForm.seriesPlan.branch.resolvesIssuesHint')}>
              <input
                id={resolvesId}
                type="checkbox"
                checked={o.resolves}
                disabled={disabled}
                onChange={(e) => set({ resolves: e.target.checked })}
                className="size-3.5 shrink-0 accent-primary"
                data-testid="plan-resolves-issues"
              />
              <label htmlFor={resolvesId} className="text-[12px]">{t('taskForm.seriesPlan.branch.resolvesIssues')}</label>
            </div>
          )}
        </div>
      )}
      <p className="m-0 text-[11px] leading-snug text-muted-foreground" data-testid="bloc-branch-hint">
        {prDecides && `${t('taskForm.seriesPlan.landing.prDecides')} `}
        {sharedWith ? t('taskForm.seriesPlan.landing.shared', { bloc: sharedWith }) : t('taskForm.seriesPlan.landing.applies')}
        {changed && (
          <>
            {' '}{t('taskForm.seriesPlan.integration.changed')}{' '}
            <button
              type="button"
              disabled={disabled}
              onClick={onReset}
              className={cn('rounded font-medium text-foreground underline-offset-2 hover:underline', FOCUS_RING)}
              data-testid="bloc-branch-reset"
            >
              {t('taskForm.seriesPlan.integration.back')}
            </button>
          </>
        )}
      </p>
    </div>
  );
}

/** Why a pipeline cannot run in the job's project, in plain words. */
function reasonText(u: PipelineUnavailable): string {
  const { key, vars } = unavailableText(u);
  return t(key, vars);
}

/** The pipeline a bloc's menu names, as the card resolves it. */
type BlocPipeline = {
  /** The pipeline it follows: the one named, else `full` when that one is
   *  gone or cannot run here. */
  option: PlanPipelineOption | null;
  /** The id named that the list no longer has, or that cannot run here. */
  missing: string | null;
  /** Its reason when it cannot run here. */
  reason: string | null;
  /** Named before the list is read: the launch waits for it. */
  unresolved: boolean;
};

/** What the launch button says: the tasks sent to the Kanban and the
 *  missions opened, counted apart; a bloc done in this mission is not in it. */
function launchText(tasks: number, missions: number, here: number): string {
  const parts = [
    ...(tasks > 0 ? [t('taskForm.seriesPlan.blocs.launchTasks', { count: tasks })] : []),
    ...(missions > 0 ? [t('taskForm.seriesPlan.blocs.launchMissions', { count: missions })] : []),
  ];
  if (parts.length === 2) return t('taskForm.seriesPlan.blocs.launchBoth', { tasks: parts[0]!, missions: parts[1]! });
  if (parts.length === 1) return t('taskForm.seriesPlan.blocs.launch', { what: parts[0]! });
  return here > 0 ? t('taskForm.seriesPlan.blocs.launchHere') : t('taskForm.seriesPlan.blocs.nothing');
}

/** Cancel, then "Launch N tasks and M missions", at the right, under the
 *  blocs: the button's own count says what leaves. */
function LaunchBar({
  tasks, missions, here, canLaunch, onLaunch, onCancel, busy,
}: {
  tasks: number;
  missions: number;
  /** Blocs done in this mission: not counted as leaving. */
  here: number;
  canLaunch: boolean;
  onLaunch: () => void;
  onCancel: () => void;
  busy: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2" data-testid="plan-launch-bar">
      <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel} className={cn('h-7 gap-1.5', VEIL, VEIL_HOVER)}>
        {t('taskForm.cancel')}
      </Button>
      <Button size="sm" disabled={!canLaunch} onClick={onLaunch} className="h-7 gap-1.5" data-testid="plan-launch">
        {launchText(tasks, missions, here)}
      </Button>
    </div>
  );
}

/** The last thing on the card: the message to the pilot, labelled, with a
 *  "Reply" button inside it that sends it and the held blocs' notes back
 *  without launching anything. Launch sends it with the plan. */
function PilotMessage({
  note, onNote, canReply, onReply, disabled,
}: {
  note: string;
  onNote: (note: string) => void;
  /** The message or a held bloc's note holds text: it can go back alone. */
  canReply: boolean;
  onReply: () => void;
  disabled: boolean;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1" data-testid="plan-message">
      <label htmlFor={id} className="px-0.5 text-[11.5px] font-medium text-muted-foreground">
        {t('taskForm.seriesPlan.noteLabel')}
      </label>
      <div className="relative">
        <textarea
          id={id}
          value={note}
          disabled={disabled}
          onChange={(e) => onNote(e.target.value)}
          placeholder={t('taskForm.seriesPlan.notePlaceholder')}
          className={cn(
            'block min-h-[64px] w-full resize-y rounded-md px-2.5 pb-9 pt-1.5 text-[12.5px] leading-snug transition-colors [@media_(pointer:coarse)]:text-[16px]',
            'placeholder:text-muted-foreground/60 focus-visible:bg-foreground/[0.06] dark:focus-visible:bg-foreground/[0.10] disabled:opacity-70',
            VEIL,
            FOCUS_RING,
          )}
        />
        <Button
          size="sm"
          variant="ghost"
          disabled={!canReply}
          onClick={onReply}
          title={t('taskForm.seriesPlan.blocs.replyHint')}
          className={cn('absolute bottom-1.5 right-1.5 h-6 gap-1 px-2 text-[11.5px]', VEIL, VEIL_HOVER)}
          data-testid="plan-answer"
        >
          {t('taskForm.seriesPlan.blocs.reply')}
        </Button>
      </div>
    </div>
  );
}

/** A bloc's Models tab: its presets, the roles of its pipeline as columns
 *  with a Model and a Fallback row, and its reset. */
function BlocModels({
  bloc, choice, rows, pipeline, picks, changed, onReset, onPick, onPairs, onPipeline, presetPipelines, defaults, catalog, disabled,
}: {
  bloc: string;
  /** How many cells the person changed for this bloc. */
  changed: number;
  onReset: () => void;
  choice: BlocChoice;
  rows: readonly SeriesPlanRole[];
  pipeline: PlanPipelineOption | null;
  picks: BlocPicks;
  onPick: (key: string, value: Pair | undefined) => void;
  onPairs: (column: PresetColumn, pairs: Partial<Record<SeriesPlanRole, Pair>>) => void;
  /** A preset that names a pipeline moves the bloc to it. */
  onPipeline: (id: string) => void;
  presetPipelines?: PresetPipelines;
  defaults: SeriesPlanDefaults | undefined;
  catalog: BackendCatalog;
  disabled: boolean;
}) {
  const mission = choice === BLOC_NEW_MISSION;
  // A new mission takes a model only: its fallback is the series pilot's.
  const columns: Record<PresetColumn, readonly SeriesPlanRole[]> = { main: rows, fallback: mission ? [] : rows };
  const cell = (role: SeriesPlanRole, column: PresetColumn) => cellInherit(catalog, pipeline, defaults, role, column);
  // A person's step has no model: its column says so.
  const people = (pipeline?.steps ?? []).filter((s) => s.kind === 'human');
  const shownColumns: PresetColumn[] = mission ? ['main'] : ['main', 'fallback'];
  const rowLabel = (column: PresetColumn) => (
    <div className="flex min-w-0 items-center gap-1 pr-1" data-bloc-column={column}>
      <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {t(column === 'main' ? 'taskForm.seriesPlan.model' : 'taskForm.seriesPlan.fallback')}
      </span>
      {columns[column].length > 0 && (
        <PresetSaveButton
          catalog={catalog}
          column={column}
          roles={columns[column]}
          picks={shownPicks(columns[column], picks, (role, col) => cell(role, col).pair)}
          pipeline={pipeline ? { id: pipeline.id, name: pipelineName(pipeline) } : undefined}
          disabled={disabled}
        />
      )}
    </div>
  );
  return (
    <div className="flex flex-col gap-2.5" data-testid="bloc-models-panel">
      <PlanPresetBar
        catalog={catalog}
        roles={columns}
        onApply={(column, pairs, presetPipeline) => {
          if (presetPipeline !== undefined && presetPipeline !== choice) onPipeline(presetPipeline);
          onPairs(column, pairs);
        }}
        pipelines={presetPipelines}
        disabled={disabled}
      />
      {/* The roles as columns, one row per model kind: a column per step reads
          down, and each cell keeps the card's width for the model's name. */}
      <div className="overflow-x-auto">
        <div
          className="grid min-w-fit items-center gap-x-2 gap-y-1.5"
          style={{ gridTemplateColumns: `auto repeat(${rows.length + people.length}, minmax(110px, 1fr))` }}
          data-testid="bloc-models-grid"
        >
          <span />
          {rows.map((role) => (
            <span key={role} className="truncate px-0.5 text-[11.5px] font-semibold" data-bloc-row={role}>{t(ROLE_LABEL[role])}</span>
          ))}
          {people.map((step) => (
            <span key={step.id} className="truncate px-0.5 text-[11.5px] font-semibold">{t('kanbanPipelines.kind.human')}</span>
          ))}
          {shownColumns.map((column) => (
            <Fragment key={column}>
              {rowLabel(column)}
              {rows.map((role) => {
                const inherit = cell(role, column);
                return (
                  <ModelSelect
                    key={role}
                    catalog={catalog}
                    value={picks[`${role}:${column}`]}
                    onChange={(v) => onPick(`${role}:${column}`, v)}
                    inheritLabel={inherit.label}
                    inheritPair={inherit.pair}
                    disabled={disabled}
                    title={t(column === 'main' ? 'taskForm.seriesPlan.blocs.models.cellMain' : 'taskForm.seriesPlan.blocs.models.cellFallback',
                      { bloc, role: t(ROLE_LABEL[role]) })}
                  />
                );
              })}
              {people.map((step) => (
                <span key={step.id} className="px-0.5 text-[11.5px] text-muted-foreground" data-bloc-person>
                  {column === 'main' ? t('taskForm.seriesPlan.blocs.models.person') : ''}
                </span>
              ))}
            </Fragment>
          ))}
        </div>
      </div>
      {changed > 0 && (
        <p className="m-0 text-[11px] leading-snug text-muted-foreground">
          {t('taskForm.seriesPlan.blocs.models.changedNotice')}{' '}
          <button
            type="button"
            disabled={disabled}
            onClick={onReset}
            className={cn('rounded font-medium text-foreground underline-offset-2 hover:underline', FOCUS_RING)}
            data-testid="bloc-models-reset"
          >
            {t('taskForm.seriesPlan.blocs.models.reset')}
          </button>
        </p>
      )}
    </div>
  );
}

/** The Pipeline menu's label, above its field. */
function MenuLabel({ id, children }: { id: string; children: string }) {
  return <span id={id} className="px-0.5 text-[11px] font-semibold text-muted-foreground">{children}</span>;
}

/** One entry of the Pipeline menu; `reason`: why it cannot run here (disabled). */
type MenuOption = { value: BlocChoice; label: string; reason: string | null };

/**
 * The menu of a bloc, labelled "Pipeline": the dropdown of the Pipelines page
 * (a bordered field with its chevron, a list in the app's surface), in the
 * three kinds of destination the spec names. A pipeline that cannot run in the
 * project stays listed, disabled, with its reason.
 */
function PipelineMenu({
  bloc, value, pipelines, onChange, disabled,
}: {
  bloc: string;
  value: BlocChoice;
  pipelines: readonly PlanPipelineOption[];
  onChange: (choice: BlocChoice) => void;
  disabled: boolean;
}) {
  const labelId = useId();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const groups: Array<{ key: string; label: string; options: MenuOption[] }> = [
    {
      key: 'kanban',
      label: t('taskForm.seriesPlan.blocs.groupKanban'),
      options: pipelines.map((o) => ({ value: o.id, label: pipelineName(o), reason: o.unavailable ? reasonText(o.unavailable) : null })),
    },
    {
      key: 'sequence',
      label: t('taskForm.seriesPlan.blocs.groupSequence'),
      options: [
        { value: BLOC_HERE, label: t('taskForm.seriesPlan.blocs.here'), reason: null },
        { value: BLOC_NEW_MISSION, label: t('taskForm.seriesPlan.blocs.newMission'), reason: null },
      ],
    },
    { key: 'wait', label: t('taskForm.seriesPlan.blocs.groupWait'), options: [{ value: BLOC_WAIT, label: t('taskForm.seriesPlan.blocs.wait'), reason: null }] },
  ];
  const current = groups.flatMap((g) => g.options).find((o) => o.value === value);
  const menuLabel = t('taskForm.seriesPlan.blocs.destinationOf', { bloc });
  return (
    // A bounded width that shrinks on a narrow card: the Customise button sits right after it.
    <div className="flex min-w-0 flex-[0_1_360px] flex-col gap-1" data-testid="bloc-pipeline">
      <MenuLabel id={labelId}>{t('taskForm.seriesPlan.blocs.destination')}</MenuLabel>
      <button
        ref={anchor}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={menuLabel}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          INSPECTOR_FIELD,
          'flex w-full items-center gap-2 px-2.5 text-left font-medium disabled:cursor-default disabled:opacity-70',
          FOCUS_RING,
          open && 'border-primary/60',
          value === BLOC_WAIT && WAIT_TINT,
        )}
        data-testid="bloc-destination"
        value={value}
      >
        <span className="min-w-0 flex-1 truncate">{current?.label ?? value}</span>
        <ChevronDown aria-hidden className={cn('size-3.5 flex-none text-muted-foreground transition-transform', open && 'rotate-180')} />
      </button>
      <AnchoredPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchor}
        align="start"
        width={Math.max(260, anchor.current?.offsetWidth ?? 0)}
        label={menuLabel}
      >
        <div role="listbox" aria-label={menuLabel} className="flex max-h-[50vh] flex-col overflow-y-auto p-1.5" data-testid="bloc-destination-list">
          {groups.map((group) => (
            <div key={group.key} role="group" aria-label={group.label} data-group={group.key} className="flex flex-col gap-0.5">
              <span aria-hidden className="px-2 pb-0.5 pt-1.5 text-[11px] font-semibold text-muted-foreground">{group.label}</span>
              {group.options.map((o) => {
                const selected = o.value === value;
                return (
                  <button
                    key={o.value}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    disabled={o.reason !== null}
                    onClick={() => { onChange(o.value); setOpen(false); }}
                    data-pipeline-option={o.value}
                    className={cn(
                      'flex w-full flex-col rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-muted disabled:cursor-default disabled:hover:bg-transparent',
                      selected && 'bg-primary/10 font-medium text-primary dark:bg-primary/20',
                    )}
                  >
                    <span className={cn('min-w-0', o.reason !== null && 'text-muted-foreground')}>{o.label}</span>
                    {o.reason !== null && <span className="text-[11.5px] leading-snug text-muted-foreground" data-option-reason>{o.reason}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </AnchoredPopover>
    </div>
  );
}

/** The tab a bloc's Customise panel shows; the panel is closed when none. */
type BlocPanel = 'models' | 'integration';

/** The accent dot of a change made for this series. */
function ChangeDot() {
  return <span aria-hidden className="size-1.5 flex-none rounded-full bg-primary" data-testid="bloc-change-dot" />;
}

/** The button beside the Pipeline menu that opens the bloc's Customise panel:
 *  "Customised" with a dot when the bloc carries a change, "Close" while open. */
function CustomiseButton({
  bloc, open, changed, title, onToggle, panelId,
}: {
  bloc: string;
  open: boolean;
  changed: boolean;
  title: string;
  onToggle: () => void;
  panelId: string;
}) {
  const label = t(open ? 'taskForm.seriesPlan.customise.close'
    : changed ? 'taskForm.seriesPlan.customise.changed' : 'taskForm.seriesPlan.customise.open');
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      aria-label={t('taskForm.seriesPlan.customise.named', { action: label, bloc })}
      title={title}
      onClick={onToggle}
      className={cn(
        // At the far right of the row: the crew sits between it and the menu.
        'ml-auto flex h-8 flex-none items-center gap-1.5 rounded-md px-3 text-[12.5px] font-semibold transition-colors',
        FOCUS_RING,
        open ? 'bg-primary/10 text-primary dark:bg-primary/20' : cn(INSET, 'hover:bg-background/70 dark:hover:bg-foreground/[0.14]'),
      )}
      data-testid="bloc-customise"
      data-changed={changed ? 'true' : undefined}
    >
      {changed && !open && <ChangeDot />}
      {label}
    </button>
  );
}

/** One tab of a Customise panel. */
type CustomiseTab = { key: BlocPanel; label: string; changed: boolean; title?: string; branch?: string };

/** The Customise panel's tabs: a real tablist, arrows and Home/End move along it. */
function CustomiseTabs({
  bloc, tabs, active, onTab, idOf, panelId,
}: {
  bloc: string;
  tabs: readonly CustomiseTab[];
  active: BlocPanel;
  onTab: (tab: BlocPanel) => void;
  idOf: (tab: BlocPanel) => string;
  panelId: string;
}) {
  const move = (from: number, key: string) => {
    const last = tabs.length - 1;
    const to = key === 'ArrowRight' ? (from === last ? 0 : from + 1)
      : key === 'ArrowLeft' ? (from === 0 ? last : from - 1)
        : key === 'Home' ? 0 : key === 'End' ? last : null;
    if (to === null) return false;
    const next = tabs[to]!.key;
    onTab(next);
    document.getElementById(idOf(next))?.focus();
    return true;
  };
  return (
    <div
      role="tablist"
      aria-label={t('taskForm.seriesPlan.customise.tabsOf', { bloc })}
      className={cn('flex w-fit max-w-full gap-0.5 rounded-md p-0.5', VEIL)}
      data-testid="bloc-customise-tabs"
    >
      {tabs.map((tab, i) => {
        const on = tab.key === active;
        return (
          <button
            key={tab.key}
            id={idOf(tab.key)}
            type="button"
            role="tab"
            aria-selected={on}
            aria-controls={on ? panelId : undefined}
            tabIndex={on ? 0 : -1}
            title={tab.title}
            onClick={() => onTab(tab.key)}
            onKeyDown={(e) => { if (move(i, e.key)) e.preventDefault(); }}
            className={cn(
              'flex items-center gap-1.5 rounded px-3 py-1 text-[12px] transition-colors',
              FOCUS_RING,
              on ? 'bg-background font-semibold text-foreground dark:bg-foreground/[0.14]' : cn('text-muted-foreground', VEIL_HOVER),
            )}
            data-tab={tab.key}
            data-changed={tab.changed ? 'true' : undefined}
            data-branch={tab.branch}
          >
            {tab.label}
            {tab.changed && (
              <>
                <ChangeDot />
                <span className="sr-only">{t('taskForm.seriesPlan.customise.tabChanged')}</span>
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** A Kanban bloc's Integration tab, as the card computes it. */
type BlocIntegration = {
  text: string;
  /** The branch named, as a tooltip. */
  title?: string;
  changed: boolean;
  /** A branch to fix: the panel opens on it. */
  refused: boolean;
  /** The pipeline asks for a pull request the project cannot open yet. */
  prRefusal?: string;
  /** `none`: the pipeline touches no repository. */
  branch: 'none' | 'target' | 'pr-step' | 'branch';
  /** Null when there is nothing to choose: the tab only says `text`. */
  panel: (() => ReactNode) | null;
};

/** The Customise button's tooltip: what the bloc changed for this series, else what it opens. */
function customiseTitle(changed: number, integration: BlocIntegration | null, tabs: readonly BlocPanel[], mission: boolean): string {
  const what = [
    ...(changed > 0 ? [t('taskForm.seriesPlan.customise.changedModels', { count: changed })] : []),
    ...(integration?.changed ? [t('taskForm.seriesPlan.customise.changedIntegration', { integration: integration.title ?? integration.text })] : []),
  ];
  if (what.length === 2) return t('taskForm.seriesPlan.customise.changedTitle', { what: t('taskForm.seriesPlan.customise.both', { first: what[0]!, second: what[1]! }) });
  if (what.length === 1) return t('taskForm.seriesPlan.customise.changedTitle', { what: what[0]! });
  if (mission) return t('taskForm.seriesPlan.customise.title.mission');
  if (tabs.length === 2) return t('taskForm.seriesPlan.customise.title.both');
  return t(tabs[0] === 'integration' ? 'taskForm.seriesPlan.customise.title.integration' : 'taskForm.seriesPlan.customise.title.models');
}

/** The one line under the Pipeline menu of a bloc that goes to no pipeline. */
function sequenceHint(choice: BlocChoice): string | null {
  if (choice === BLOC_HERE) return t('taskForm.seriesPlan.blocs.hint.here');
  if (choice === BLOC_NEW_MISSION) return t('taskForm.seriesPlan.blocs.hint.newMission');
  if (choice === BLOC_WAIT) return t('taskForm.seriesPlan.blocs.hint.wait');
  return null;
}

/** One face of a bloc's crew, as the card draws it: its tooltip lines name
 *  the step(s) it runs and the model each runs with. */
export type CrewFace = { key: string; name: string; lines: string[]; changed: boolean; face: ReactNode };

/** Past this many faces, the last ones fold into a `+N`: a narrow card keeps
 *  the Customise button on the row. */
const CREW_SHOWN = 4;

/** The tooltip of a face: the name, then one line per step. */
const CREW_TIP = 'max-w-72 rounded-md bg-popover px-2.5 py-1.5 text-[11.5px] leading-snug text-popover-foreground shadow-elev-2';

function CrewTip({ label, name, lines, children }: { label: string; name: string; lines: readonly string[]; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="img" tabIndex={0} aria-label={label} className={cn('block rounded-full', FOCUS_RING)}>{children}</span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6} className={CREW_TIP}>
        <span className="block font-semibold">{name}</span>
        {lines.map((line) => <span key={line} className="block text-muted-foreground">{line}</span>)}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * The agents (and people) who will run a bloc's pipeline, as overlapping
 * faces between the Pipeline menu and the Customise button. Read-only; each
 * face is reachable by keyboard and named for a screen reader with what its
 * tooltip says. A face whose model a change for this series touches wears the
 * accent ring, the signal of the Customised dot. A project's default
 * pipeline shows its crew the same way (`project-default-pipeline-setting.tsx`).
 */
export function CrewStack({ bloc, faces }: { bloc: string; faces: readonly CrewFace[] }) {
  if (faces.length === 0) return null;
  const folds = faces.length > CREW_SHOWN;
  const shown = folds ? faces.slice(0, CREW_SHOWN - 1) : faces;
  const hidden = folds ? faces.slice(CREW_SHOWN - 1) : [];
  const ring = (changed: boolean) => cn('rounded-full ring-2', changed ? 'ring-primary' : 'ring-transparent');
  const more = t('taskForm.seriesPlan.crew.more', { count: hidden.length });
  const moreLabel = t('taskForm.seriesPlan.crew.moreLabel', { count: hidden.length, names: hidden.map((f) => f.name).join(', ') });
  return (
    <TooltipProvider delayDuration={200} skipDelayDuration={200}>
      <ul
        aria-label={t('taskForm.seriesPlan.crew.label', { bloc })}
        className="m-0 flex h-8 flex-none list-none items-center p-0 pl-0.5"
        data-testid="bloc-crew"
      >
        {shown.map((f) => (
          <li key={f.key} className="-ml-2 first:ml-0 hover:z-10 focus-within:z-10 max-[520px]:-ml-3 max-[520px]:first:ml-0" data-crew-member={f.key} data-changed={f.changed ? 'true' : undefined}>
            <CrewTip label={[f.name, ...f.lines].join('. ')} name={f.name} lines={f.lines}>
              <span className={cn('block', ring(f.changed))}>{f.face}</span>
            </CrewTip>
          </li>
        ))}
        {hidden.length > 0 && (
          <li className="-ml-2 max-[520px]:-ml-3" data-crew-more={hidden.length} data-changed={hidden.some((f) => f.changed) ? 'true' : undefined}>
            <CrewTip label={moreLabel} name={more} lines={hidden.map((f) => f.name)}>
              <span className={cn('grid size-6 place-items-center bg-muted text-[10px] font-semibold text-muted-foreground', ring(hidden.some((f) => f.changed)))}>
                {more}
              </span>
            </CrewTip>
          </li>
        )}
      </ul>
    </TooltipProvider>
  );
}

/** A step's name in a tooltip: its kind for the built-in kinds, else its id
 *  (a step made from a template has the generic kind of its task). */
function crewStepLabel(ref: CrewStepRef): string {
  if (ref.kind === 'mission') return t('taskForm.seriesPlan.crew.pilot');
  const key = `kanbanPipelines.kind.${ref.kind}`;
  return ['code', 'review', 'merge', 'doc', 'human'].includes(ref.kind) && hasKey(key) ? t(key) : ref.step;
}

/**
 * The faces of a bloc's crew: each member's name, a line per step with the
 * model it runs with (the bloc's pick, else what the Models tab inherits),
 * and whether a change for this series touches it. `model` null: the lines
 * name the steps only (no series, no model picked yet).
 */
export function crewFaces(
  members: readonly CrewMember[],
  identityOf: (name: string) => AgentIdentity,
  model: (role: SeriesPlanRole) => string | null,
  changedRole: (role: SeriesPlanRole) => boolean,
): CrewFace[] {
  return members.map((m) => {
    const changed = memberRoles(m).some(changedRole);
    const lines = m.steps.map((s) => {
      if (m.type === 'person') return t('taskForm.seriesPlan.crew.personStep', { step: crewStepLabel(s) });
      const runs = s.role ? model(s.role) : null;
      const line = runs ? t('taskForm.seriesPlan.crew.step', { step: crewStepLabel(s), model: runs }) : crewStepLabel(s);
      return s.shared > 1 ? t('taskForm.seriesPlan.crew.shared', { line, count: s.shared }) : line;
    });
    if (changed) lines.push(t('taskForm.seriesPlan.crew.changed'));
    if (m.type === 'person') {
      const name = m.person.you ? t('taskForm.seriesPlan.crew.you') : m.person.name ?? t('taskForm.seriesPlan.crew.someone');
      return {
        key: m.key, name, lines, changed,
        face: <UserAvatar user={{ name, email: '', avatar_url: m.person.avatar_url }} className="size-6" />,
      };
    }
    const identity = identityOf(m.name);
    return {
      key: `agent:${m.name}`, name: identity.label, lines, changed,
      face: <AgentAvatar identity={identity} size="sm" roleBadge={false} live={false} />,
    };
  });
}

/** One bloc, stacked: its name, why and parts on top; below, on the other
 *  surface, its Pipeline menu with the Customise button beside it, and the
 *  Customise panel (tabs Models and Integration) open under that row. */
function BlocCard({
  bloc, choice, onChoice, pipelines, resolved, notFound, projectDefault, rows, changed, open, onOpen, note, onNote, models, integration, crew, disabled,
}: {
  /** It opened on the project's default pipeline, and the person kept it. */
  projectDefault: boolean;
  bloc: PlanBloc;
  /** Who will run the bloc: none for a bloc done here or held back. */
  crew: readonly CrewFace[];
  choice: BlocChoice;
  /** The pipeline the pilot proposed that was not found, and the name of what
   *  the bloc follows instead; null once the person picked something else. */
  notFound: { id: string; fallback: string } | null;
  onChoice: (choice: BlocChoice) => void;
  pipelines: readonly PlanPipelineOption[];
  resolved: BlocPipeline;
  rows: readonly SeriesPlanRole[];
  changed: number;
  open: BlocPanel | null;
  onOpen: (panel: BlocPanel | null) => void;
  note: string;
  onNote: (note: string) => void;
  models: () => ReactNode;
  /** What its pipeline does with the work; only for a bloc on the Kanban of a job with a project. */
  integration: BlocIntegration | null;
  disabled: boolean;
}) {
  const panelId = useId();
  const waits = choice === BLOC_WAIT;
  const mission = choice === BLOC_NEW_MISSION;
  // A pipeline gone or unavailable: the menu shows the `full` it falls back to.
  const shown = resolved.missing ? DEFAULT_PLAN_PIPELINE : choice;
  const offersModels = blocCarriesModels(bloc.name, choice) && (mission || rows.length > 0);
  const hint = sequenceHint(choice);
  // A name to fix opens the Integration panel: folded, the error would stay unseen.
  const refused = integration?.refused === true;
  useEffect(() => {
    if (refused && open !== 'integration') onOpen('integration');
    // Only a new refusal opens it: the person may fold it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refused]);
  const tabs: CustomiseTab[] = [
    ...(offersModels ? [{ key: 'models' as const, label: t('taskForm.seriesPlan.blocs.models.title'), changed: changed > 0 }] : []),
    ...(integration ? [{
      key: 'integration' as const, label: t('taskForm.seriesPlan.integration.label'), changed: integration.changed,
      title: integration.title, branch: integration.branch,
    }] : []),
  ];
  const keys = tabs.map((tab) => tab.key);
  const customised = tabs.some((tab) => tab.changed);
  // The tab shown: the one asked for, else the first this bloc has.
  const active = open === null || keys.length === 0 ? null : keys.includes(open) ? open : keys[0]!;
  // Open on the change, the integration first; otherwise on Models.
  const firstTab = (): BlocPanel => integration?.changed ? 'integration' : keys[0]!;
  const tabId = (tab: BlocPanel) => `${panelId}-${tab}`;
  const content = active === 'models' ? models()
    : active === 'integration' && integration
      ? integration.panel?.() ?? <p className="m-0 text-[12px] text-muted-foreground" data-testid="bloc-integration-none">{integration.text}</p>
      : null;
  const line = waits
    ? (bloc.missing ? { text: t('taskForm.seriesPlan.blocs.missing', { missing: bloc.missing }), warn: true } : bloc.reason ? { text: bloc.reason, warn: false } : null)
    : bloc.held && !bloc.reason ? { text: t('taskForm.seriesPlan.blocs.sentAnyway'), warn: false }
      : bloc.reason ? { text: bloc.reason, warn: false } : null;
  return (
    <section
      className="flex flex-col overflow-hidden rounded-lg"
      data-testid="plan-bloc"
      data-bloc={bloc.name}
      data-state={waits ? 'wait' : 'ready'}
    >
      <div className={cn('flex min-w-0 flex-col gap-1 px-3.5 py-3', BLOC_TOP)} data-testid="bloc-top">
        <div className="text-[12.5px] font-semibold leading-snug" data-testid="bloc-name">{bloc.name}</div>
        {line && (
          <div className={cn('text-[11.5px] leading-snug', line.warn ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground')} data-testid="bloc-why">
            {line.text}
          </div>
        )}
        <ul className={cn('mt-1 flex flex-col gap-0.5', waits && 'opacity-55')} data-testid="bloc-parts">
          {bloc.parts.map(({ volet, index }) => (
            <li key={`${index}-${volet.title}`} className="flex items-baseline gap-2 text-[12px] leading-relaxed">
              <span aria-hidden className="size-1 shrink-0 -translate-y-0.5 rounded-full bg-muted-foreground" />
              <span className="min-w-0">
                <span>{volet.title}</span>
                {volet.description && <span className="text-muted-foreground"> — {volet.description}</span>}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div className={cn('flex min-w-0 flex-col gap-2 px-3.5 pb-3.5 pt-3', BLOC_BOTTOM)} data-testid="bloc-bottom">
        <div className="flex min-w-0 items-end gap-2.5" data-testid="bloc-menus">
          <PipelineMenu
            bloc={bloc.name}
            value={shown}
            pipelines={resolved.unresolved && resolved.option ? [...pipelines, resolved.option] : pipelines}
            onChange={onChoice}
            disabled={disabled}
          />
          <CrewStack bloc={bloc.name} faces={crew} />
          {tabs.length > 0 && (
            <CustomiseButton
              bloc={bloc.name}
              open={active !== null}
              changed={customised}
              title={customiseTitle(changed, integration, keys, mission)}
              onToggle={() => onOpen(active !== null ? null : firstTab())}
              panelId={panelId}
            />
          )}
        </div>
        {resolved.missing && (
          <div role="status" className="px-0.5 text-[11px] leading-snug text-amber-700 dark:text-amber-300" data-testid="bloc-pipeline-missing">
            {resolved.reason
              ? t('taskForm.seriesPlan.pipeline.unavailable', { id: resolved.missing, reason: resolved.reason })
              : t('taskForm.seriesPlan.pipeline.missing', { id: resolved.missing })}
          </div>
        )}
        {notFound && !resolved.missing && (
          <div role="status" className="px-0.5 text-[11px] leading-snug text-amber-700 dark:text-amber-300" data-testid="bloc-pipeline-not-found">
            {t('taskForm.seriesPlan.blocs.notFound', notFound)}
          </div>
        )}
        {projectDefault && !resolved.missing && (
          <div className="px-0.5 text-[11px] leading-snug text-muted-foreground" data-testid="bloc-project-default">
            {t('taskForm.seriesPlan.blocs.projectDefault')}
          </div>
        )}
        {integration?.prRefusal && (
          <span role="alert" className="px-0.5 text-[11px] leading-snug text-destructive" data-testid="bloc-branch-pr-refused">
            {t('taskForm.seriesPlan.branch.pipelinePrRefused', { detail: integration.prRefusal })}
          </span>
        )}
        {hint && <div className="px-0.5 text-[11.5px] leading-snug text-muted-foreground" data-testid="bloc-hint">{hint}</div>}
        {waits && (
          <input
            value={note}
            disabled={disabled}
            onChange={(e) => onNote(e.target.value)}
            maxLength={2000}
            aria-label={t('taskForm.seriesPlan.blocs.noteLabel', { bloc: bloc.name })}
            placeholder={t(bloc.missing ? 'taskForm.seriesPlan.blocs.notePlaceholderMissing' : 'taskForm.seriesPlan.blocs.notePlaceholder')}
            className={cn(
              'h-8 w-full min-w-0 rounded px-2 text-[12px] placeholder:text-muted-foreground/70 disabled:opacity-70 [@media_(pointer:coarse)]:text-[16px]',
              INSET,
              FOCUS_RING,
            )}
            data-testid="bloc-note"
          />
        )}
        {active !== null && (
          <div id={panelId} className={cn('flex flex-col gap-2.5 rounded-md p-2.5', INSET)} data-testid="bloc-customise-panel" data-tab={active}>
            {tabs.length > 1 && (
              <CustomiseTabs bloc={bloc.name} tabs={tabs} active={active} onTab={onOpen} idOf={tabId} panelId={`${panelId}-content`} />
            )}
            <div
              id={`${panelId}-content`}
              role={tabs.length > 1 ? 'tabpanel' : undefined}
              aria-labelledby={tabs.length > 1 ? tabId(active) : undefined}
              className="min-w-0"
            >
              {content}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

/** The name a receipt gives a destination. */
function destinationText(destination: Exclude<PlanReceipt['blocs'][number]['destination'], { kind: 'wait' }>, options: readonly PlanPipelineOption[]): string {
  if (destination.kind === 'here') return t('taskForm.seriesPlan.blocs.here');
  if (destination.kind === 'new-mission') return t('taskForm.seriesPlan.blocs.newMission');
  const option = options.find((o) => o.id === destination.pipeline);
  return option ? pipelineName(option) : destination.pipeline;
}

/** The round of the series this card belongs to, from the second on. */
function RoundLine({ round, earlier }: { round: number | undefined; earlier: number | undefined }) {
  if (!round || round < 2) return null;
  return (
    <div className="text-[11.5px] text-muted-foreground" data-testid="plan-round">
      <span className="font-medium text-foreground/80">{t('taskForm.seriesPlan.blocs.round', { round })}</span>
      {earlier !== undefined && earlier > 0 && <> · {t('taskForm.seriesPlan.blocs.earlier', { count: earlier })}</>}
    </div>
  );
}

/** An answer that launched nothing: it says so, then what went back to the
 *  pilot, the message and, per bloc, what was picked with its note. */
function FeedbackReceipt({ receipt, options }: { receipt: PlanReceipt; options: readonly PlanPipelineOption[] }) {
  return (
    <div className="flex flex-col gap-1.5" data-testid="plan-receipt" data-launched="false">
      <div className="px-0.5 pt-1 text-[11.5px] font-semibold text-muted-foreground" data-testid="plan-not-launched">
        {t('taskForm.seriesPlan.blocs.receipt.notLaunched')}
      </div>
      {receipt.note && (
        <div className={cn('whitespace-pre-wrap rounded-md px-3 py-1.5 text-[11.5px]', VEIL)} data-testid="plan-receipt-note">
          {t('taskForm.seriesPlan.blocs.receipt.message', { note: receipt.note })}
        </div>
      )}
      {receipt.blocs.map((b) => {
        const dest = b.destination;
        const note = dest.kind === 'wait' ? dest.note : undefined;
        return (
          <div key={b.bloc} className={cn('flex flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-md px-3 py-1.5', VEIL)} data-receipt-bloc={b.bloc}>
            <span className="text-[12px] font-semibold">{b.bloc}</span>
            <span className="min-w-0 flex-1 text-[11.5px] text-muted-foreground">
              {dest.kind === 'wait'
                ? t('taskForm.seriesPlan.blocs.receipt.notReady')
                : t('taskForm.seriesPlan.blocs.receipt.picked', { destination: destinationText(dest, options) })}
              {note && <> · {note}</>}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** What an answered card shows: what left and where, what stays in
 *  discussion. Not editable. */
function ReceiptView({ receipt, options }: { receipt: PlanReceipt; options: readonly PlanPipelineOption[] }) {
  if (receipt.launched === false) return <FeedbackReceipt receipt={receipt} options={options} />;
  const left = receipt.blocs.filter((b) => b.destination.kind !== 'wait');
  const held = receipt.blocs.filter((b) => b.destination.kind === 'wait');
  const tag = (kind: string) => t(kind === 'pipeline' ? 'taskForm.seriesPlan.blocs.receipt.tagKanban'
    : kind === 'here' ? 'taskForm.seriesPlan.blocs.receipt.tagHere' : 'taskForm.seriesPlan.blocs.receipt.tagNewMission');
  return (
    <div className="flex flex-col gap-1.5" data-testid="plan-receipt">
      {left.length > 0 && (
        <>
          <div className="px-0.5 pt-1 text-[11.5px] font-semibold text-muted-foreground">{t('taskForm.seriesPlan.blocs.receipt.launched')}</div>
          {left.map((b) => (
            <div key={b.bloc} className={cn('flex flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-md px-3 py-1.5', VEIL)} data-receipt-bloc={b.bloc}>
              <span className="text-[12px] font-semibold">{b.bloc}</span>
              <span className="min-w-0 flex-1 text-[11.5px] text-muted-foreground">
                {t('taskForm.seriesPlan.blocs.receipt.line', {
                  count: b.parts,
                  destination: destinationText(b.destination as Exclude<typeof b.destination, { kind: 'wait' }>, options),
                })}
                {b.changed > 0 && <> · {t('taskForm.seriesPlan.blocs.receipt.changed', { count: b.changed })}</>}
              </span>
              <span className="rounded-full bg-emerald-500/15 px-2 py-px text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-300">
                {tag(b.destination.kind)}
              </span>
            </div>
          ))}
        </>
      )}
      {held.length > 0 && (
        <>
          <div className="px-0.5 pt-1 text-[11.5px] font-semibold text-muted-foreground">{t('taskForm.seriesPlan.blocs.receipt.talking')}</div>
          {held.map((b) => {
            const note = b.destination.kind === 'wait' ? b.destination.note : undefined;
            return (
              <div key={b.bloc} className={cn('flex flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-md px-3 py-1.5', VEIL)} data-receipt-bloc={b.bloc}>
                <span className="text-[12px] font-semibold">{b.bloc}</span>
                <span className="min-w-0 flex-1 text-[11.5px] text-muted-foreground">
                  {note || b.missing || t('taskForm.seriesPlan.blocs.receipt.heldByYou')}
                </span>
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}

export function SeriesPlanForm({
  form,
  pending,
  busy,
  onSubmit,
  onCancel,
  missionId = null,
  receipt = null,
}: {
  form: SeriesPlanFormPayload;
  pending: boolean;
  busy: boolean;
  /** `false` when the answer did not reach the daemon: the draft is kept. */
  onSubmit: (answer: SeriesPlanAnswer) => void | boolean | Promise<boolean>;
  onCancel: () => void;
  /** Scope of the session draft (`lib/series-plan-draft.ts`); none without it. */
  missionId?: string | null;
  /** The receipt the daemon kept with the answer (`planReceiptOf`): an
   *  answered card shows it, after a reload too. */
  receipt?: PlanReceipt | null;
}) {
  const catalog = useBackendCatalog();
  // A reload, or a card that expired and came back, starts from what the user
  // had already chosen. An answered card never reads it: it would show choices
  // that were not the ones sent.
  const [draft] = useState(() => (pending ? loadSeriesPlanDraft(sessionDraftStorage(), missionId, form) : null));
  const blocs = useMemo(() => planBlocs(form), [form]);
  /** What the card proposes before the person touches it: the draft keeps
   *  only what differs from it. */
  const [proposed] = useState(() => initialBlocChoices(form));
  const [choices, setChoices] = useState<Record<string, BlocChoice>>(() => initialBlocChoices(form, draft?.blocs));
  const [picks, setPicks] = useState<Record<string, BlocPicks>>(() => draft?.picks ?? {});
  const [notes, setNotes] = useState<Record<string, string>>(() => draft?.notes ?? {});
  /** The one panel each bloc has open under its menus. */
  const [openPanel, setOpenPanel] = useState<Record<string, BlocPanel | null>>({});
  /** The account's pipelines: the built-ins show before (and without) them.
   *  A list that could not be read is not an empty one: a pipeline of the
   *  person's own stays selected, unresolved, until a retry reads it. */
  const [listed, setListed] = useState<{ state: PlanPipelineListState; pipelines: KanbanPipelineView[] }>({ state: 'loading', pipelines: [] });
  const [listAttempt, setListAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    void listKanbanPipelines().then((read) => {
      if (!live) return;
      setListed((prev) => (read.ok ? { state: 'loaded', pipelines: read.value } : { state: 'failed', pipelines: prev.pipelines }));
    });
    return () => { live = false; };
  }, [listAttempt]);
  function retryList() {
    setListed((prev) => ({ ...prev, state: 'loading' }));
    setListAttempt((n) => n + 1);
  }
  const [note, setNote] = useState(() => draft?.note ?? '');
  const landing = form.landing;
  /** What the person changed of each pipeline's landing, by pipeline id
   *  (no prototype: a pipeline may be named `constructor`). */
  const [overrides, setOverrides] = useState<Record<string, LandingOverride>>(() =>
    Object.assign(Object.create(null) as Record<string, LandingOverride>, draft?.landings ?? {}));
  /** The daemon's verdict on each branch name asked about, by `kind:name`. */
  const [checks, setChecks] = useState<Record<string, BranchCheck>>(() => Object.create(null) as Record<string, BranchCheck>);
  useEffect(() => {
    if (!pending) return;
    const moved = Object.fromEntries(Object.entries(choices).filter(([name, choice]) => proposed[name] !== choice));
    saveSeriesPlanDraft(sessionDraftStorage(), missionId, form, {
      blocs: moved, picks, notes, note, ...(Object.keys(overrides).length > 0 ? { landings: { ...overrides } } : {}),
    });
    // `form` is a new object on every render of the card; the draft follows what the user changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [choices, picks, notes, note, overrides]);

  const availability = form.pipeline_availability;
  const options = useMemo(() => planPipelineOptions(listed.pipelines, availability ?? {}), [listed.pipelines, availability]);
  /** A bloc never follows `code-group`, whose grouped merge gathers the whole job. */
  const menuPipelines = useMemo(() => groupPipelineChoices(options), [options]);
  const fullOption = options.find((o) => o.id === DEFAULT_PLAN_PIPELINE)!;
  const disabled = !pending || busy;
  const { identityOf } = useAgentIdentities();

  /** The pipeline a bloc's choice names, resolved against the list: one gone
   *  or unavailable falls back to `full`, said in the bloc. */
  function pipelineOf(name: string): BlocPipeline {
    const choice = choices[name] ?? DEFAULT_PLAN_PIPELINE;
    if (!isPipelineChoice(choice)) return { option: null, missing: null, reason: null, unresolved: false };
    const r = resolvePlanPipeline(choice, options, listed.state);
    if (r.missing) return { option: fullOption, missing: r.missing, reason: r.unavailable ? reasonText(r.unavailable) : null, unresolved: false };
    return { option: r.option, missing: null, reason: null, unresolved: r.unresolved };
  }
  /** The choice the answer sends: `full` for a pipeline that fell back. */
  const sentChoice = (name: string): BlocChoice => (pipelineOf(name).missing ? DEFAULT_PLAN_PIPELINE : choices[name] ?? DEFAULT_PLAN_PIPELINE);
  /** A bloc's model rows: the roles its pipeline's steps run on, or the new
   *  mission's model. */
  function rowsOf(name: string): readonly SeriesPlanRole[] {
    const choice = sentChoice(name);
    if (choice === BLOC_NEW_MISSION) return ['mission'];
    const { option } = pipelineOf(name);
    return option ? planGroupRoles('kanban', fullOption, option) : [];
  }
  const presetPipelines: PresetPipelines = {
    known: listed.state === 'loaded' ? menuPipelines.map((o) => o.id) : null,
    fallback: fullOption.id,
    // A pipeline whose steps are not read yet may run on any role: a preset
    // applied before the list keeps all its pairs, and the rows the pipeline
    // really has decide, once read, what is shown and sent.
    rolesFor: (id) => {
      const option = options.find((o) => o.id === id);
      const rows = option ? planGroupRoles('kanban', fullOption, option)
        : listed.state === 'loaded' ? planGroupRoles('kanban', fullOption, fullOption) : PLAN_GROUP_ROLES;
      return { main: rows, fallback: rows };
    },
    nameOf: (id) => {
      const option = options.find((o) => o.id === id);
      return option ? pipelineName(option) : id;
    },
  };

  const ready = blocs.filter((b) => choices[b.name] !== BLOC_WAIT);
  const readyParts = ready.reduce((n, b) => n + b.parts.length, 0);
  const kanbanBlocs = blocs.filter((b) => isPipelineChoice(sentChoice(b.name)));
  /** Pipelines of the person's own named while the list is not read (or could
   *  not be): the launch waits for them, never sends a guess. */
  const unresolved = blocs.flatMap((b) => (pipelineOf(b.name).unresolved ? [choices[b.name]!] : []));
  const waitsForList = unresolved.length > 0;
  const tasks = kanbanBlocs.reduce((n, b) => n + b.parts.length, 0);
  const missions = ready.filter((b) => sentChoice(b.name) === BLOC_NEW_MISSION).length;
  const hereBlocs = ready.filter((b) => sentChoice(b.name) === BLOC_HERE).length;

  // Each pipeline the Kanban blocs go to lands on its own branch, or on none
  // (slice 13): what it does is said under the bloc, and changed there.
  const landingPipelines: LandingPipeline[] = kanbanBlocs.flatMap((b) => {
    const option = pipelineOf(b.name).option;
    return option ? [option] : [];
  });
  const plans = landing ? pipelineBranchPlans(landing, landingPipelines) : new Map<string, PipelineBranchPlan>();
  const hasOverride = (id: string) => Object.prototype.hasOwnProperty.call(overrides, id);
  /** A pipeline's branch line as it reads now; null when it has no branch. */
  function branchState(id: string): BranchState | null {
    const plan = plans.get(id);
    if (!landing || !plan || plan.kind === 'none') return null;
    const override = hasOverride(id) ? overrides[id]! : defaultOverride(landing, plan);
    const known = knownCheck(landing, plan, override);
    const check: BranchCheck = 'state' in known ? known : checks[checkKey(known)] ?? { state: 'pending' };
    return { plan, override, changed: overrideChanged(landing, plan, override), check };
  }
  // The branches typed or picked, each asked of the daemon once.
  const asks = landing ? [...plans.keys()].flatMap((id) => {
    const plan = plans.get(id)!;
    if (plan.kind === 'none' || !hasOverride(id)) return [];
    const known = knownCheck(landing, plan, overrides[id]!);
    return 'state' in known ? [] : [known];
  }) : [];
  const askKey = JSON.stringify(asks);
  useEffect(() => {
    if (!landing || !pending) return;
    let live = true;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    for (const branch of asks) {
      const key = checkKey(branch);
      if (key in checks) continue;
      // A pick is one click: no need to wait for the typing to settle.
      timers.push(setTimeout(() => {
        void checkBranch(landing.project, branch.name, branch.kind).then((out) => {
          if (live) setChecks((prev) => Object.assign(Object.create(null) as Record<string, BranchCheck>, prev, { [key]: out }));
        });
      }, branch.kind === 'existing' ? 0 : 350));
    }
    return () => { live = false; for (const timer of timers) clearTimeout(timer); };
    // `asks` and `landing` are new on every render: `askKey` says when they change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askKey, pending]);

  const branchStates = [...plans.keys()].map(branchState);
  // A branch to fix, or a project that cannot open the pull request its
  // pipeline asks for: the daemon would refuse the plan, the card says why before.
  const branchRefused = branchStates.some((s) => s !== null && (s.check.state === 'refused' || (s.plan.kind === 'branch' && !!s.plan.prRefusal)));
  const canLaunch = pending && !busy && readyParts > 0 && !branchRefused && !waitsForList;
  // Nothing leaves with this answer: no ready bloc, branch or list is needed.
  const canAnswer = pending && !busy && hasPilotFeedback(note, notes, choices);

  function changeOverride(id: string, next: LandingOverride) {
    setOverrides((prev) => Object.assign(Object.create(null) as Record<string, LandingOverride>, prev, { [id]: next }));
  }
  function resetOverride(id: string) {
    setOverrides((prev) => {
      const next = Object.assign(Object.create(null) as Record<string, LandingOverride>, prev);
      delete next[id];
      return next;
    });
  }

  /** A Kanban bloc's Integration menu and panel, from its pipeline's branch state. */
  function integrationOf(job: SeriesPlanLanding, name: string, pipelineId: string, sharedWith: string | null): BlocIntegration {
    const state = branchState(pipelineId);
    if (!state) return { text: t('taskForm.seriesPlan.integration.none'), changed: false, refused: false, branch: 'none', panel: null };
    return {
      text: integrationSentence(integrationChoice(state.override), landingTarget(job)),
      title: branchLineText(job, state),
      changed: state.changed,
      refused: state.check.state === 'refused',
      prRefusal: state.plan.kind === 'branch' ? state.plan.prRefusal : undefined,
      branch: state.plan.kind === 'target' ? 'target' : state.plan.prDecides ? 'pr-step' : 'branch',
      panel: () => (
        <IntegrationPanel
          bloc={name}
          landing={job}
          state={state}
          onReset={() => resetOverride(pipelineId)}
          onChange={(next) => changeOverride(pipelineId, next)}
          sharedWith={sharedWith}
          disabled={disabled}
        />
      ),
    };
  }

  function choose(name: string, choice: BlocChoice) {
    if (!isBlocChoice(choice)) return;
    setChoices((prev) => ({ ...prev, [name]: choice }));
    // Models belong to a destination: a new one starts from its own.
    setPicks((prev) => ({ ...prev, [name]: {} }));
    setOpenPanel((prev) => ({ ...prev, [name]: null }));
  }

  /** `launch: false` sends the message, the picks and the notes back to the
   *  pilot and launches nothing: no landing goes with it. */
  async function submit(launch: boolean) {
    if (launch ? !canLaunch : !canAnswer) return;
    const sentChoices = Object.fromEntries(blocs.map((b) => [b.name, sentChoice(b.name)]));
    const landings = landing && launch ? answerLandings(landing, plans, landingPipelines, overrides) : {};
    const answer: SeriesPlanAnswer = {
      ...blocAnswer(blocs, sentChoices, notes, picks, rowsOf),
      note: note.trim() || undefined,
      ...(Object.keys(landings).length > 0 ? { landings } : {}),
      ...(launch ? {} : { launch: false }),
    };
    const delivered = await onSubmit(answer);
    if (delivered !== false) clearSeriesPlanDraft(sessionDraftStorage(), missionId, form);
  }

  // Only the daemon's receipt: it may still refuse a plan it received, and a
  // receipt built here would then show tasks that never left.
  const shownReceipt = !pending ? receipt : null;
  // The project's default could not be used: the blocs nobody named fell to the next default.
  const defaultRefused = form.project_default?.refusal ? projectDefaultRefusalText(form.project_default.refusal) : null;
  const header = (
    <div>
      <div className="text-[12.5px] text-muted-foreground">{t('taskForm.seriesPlan.heading')}</div>
      <div className="mt-0.5 text-[13.5px] font-medium leading-snug">{form.chantier}</div>
      <RoundLine round={shownReceipt?.round ?? form.round?.number} earlier={shownReceipt?.earlierTasks ?? form.round?.earlier_tasks} />
      {!shownReceipt && defaultRefused && form.project_default && (
        <div role="status" className="mt-1 text-[11.5px] leading-snug text-amber-700 dark:text-amber-300" data-testid="plan-project-default-refused">
          {t('taskForm.seriesPlan.blocs.projectDefaultRefused', { id: form.project_default.pipeline, reason: t(defaultRefused.key, defaultRefused.vars) })}
        </div>
      )}
    </div>
  );
  if (shownReceipt) {
    return (
      <div className="flex flex-col gap-2">
        {header}
        <ReceiptView receipt={shownReceipt} options={options} />
      </div>
    );
  }

  /** What the person reads for a destination the bloc opened on. */
  function choiceName(choice: BlocChoice): string {
    if (choice === BLOC_HERE) return t('taskForm.seriesPlan.blocs.here');
    if (choice === BLOC_NEW_MISSION) return t('taskForm.seriesPlan.blocs.newMission');
    const option = options.find((o) => o.id === choice);
    return option ? pipelineName(option) : choice;
  }

  return (
    <div className="flex flex-col gap-2.5">
      {header}

      {listed.state === 'failed' && (
        <div role="alert" className="flex items-start gap-2 rounded-md bg-amber-500/10 px-2.5 py-1.5 text-[11.5px] text-foreground/80" data-testid="plan-pipelines-failed">
          <span className="min-w-0 flex-1">
            {t('taskForm.seriesPlan.pipeline.listFailed')}
            {waitsForList && ` ${t('taskForm.seriesPlan.pipeline.listFailedKept', { ids: unresolved.map((id) => `“${id}”`).join(', ') })}`}
          </span>
          <button
            type="button"
            onClick={retryList}
            className={cn('shrink-0 rounded px-2 py-0.5 text-[11px] font-medium transition-colors', VEIL, VEIL_HOVER, FOCUS_RING)}
            data-testid="plan-pipelines-retry"
          >
            {t('taskForm.seriesPlan.pipeline.retry')}
          </button>
        </div>
      )}
      {listed.state === 'loading' && waitsForList && (
        <div role="status" className="text-[11px] text-muted-foreground" data-testid="plan-pipelines-loading">
          {t('taskForm.seriesPlan.pipeline.listLoading')}
        </div>
      )}

      <div className="flex flex-col gap-2.5" data-testid="plan-blocs" data-pipelines={listed.state}>
        {blocs.map((bloc) => {
          const choice = choices[bloc.name] ?? DEFAULT_PLAN_PIPELINE;
          const resolved = pipelineOf(bloc.name);
          const rows = rowsOf(bloc.name);
          // The bloc's pipeline, when it goes to the Kanban, and the first bloc on it.
          const pipelineId = isPipelineChoice(sentChoice(bloc.name)) ? resolved.option?.id ?? null : null;
          const sharedWith = pipelineId ? kanbanBlocs.find((b) => pipelineOf(b.name).option?.id === pipelineId)?.name ?? null : null;
          const own = picks[bloc.name] ?? {};
          const changed = changedCount(own, rows, sentChoice(bloc.name));
          // The model each step runs with: the bloc's pick, else what its Models tab inherits.
          const modelOf = (role: SeriesPlanRole) => {
            const pick = own[`${role}:main`];
            if (pick) return pairText(catalog, pick);
            const inherit = cellInherit(catalog, resolved.option, form.defaults, role, 'main');
            return inherit.pair ? pairText(catalog, inherit.pair) : inherit.label;
          };
          const crew = crewFaces(
            blocCrew(sentChoice(bloc.name), resolved.option, form.crew),
            identityOf,
            modelOf,
            (role) => !!own[`${role}:main`] || !!own[`${role}:fallback`],
          );
          return (
            <BlocCard
              key={bloc.name}
              bloc={bloc}
              choice={choice}
              onChoice={(c) => choose(bloc.name, c)}
              pipelines={menuPipelines}
              resolved={resolved}
              notFound={bloc.notFound && choice === proposed[bloc.name] ? { id: bloc.notFound, fallback: choiceName(choice) } : null}
              projectDefault={bloc.projectDefault === true && choice === proposed[bloc.name]}
              rows={rows}
              changed={changed}
              open={openPanel[bloc.name] ?? null}
              onOpen={(panel) => setOpenPanel((prev) => ({ ...prev, [bloc.name]: panel }))}
              note={notes[bloc.name] ?? ''}
              onNote={(value) => setNotes((prev) => ({ ...prev, [bloc.name]: value }))}
              disabled={disabled}
              crew={crew}
              integration={landing && pipelineId && plans.has(pipelineId)
                ? integrationOf(landing, bloc.name, pipelineId, sharedWith && sharedWith !== bloc.name ? sharedWith : null)
                : null}
              models={() => (
                <BlocModels
                  bloc={bloc.name}
                  choice={choice}
                  rows={rows}
                  pipeline={resolved.option}
                  picks={own}
                  changed={changed}
                  onReset={() => setPicks((prev) => ({ ...prev, [bloc.name]: {} }))}
                  onPick={(key, value) => setPicks((prev) => ({ ...prev, [bloc.name]: withPick(prev[bloc.name] ?? {}, key, value) }))}
                  onPairs={(column, pairs) => setPicks((prev) => ({ ...prev, [bloc.name]: withPairs(prev[bloc.name] ?? {}, column, pairs) }))}
                  onPipeline={(id) => { if (isBlocChoice(id)) setChoices((prev) => ({ ...prev, [bloc.name]: id })); }}
                  presetPipelines={isPipelineChoice(choice) ? presetPipelines : undefined}
                  defaults={form.defaults}
                  catalog={catalog}
                  disabled={disabled}
                />
              )}
            />
          );
        })}
      </div>

      {pending ? (
        <LaunchBar
          tasks={tasks}
          missions={missions}
          here={hereBlocs}
          canLaunch={canLaunch}
          onLaunch={() => void submit(true)}
          onCancel={onCancel}
          busy={busy}
        />
      ) : (
        <span className={cn('w-fit rounded px-2 py-0.5 text-[10.5px] text-muted-foreground', VEIL)}>
          {t('taskForm.seriesPlan.answered')}
        </span>
      )}

      <PilotMessage note={note} onNote={setNote} canReply={canAnswer} onReply={() => void submit(false)} disabled={disabled} />
    </div>
  );
}
