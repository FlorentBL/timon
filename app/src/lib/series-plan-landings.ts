/**
 * What each pipeline of a plan does with the job's branch (slice 13), as the
 * planner card shows it in a Kanban bloc's Integration menu, and what the person
 * changed of it for this series.
 *
 * Mirror of the daemon's resolution (`pipelineLandingIntent` in
 * `orchestrator/src/permissions.ts`, `planLanding` in `plan-landing.ts`): a
 * pipeline with no step that touches the repository has no branch; one with an
 * `open_pr` step works on a job branch and ends with its pull request; else
 * its own landing, else its project (a job branch and its pull request in a
 * project set to pull requests, the target in one that merges locally). The
 * first pipeline on a job branch gets the job's name, a further one adds its
 * id. The daemon decides again at launch; the card only says it beforehand.
 *
 * Kept free of React: tested without a DOM.
 */
import type {
  SeriesPlanBranch, SeriesPlanFinish, SeriesPlanLanding, SeriesPlanPipelineLanding,
} from '@/components/series-plan-form';
import { landingView } from '@/plugins-client/kanban/pipeline-landing';
import type { PipelineLanding, PipelineStepView } from '@/plugins-client/kanban/pipeline-types';

/** A pipeline as the card knows it: its steps (none while the list is not
 *  read, for a built-in) and its own landing. */
export type LandingPipeline = { id: string; builtin: boolean; steps: readonly PipelineStepView[]; landing?: PipelineLanding };

/** Where a pipeline's tasks work by default for this job. */
export type PipelineBranchPlan =
  /** No step touches the repository: no branch at all. */
  | { kind: 'none' }
  /** Each part starts from the target and lands there. */
  | { kind: 'target'; target: string; suggested: string }
  | {
    kind: 'branch';
    branch: string;
    branchKind: SeriesPlanBranch['kind'];
    finish: SeriesPlanFinish;
    /** The branch lands through a pull request. */
    pr: boolean;
    /** Its `open_pr` step decides the end: only the branch can change. */
    prDecides: boolean;
    /** A project that merges locally cannot open the pull request its pipeline asks for, and why. */
    prRefusal?: string;
    /** The job's first branch: the agent's proposal, judged when the card opened. */
    first: boolean;
  };

/** The person's change of one pipeline's landing for this series. */
export type LandingOverride = {
  /** `target`: stays on the target (only where that is the default). */
  kind: SeriesPlanBranch['kind'] | 'target';
  /** A new branch's name, without the project's prefix. */
  topic: string;
  /** The existing branch picked. */
  picked: string;
  finish: SeriesPlanFinish;
  /** Its pull request resolves the ideas' issues entirely. */
  resolves: boolean;
};

/** The placeholder the daemon writes when the title gives no usable name. */
const UNNAMED_TOPIC = '<topic>';

function topicOf(branch: string, prefix: string): string {
  if (branch.includes(UNNAMED_TOPIC)) return '';
  return branch.startsWith(prefix) ? branch.slice(prefix.length) : branch;
}

/** The branch the job ends up in, for a payload older than `target`. */
function targetOf(landing: SeriesPlanLanding): string {
  if (landing.target) return landing.target;
  const slash = landing.base_ref.indexOf('/');
  return landing.mode !== 'local' && slash > 0 ? landing.base_ref.slice(slash + 1) : landing.base_ref;
}

/**
 * The default plan of each pipeline the Kanban blocs go to, in their order.
 * A built-in whose steps are not read yet runs code, review and merge: it
 * touches the repository and opens no pull request.
 */
export function pipelineBranchPlans(landing: SeriesPlanLanding, pipelines: readonly LandingPipeline[]): Map<string, PipelineBranchPlan> {
  const local = landing.mode === 'local';
  const target = targetOf(landing);
  const out = new Map<string, PipelineBranchPlan>();
  let branches = 0;
  const nameFor = (id: string): string => (branches === 0 ? landing.branch : `${landing.branch}-${id}`);
  for (const p of pipelines) {
    if (out.has(p.id)) continue;
    const view = p.steps.length === 0 && p.builtin ? { kind: 'set' as const, where: 'project' as const, finish: 'merge' as const } : landingView(p);
    if (view.kind === 'none') { out.set(p.id, { kind: 'none' }); continue; }
    const onTarget = view.kind === 'set' && (view.where === 'target' || (view.where === 'project' && local));
    if (onTarget) { out.set(p.id, { kind: 'target', target, suggested: '' }); continue; }
    const first = branches === 0;
    const branch = nameFor(p.id);
    branches += 1;
    // The job under way carries on with its own end, unless the pipeline says one.
    const carried = first && landing.continues ? landing.finish : undefined;
    out.set(p.id, view.kind === 'pull_request'
      ? {
        kind: 'branch', branch, branchKind: first && landing.continues ? 'existing' : 'new', finish: 'merge', pr: true, prDecides: true, first,
        ...(local ? { prRefusal: landing.pull_request ? landing.pull_request.refusal : undefined } : {}),
      }
      : {
        kind: 'branch', branch, branchKind: first && landing.continues ? 'existing' : 'new',
        finish: p.landing?.finish ?? carried ?? 'merge', pr: !local, prDecides: false, first,
      });
  }
  // A pipeline on the target is offered a branch named as the next one would be.
  for (const [id, plan] of out) {
    if (plan.kind === 'target') out.set(id, { ...plan, suggested: nameFor(id) });
  }
  return out;
}

/** The override a pipeline starts from when the person first unfolds it: its default. */
export function defaultOverride(landing: SeriesPlanLanding, plan: Exclude<PipelineBranchPlan, { kind: 'none' }>): LandingOverride {
  if (plan.kind === 'target') {
    return { kind: 'target', topic: topicOf(plan.suggested, landing.prefix), picked: '', finish: 'merge', resolves: false };
  }
  return {
    kind: plan.branchKind,
    topic: plan.branchKind === 'new' ? topicOf(plan.branch, landing.prefix) : '',
    picked: plan.branchKind === 'existing' ? plan.branch : '',
    finish: plan.finish,
    resolves: false,
  };
}

/** The branch an override names, or null when it stays on the target. */
export function overrideBranch(landing: SeriesPlanLanding, o: LandingOverride): SeriesPlanBranch | null {
  if (o.kind === 'target') return null;
  if (o.kind === 'existing') return { kind: 'existing', name: o.picked };
  const name = o.topic.trim();
  return { kind: 'new', name: name.startsWith(landing.prefix) ? name : `${landing.prefix}${name}` };
}

/** Does the override change the branch the pipeline works on? */
export function branchChanged(landing: SeriesPlanLanding, plan: Exclude<PipelineBranchPlan, { kind: 'none' }>, o: LandingOverride): boolean {
  const base = defaultOverride(landing, plan);
  if (o.kind !== base.kind) return true;
  if (o.kind === 'target') return false;
  return o.kind === 'existing' ? o.picked !== base.picked : o.topic.trim() !== base.topic.trim();
}

/** Does the override change anything the card sends? */
export function overrideChanged(landing: SeriesPlanLanding, plan: Exclude<PipelineBranchPlan, { kind: 'none' }>, o: LandingOverride): boolean {
  if (branchChanged(landing, plan, o)) return true;
  if (o.kind !== 'target' && !(plan.kind === 'branch' && plan.prDecides) && o.finish !== defaultOverride(landing, plan).finish) return true;
  return o.resolves;
}

/** Whether the branch, as the override leaves it, lands through a pull request. */
export function landsByPr(landing: SeriesPlanLanding, plan: Exclude<PipelineBranchPlan, { kind: 'none' }>): boolean {
  // A pipeline taken off the target onto a branch lands the way its project does.
  return plan.kind === 'branch' ? plan.pr : landing.mode !== 'local';
}

/**
 * The answer's `landings`: an entry only for a pipeline whose landing the
 * card must say — a branch the person changed, an end other than the one the
 * daemon would take without it, the issues box ticked.
 */
export function answerLandings(
  landing: SeriesPlanLanding,
  plans: ReadonlyMap<string, PipelineBranchPlan>,
  pipelines: readonly LandingPipeline[],
  overrides: Readonly<Record<string, LandingOverride>>,
): Record<string, SeriesPlanPipelineLanding> {
  const out: Record<string, SeriesPlanPipelineLanding> = {};
  for (const [id, plan] of plans) {
    if (plan.kind === 'none') continue;
    const o = Object.prototype.hasOwnProperty.call(overrides, id) ? overrides[id]! : defaultOverride(landing, plan);
    const entry: SeriesPlanPipelineLanding = {};
    const branch = overrideBranch(landing, o);
    if (branch && branchChanged(landing, plan, o)) entry.branch = branch;
    if (branch && !(plan.kind === 'branch' && plan.prDecides)) {
      // Without an entry, the daemon takes the pipeline's own end, else a merge.
      const own = pipelines.find((p) => p.id === id)?.landing?.finish ?? 'merge';
      if (o.finish !== own) entry.finish = o.finish;
    }
    if (branch && o.resolves && o.finish === 'merge' && landsByPr(landing, plan)) entry.resolves_issues = true;
    if (Object.keys(entry).length > 0) out[id] = entry;
  }
  return out;
}
