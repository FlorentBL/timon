/**
 * A pipeline's landing as the editor and the planner read it: whether it has
 * one to show, who decides it, and what it says. Mirror of the daemon's rules
 * (`landingIssues` and `touchesRepository` in `pipeline-definition.ts`): a
 * pipeline with no step that touches the repository has nothing to land, and
 * one with an `open_pr` step always works on a job branch and ends with its
 * pull request.
 *
 * Kept free of React: the planner card reads it too.
 */
import type { PipelineLanding, PipelineStepCapability, PipelineStepView } from './pipeline-types';

type LandingStep = Pick<PipelineStepView, 'kind' | 'proof' | 'capabilities'>;

/** The capabilities the daemon gives a step written inline (`kindCapabilities`). */
function capabilitiesOf(step: LandingStep): readonly PipelineStepCapability[] {
  if (step.capabilities) return step.capabilities;
  if (step.kind === 'code') return step.proof.some((p) => p.id === 'merged_sha') ? ['writes_worktree', 'merges_branch'] : ['writes_worktree'];
  if (step.kind === 'merge') return ['merges_branch'];
  if (step.kind === 'open_pr') return ['opens_pr'];
  return ['none'];
}

/** Does the step write or read the chain's worktree, merge its branch or open its pull request? */
export function touchesRepository(step: LandingStep): boolean {
  return step.kind === 'review' || !capabilitiesOf(step).includes('none');
}

/** Does the pipeline open a pull request? Then that step decides the landing. */
export function opensPullRequest(steps: readonly LandingStep[]): boolean {
  return steps.some((s) => s.kind === 'open_pr' || capabilitiesOf(s).includes('opens_pr'));
}

/** What the person picks first: follow the project, one branch per series, or the target. */
export type LandingWhere = 'project' | 'job' | 'target';
export type LandingFinish = 'merge' | 'keep';

/**
 * The landing of a pipeline as it reads: `none` when it has nothing to land
 * (no marker, no setting), `pull_request` when its `open_pr` step decides,
 * else where its tasks work and, on a job branch, how the branch ends.
 */
export type LandingView =
  | { kind: 'none' }
  | { kind: 'pull_request' }
  | { kind: 'set'; where: LandingWhere; finish: LandingFinish };

export function landingView(pipeline: { steps: readonly LandingStep[]; landing?: PipelineLanding }): LandingView {
  if (!pipeline.steps.some(touchesRepository)) return { kind: 'none' };
  if (opensPullRequest(pipeline.steps)) return { kind: 'pull_request' };
  const landing = pipeline.landing;
  if (!landing) return { kind: 'set', where: 'project', finish: 'merge' };
  return { kind: 'set', where: landing.branch, finish: landing.finish ?? 'merge' };
}

/**
 * The one choice the editor offers: where the tasks work and how a job branch
 * ends, said together, the project's setting first (the default).
 */
export const LANDING_CHOICES = ['project', 'target', 'job_merge', 'job_keep'] as const;
export type LandingChoice = (typeof LANDING_CHOICES)[number];

/** The choice a set landing reads as. */
export function landingChoice(view: { where: LandingWhere; finish: LandingFinish }): LandingChoice {
  return view.where === 'job' ? `job_${view.finish}` : view.where;
}

/** The landing a choice stores: none when it follows the project; a finish only on a job branch. */
export function landingOf(choice: LandingChoice): PipelineLanding | undefined {
  if (choice === 'project') return undefined;
  if (choice === 'target') return { branch: 'target' };
  return { branch: 'job', finish: choice === 'job_keep' ? 'keep' : 'merge' };
}

/**
 * The landing a save sends: the stored one only where the daemon reads it.
 * Steps changed so that nothing touches the repository any more, or so that
 * an `open_pr` step decides, drop it rather than have the save refused for
 * a setting the person can no longer see.
 */
export function savedLanding(pipeline: { steps: readonly LandingStep[]; landing?: PipelineLanding }): PipelineLanding | undefined {
  return landingView(pipeline).kind === 'set' ? pipeline.landing : undefined;
}
