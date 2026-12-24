/**
 * Verification loop: turns an agent that writes code into a system that
 * produces reliable code, by systematically wiring a code → review (→ code →
 * review ... bounded) cycle after every finished `code` task.
 *
 * Wiring: no listener here any more. `task-chain.ts` owns the single
 * `task_done` subscription and calls `runVerificationChain` — so the chain
 * starts from the task's CLOSURE, no longer from the death of the process that
 * ran it.
 *
 * Why that move (2026-08-21): `mission_complete` is only emitted on idle reap
 * (`TIMON_REAP_IDLE_MS` = 600,000 ms), not on closure. Measured that same
 * morning: review `98e28f1a` closed at 09:47:28 with `changes_requested`, code
 * task iter:2 created at 09:58 — 11 minutes during which the Kanban was empty
 * and the job looked finished. Systematic on every code → review → merge → doc
 * chain, not an edge case.
 *
 * Welcome side effect: the registration-order constraint disappears.
 * `task_done` is published BY the write that sets status=DONE
 * (dbApi.updateTaskStatus / setTaskStatusOnly), so the status is in the
 * database by construction when our handlers run — no more need to register
 * after `startDispatcher()`.
 *
 * Flow:
 *   1. `code` task → DONE with a non-empty diff → automatically spawns a
 *      `review` task on the same worktree (inherited through deps in the
 *      dispatcher). Reviews start at iteration 1 and `verification_root_id`
 *      points at the original code task across repairs and redispatches.
 *   2. `review` task → DONE → we parse `done_comment` to extract a structured
 *      verdict (`pass` or `changes_requested`).
 *      - `pass` → stop, the merger (or the human) takes over.
 *      - `changes_requested` → respawn a `code` task at iteration N+1, deps on
 *        the review, worktree pre-filled (reuses the root's branch).
 *   3. Round cap: the `maxIterations` of the review step that refuses (3 in
 *      `full`, see `pipeline-evaluator.ts`). A review that would ask for iteration MAX+1
 *      → we mark the root task BLOCKED with an explicit blocked_reason
 *      (escalation visible on the Kanban). No `ask_user` here: it requires a
 *      live mission_id and a tool_use_id (see permissions.ts), which is
 *      incompatible with a post-mortem trigger on the orchestrator side.
 *
 * Safeguards:
 *   - No second review/merge if one already covers this run (the agent
 *     may have created it by hand through the timon-task skill). For the
 *     repair iteration the test is stricter: only code or review on the SAME
 *     chain at iteration N+1 counts — a series task merely pre-wired behind the
 *     review is not an answer to it (TODO #322).
 *   - Unknown verdict or empty done_comment → no-op + warning (a stall is
 *     preferable to an empty loop).
 *   - `chore`/`doc`/`research` tasks are ignored (code/review only).
 */
import { randomUUID } from 'node:crypto';
import { dbApi, type TaskRow, type TaskType } from './db.js';
import { builtinDefinitionFor, definitionFor, DEFAULT_PIPELINE } from './pipeline-modes.js';
import type { ChainDefinition } from './pipeline-chain.js';
import { isHumanStepKind, type PipelineDefinition, type PipelineStep } from './pipeline-definition.js';
import { chainStepOutcome, humanStepFeedback, openHumanStep } from './human-step.js';
import {
  maxIterationsOf, nextStep, partStepById, partStepOf, personPastBranchSteps, spawnsNext, stepOutcome,
  type ChainCounts, type ChainNext,
} from './pipeline-evaluator.js';
import { loadConfig } from './agent.js';
import { taskProjectSlug } from './task-project.js';
import { readRoles } from './projects.js';
import { inheritedLlm, previewRoleAgent, resolveRoleAgent, roleForTaskType } from './agent-seed.js';
import { stepRoleOf } from './user-pipeline-step.js';
import { stepRunnerOf } from './pipeline-step-runner.js';
import { approvalStateOf } from './chain-approval.js';
import { notifyUser } from './notify.js';
import { daemonMessage, decodeDaemonMessage, type DaemonMessage } from './daemon-message.js';
import { warnSandboxCascadeAhead } from './sandbox-cascade.js';
import { parseReviewVerdict } from './review-verdict.js';
import { execFileHost } from './host/index.js';
import { integrateMergeMessage } from './worktree.js';
import { branchWorkAsync } from './code-gate.js';

const exec = execFileHost;

/** The definition a task's chain follows: the root's frozen copy, else its
 *  `pipeline` (`pipeline-chain.ts`). The caller may hand in the one it
 *  already resolved (`task-chain.ts`), so a chain run reads one definition. */
function chainOf(task: TaskRow, chain?: ChainDefinition): ChainDefinition {
  return chain ?? dbApi.chainDefinitionOf(task);
}

/**
 * The definition an entry point follows. With a frozen copy, the copy: the
 * chain keeps the definition it started with. Without one (a chain started
 * before copies existed), the definition this entry point always read, named
 * by `legacy`: each entry point read a different row, so a historical chain
 * whose root's `pipeline` changed since behaves exactly as before.
 */
function definitionOf(chain: ChainDefinition, legacy: string | null): PipelineDefinition {
  return chain.source === 'frozen' ? chain.definition : builtinDefinitionFor(legacy);
}

/**
 * The `pipeline` a repair iteration records: the root's, unless the chain
 * follows a frozen copy of another mode (the root was edited after it
 * started). The row then names the mode the chain really follows, so the
 * guards that read a code task's own `pipeline` (the code-self sha guard in
 * `db.ts`) agree with the chain.
 */
function iterationPipeline(root: TaskRow, chain: ChainDefinition): string | null {
  if (chain.source !== 'frozen') return root.pipeline;
  return builtinDefinitionFor(root.pipeline).id === chain.definition.id ? root.pipeline : chain.definition.id;
}

/** The chain of a task the catch-up rules may repair: only a built-in
 *  definition. These rules are hard-coded recoveries of the built-in chain
 *  (`full`); a chain following a definition of its own is left to its
 *  nominal path, never re-driven by them. */
function builtinChainOf(task: TaskRow): ChainDefinition | null {
  const chain = dbApi.chainDefinitionOf(task);
  return chain.definition.builtin ? chain : null;
}

/** Bound of the repair loop of a chain: the `maxIterations` of its (first)
 *  review step, what the cap hold names when it cannot tell which review. */
function maxIterations(def: PipelineDefinition): number {
  return partStepOf(def, 'review')?.maxIterations ?? VERIFICATION_MAX_ITERATIONS;
}

/** The step of `definition` a task of `chain` stands for (`chainStepOf`). */
function stepOfTask(task: TaskRow, definition: PipelineDefinition, chain: ChainDefinition): PipelineStep | undefined {
  return dbApi.chainStepOf(task, definition, chain.rootId);
}

/**
 * What the chain already ran and sent back, not counting the task that already
 * follows `finished` (`chainCountsOf`), read once and only when the evaluator
 * asks. Undefined for a built-in: its loop is bounded by its iteration alone,
 * as it always was.
 */
function countsOf(
  finished: Pick<TaskRow, 'id'>, rootId: string | null, definition: PipelineDefinition,
): ChainCounts | undefined {
  if (!rootId || definition.builtin) return undefined;
  let read: ChainCounts | undefined;
  const counts = (): ChainCounts => (read ??= dbApi.chainCountsOf(rootId, definition, finished.id));
  return { visits: (stepId) => counts().visits(stepId), sentBack: (stepId) => counts().sentBack(stepId) };
}

/** A chain stopped at a bound, as its messages name it. */
type StoppedLoop = Extract<ChainNext, { kind: 'waiting' }>;
export function loopBoundOf(next: StoppedLoop): { step: string; max: number; by: 'rounds' | 'visits' } {
  const bound = next.bound ?? next.step;
  return { step: bound.id, max: next.max ?? bound.maxIterations, by: next.by ?? 'rounds' };
}

/** Why the chain stops, naming the step whose own limit it is. */
export function loopBoundText(next: StoppedLoop): string {
  const { step, max, by } = loopBoundOf(next);
  const times = `${max} ${max === 1 ? 'time' : 'times'}`;
  return by === 'visits'
    ? `This chain already ran step ${step} ${times}, its visit budget.`
    : `Step ${step} sent the work back ${times}, its own limit (rounds other steps started do not count).`;
}

/**
 * The round of a user pipeline's chain a step closed in. A code step and a
 * review carry it (`setTaskVerificationMeta`), and so does a merge or doc step
 * the daemon created for the chain (`chain_step_id`): the round the evaluator
 * chose, one more after a loop, whatever kinds the loop passes through
 * (merge A → merge B → merge A numbers its rounds too). A merge requeued to
 * repair what it erased keeps the round it was created in, not its attempt.
 * A merge or doc with no step (created by hand) stands on the latest round of
 * the chain: its latest code iteration, or a later review a person's decision
 * sent the work back to.
 */
export function chainRoundOf(task: TaskRow, rootId: string): number {
  if (task.type === 'merge' && task.chain_step_id) return task.iteration - mergeRepairsOf(task);
  if (task.type === 'code' || task.type === 'review' || task.chain_step_id) return task.iteration;
  const rounds = dbApi.listTasksByVerificationRoot(rootId)
    .filter((t) => t.type === 'code' || t.type === 'review')
    .map((t) => t.iteration);
  return Math.max(1, task.iteration, ...rounds);
}

/**
 * How many times a merge was already requeued to repair what it erased
 * (`merge-integrity.ts`, which adds one to its `iteration` each time). A merge
 * step of a user pipeline starts at the round of its chain, not at 1: that
 * round is the one of the step it follows, one more when it was sent back to.
 * With no step to read it from, the merge started at 1, as a built-in's does.
 */
export function mergeRepairsOf(merge: TaskRow): number {
  const { source, definition, rootId } = dbApi.chainDefinitionOf(merge);
  const previous = merge.chain_step_id && merge.parent_task_id ? dbApi.getTask(merge.parent_task_id) : undefined;
  let createdAt = 1;
  if (source === 'frozen' && !definition.builtin && rootId && previous) {
    const position = (task: TaskRow): number =>
      definition.steps.findIndex((step) => step.id === dbApi.chainStepOf(task, definition, rootId)?.id);
    createdAt = chainRoundOf(previous, rootId) + (position(merge) < position(previous) ? 1 : 0);
  }
  return Math.max(0, merge.iteration - createdAt);
}

// Parsing a review verdict lives in `review-verdict.ts`: it is shared with the
// dispatcher (dispatch gate for pre-created merge tasks). Re-exported here so
// existing imports keep working.
export { parseReviewVerdict };

async function diffSummary(task: TaskRow): Promise<{ stat: string; hasChanges: boolean } | null> {
  if (!task.worktree_path || !task.base_branch) return null;
  try {
    const r = await exec(
      'git',
      ['-C', task.worktree_path, 'diff', '--stat', `${task.base_branch}...HEAD`],
      { timeout: 5_000 },
    );
    const stat = r.stdout.trim();
    return { stat, hasChanges: stat.length > 0 };
  } catch {
    return null;
  }
}

/** Longest commit listing put into a review brief. */
const INTEGRATED_STAT_MAX_LINES = 200;

/** The coder's own commits on a branch its base already contains. */
type IntegratedWork = { start: string; head: string; count: number; stat: string };

/**
 * What a review reads when the coder merged the branch into its base and
 * `base...HEAD` is empty (TODO #1012): the first-parent commits since the
 * branch was created, never an empty diff. Null when the branch has none, or
 * when git cannot tell.
 */
async function integratedWork(task: TaskRow): Promise<IntegratedWork | null> {
  if (!task.worktree_path) return null;
  const work = await branchWorkAsync(task.worktree_path, task.branch_name);
  if (!work?.start || work.commits.length === 0) return null;
  try {
    const r = await exec(
      'git',
      ['-C', task.worktree_path, 'log', '--first-parent', '--no-merges', '--stat', '--format=%h %s',
        `${work.start}..${work.head}`],
      { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const lines = r.stdout.trim().split('\n');
    const stat = lines.length > INTEGRATED_STAT_MAX_LINES
      ? [...lines.slice(0, INTEGRATED_STAT_MAX_LINES), `… (${lines.length - INTEGRATED_STAT_MAX_LINES} more lines)`].join('\n')
      : lines.join('\n');
    return { start: work.start, head: work.head, count: work.commits.length, stat };
  } catch {
    return null;
  }
}

function projectOfTask(task: TaskRow): string | null {
  try {
    const cfg = loadConfig(task.agent_name);
    return taskProjectSlug(task, cfg);
  } catch {
    return null;
  }
}

/** Use the registered project root when seeding roles for an explicit project. */
function cwdOfTask(task: TaskRow): string | null {
  const projectCwd = task.project ? dbApi.getProjectRow(task.project)?.cwd : null;
  if (projectCwd) return projectCwd;
  try {
    return loadConfig(task.agent_name).cwd ?? null;
  } catch {
    return null;
  }
}

/** A chain is `strict_agent` when the task a step follows, or its root, is:
 *  every task it creates then carries the flag, and seeds no agent. */
export function isStrictChain(previous: TaskRow, root: TaskRow): boolean {
  return previous.strict_agent === 1 || root.strict_agent === 1;
}

/**
 * Resolves the agent to assign to an auto-generated `review`/`merge` task, with
 * a sane default: the roles.json `<type>.agent` override if there is one,
 * OTHERWISE the `<slug>.<role>` convention — the agent being seeded along the
 * way through resolveRoleAgent. That way a project WITHOUT roles.json still
 * gets a dedicated reviewer/merger instead of seeing the review skipped or the
 * merge falling back on the main agent. `cwd` is needed for the seed (host path
 * of the project root).
 */
export function roleAgentForProject(
  slug: string | null,
  cwd: string | null,
  taskType: TaskType,
  root: TaskRow | null = null,
  strict: boolean = root?.strict_agent === 1,
): string | null {
  if (!slug) return null;
  const role = roleForTaskType(taskType);
  let spec;
  try {
    spec = readRoles(slug.toLowerCase())[taskType];
  } catch {
    spec = undefined;
  }
  // A `strict_agent` chain only goes to agents the project already has: the
  // name is read without seeding anything, and a role nobody holds leaves the
  // child named on an agent that does not exist, which the dispatcher blocks
  // as unroutable until a person assigns it (TODO #1383).
  if (strict) return previewRoleAgent(slug, role, spec)?.agent ?? null;
  // A reviewer or merger seeded here runs for the pilot that ordered the job:
  // on its backend, not on Claude by default (TIM-0082).
  const inherit = root ? inheritedLlm(root.creator_mission_id) : null;
  return resolveRoleAgent(slug, role, { cwd, spec, inherit });
}

/**
 * Who a daemon-created step runs on: the agent the pipeline's step names,
 * else the agent of the project role it declares (`roleAgentForProject`).
 * A named agent is assigned as it is: whether it may still run in this
 * project is the dispatcher's to judge, never a silent fallback on the post.
 */
function stepRunnerFor(
  definition: PipelineDefinition, step: PipelineStep | undefined, kind: 'review' | 'merge',
  slug: string | null, cwd: string | null, root: TaskRow, strict: boolean,
): string | null {
  const runner = stepRunnerOf(definition, step, slug);
  if (runner) return runner;
  // A step run by an agent type with no agent of it in the project: created
  // on the root's agent, never on (nor seeding) a post's; the dispatcher
  // blocks it with the reason until a person adds one.
  if (step?.agentType !== undefined && !definition.builtin) return root.agent_name;
  return roleAgentForProject(slug, cwd, stepRoleOf(definition, step, kind), root, strict);
}

/**
 * The task that holds a chain's branch and worktree: its root when the root
 * wrote the worktree, as every root did; else, for a chain whose entry step
 * touches no repository or is a person's, its first code task that has one.
 */
function chainBranchOf(root: TaskRow): TaskRow {
  if (root.branch_name) return root;
  return dbApi.listTasksByVerificationRoot(root.id)
    .filter((t) => t.type === 'code' && t.branch_name)
    .sort((a, b) => a.iteration - b.iteration)[0] ?? root;
}

/**
 * The next round normally starts with a repair task. A redispatched coder
 * keeps the original task id, so only its review may carry iteration N+1.
 * Replaying the old refusal must not send another coder onto that branch.
 *
 * `hasChildTask(review, 'code')` used to stand here and counted ANY `code` task
 * whose `deps` held the review — including a series task an orchestrator
 * pre-wired behind it as a gate. Such a task is not a repair: it waits for the
 * chain to converge (merge-gate `codeChainGate`), so counting it left the chain
 * with no iteration and nothing to wake it (TODO #322, 2026-10-12).
 */
export function findNextIteration(review: TaskRow, rootId: string): TaskRow | undefined {
  const next = review.iteration + 1;
  return dbApi
    .listTasksByVerificationRoot(rootId)
    .find((t) => (t.type === 'code' || t.type === 'review') && t.iteration === next);
}

/** Tasks keep their first started_at across redispatches. Without a mission
 * there is no evidence of a new run, so keep all existing child reviews. */
function missionStart(task: TaskRow): number {
  return task.mission_id ? dbApi.getMission(task.mission_id)?.started_at ?? 0 : 0;
}

/**
 * The round a new review of this code task takes, or null when one already
 * covers this run. `cap` is the number of rounds the chain's pipeline allows:
 * the built-ins' constant, or none for a user pipeline whose evaluator holds
 * its own bound (`maxIterations` of the step).
 */
function reviewIteration(task: TaskRow, since: number, cap: number, stepId: string | null): number | null {
  if (dbApi.hasChildTask(task.id, 'review', since)) return null;

  const rootId = task.verification_root_id ?? task.id;
  // The root and its repairs share a branch. The sweep visits them by
  // priority, so an abandoned repair can otherwise claim the rerun's diff.
  if (rootId !== task.id) {
    const root = dbApi.getTask(rootId);
    if (root && missionStart(root) > (since || task.created_at)) return null;
  }

  const reviews = dbApi.listTasksByVerificationRoot(rootId).filter((t) => t.type === 'review');
  const pending = reviews.find((t) => t.status !== 'DONE');
  if (pending) {
    const reason = `[verification] code ${task.id} DONE but review ${pending.id} (${pending.status}) ` +
      `is already live on chain ${rootId} — skip (no second concurrent review)`;
    // A paused sibling cannot make progress. Let task-chain retry and escalate
    // instead of treating this code as terminal and sending it to the librarian.
    if (pending.status === 'BLOCKED') throw new Error(reason);
    console.warn(reason);
    return null;
  }

  let iteration = task.iteration;
  for (const review of reviews) {
    // Another review step of a user pipeline counts its own rounds. A review
    // with no recorded step (by hand, older chains) still counts.
    if (stepId && review.chain_step_id && review.chain_step_id !== stepId) continue;
    if (review.iteration < task.iteration) continue;
    if (review.created_at >= (since || task.created_at)) return null;
    // A refusal at the same iteration would still veto the new merge.
    iteration = Math.max(iteration, review.iteration + 1);
  }
  if (iteration > cap) {
    throw new Error(`[verification] code ${task.id}: chain ${rootId} reached the cap of ${cap} reviews`);
  }
  return iteration;
}

// Reconciliation bypasses task-chain's lock. If it gets here first, closure
// must wait for the review before deciding whether the batch is complete.
const reviewsInFlight = new Map<string, Promise<void>>();

function handleCodeDone(task: TaskRow, resolved?: ChainDefinition, reconcile = false): Promise<void> {
  const pending = reviewsInFlight.get(task.id);
  if (pending) return pending;
  const creation = createReviewIfNeeded(task, resolved, reconcile).finally(() => { reviewsInFlight.delete(task.id); });
  reviewsInFlight.set(task.id, creation);
  return creation;
}

async function createReviewIfNeeded(task: TaskRow, resolved: ChainDefinition | undefined, reconcile: boolean): Promise<void> {
  const chain = chainOf(task, resolved);
  // Without a frozen copy a code task reads its own `pipeline`, as it always
  // did (a repair iteration carries the root's).
  const definition = definitionOf(chain, task.pipeline);
  // A step carrying `approved_by_human` goes on only once a person approved
  // it (`task-chain.ts` holds the chain until then).
  const next = nextStep(definition, {
    step: stepOfTask(task, definition, chain), outcome: 'pass', iteration: task.iteration,
    approval: approvalStateOf(task), counts: countsOf(task, chain.rootId, definition),
  });
  // A user pipeline may merge right after its code step. No built-in does, so
  // their path below is unchanged.
  if (spawnsNext(next, 'merge')) {
    if (!(await handleCodeToMerge(task, next.step, next.iteration))) await askPersonPastSkippedBranch(task, chain, definition);
    return;
  }
  // A user pipeline may also lead from a code step to another code step, or
  // loop back to an earlier one: the same branch, a new round of work.
  if (spawnsNext(next, 'code') || (next.kind === 'waiting' && next.reason === 'max_iterations')) {
    await followStep(task, chain, definition, next);
    return;
  }
  // A person's step after the code step is asked whatever the branch holds:
  // its sign-off is what the pipeline requires, not a reading of a diff. A
  // code step with no changes, outside Git or marked merged still leads to
  // it, and its chain's dependents wait for its pass (`merge-gate.ts`).
  if (next.kind === 'spawned' && isHumanStepKind(next.step.kind)) {
    await followStep(task, chain, definition, next);
    return;
  }
  // A step that touches no repository follows whatever the branch holds: it
  // reads the chain's handover, not a diff.
  if (next.kind === 'spawned' && next.step.kind === 'chore') {
    await followStep(task, chain, definition, next);
    return;
  }
  // "Code only" pipelines (daytime mode): their definition has no review after
  // the code step. The user explicitly asked for neither a review nor a
  // verification loop. This is the ONLY automatic path to BLOCKED (iteration
  // cap): cutting it here also cuts automatic blocking, which is exactly what
  // the mode intends.
  if (!spawnsNext(next, 'review')) {
    console.log(`[verification] code ${task.id} pipeline=${task.pipeline} — skip review`);
    return;
  }
  // Marked merged by hand (TIM-0109): reviewing a branch already integrated
  // would only start a chain nobody needs.
  if (task.merged_commit_sha) {
    console.log(`[verification] code ${task.id} marked merged (${task.merged_commit_sha}) — skip review`);
    await askPersonPastSkippedBranch(task, chain, definition);
    return;
  }

  const since = missionStart(task);
  const roundCap = definition.builtin ? next.step.maxIterations : Number.POSITIVE_INFINITY;
  const roundStep = definition.builtin ? null : next.step.id;
  if (reviewIteration(task, since, roundCap, roundStep) === null) return;
  if (reconcile) console.warn(`[verification] reconcile: code ${task.id} DONE with no review → catch-up`);

  const diff = await diffSummary(task);
  // An empty `base...HEAD` may only mean the coder merged the branch already:
  // its commits are then reviewed from where the branch started.
  const integrated = diff && !diff.hasChanges ? await integratedWork(task) : null;
  if (!diff || (!diff.hasChanges && !integrated)) {
    console.log(`[verification] code ${task.id} DONE with no diff — skip review`);
    await askPersonPastSkippedBranch(task, chain, definition);
    return;
  }

  // The live handler, the sweep, a manual review or another code task of the
  // chain can all win while git runs. Keep this check and the insert in the
  // same synchronous turn.
  const current = dbApi.getTask(task.id);
  if (current?.status !== 'DONE' || current.mission_id !== task.mission_id || current.merged_commit_sha) return;
  const reviewed = reviewIteration(current, since, roundCap, roundStep);
  if (reviewed === null) return;
  // The round the evaluator chose: the code step's own on a forward arrow (a
  // built-in's, unchanged), one more when a code step leads back to an earlier
  // review, so a loop through it counts its rounds and meets its bound. A
  // redispatched coder keeps its task id: its review then takes a later round.
  const iteration = Math.max(next.iteration, reviewed);

  const project = projectOfTask(task);
  const rootId = task.verification_root_id ?? task.id;
  const root = dbApi.getTask(rootId) ?? task;
  const strict = isStrictChain(task, root);
  // The project role the pipeline's review step declares (`review` for a built-in).
  const reviewer = stepRunnerFor(definition, next.step, 'review', project, cwdOfTask(task), task, strict);
  if (!reviewer) {
    console.warn(`[verification] code ${task.id}: project slug not found (agent=${task.agent_name}) — skip review`);
    // A built-in keeps skipping, as it always did. A pipeline someone wrote
    // asks for this review, so its chain says why it stops.
    if (!definition.builtin) {
      blockWithoutReview(root, next.step, task, 'no reviewer was found for this task\'s project',
        daemonMessage('chain_review_no_reviewer', { step: next.step.id, taskId: task.id }));
    }
    return;
  }

  const reviewId = randomUUID();
  const description = [
    // The chain's round, which only a built-in's one loop bounds.
    `Automatic review of code task [${task.id}] (iteration ${iteration}${definition.builtin ? `/${next.step.maxIterations}` : ''}).`,
    ``,
    `Branch: \`${task.branch_name ?? '?'}\` (base \`${task.base_branch ?? '?'}\`)`,
    `Worktree: \`${task.worktree_path ?? '?'}\``,
    ``,
    ...(integrated
      ? [
          `## Branch already merged into \`${task.base_branch ?? '?'}\``,
          `The coder merged this branch into its base already, so \`git diff ${task.base_branch ?? '<base>'}...HEAD\` is empty.`,
          `Review the coder's ${integrated.count} own commit(s) instead, from where the branch started:`,
          '```bash',
          `git log -p --first-parent --no-merges ${integrated.start}..${integrated.head}`,
          '```',
          ``,
          `## Coder's commits (stat)`,
          '```',
          integrated.stat,
          '```',
        ]
      : [
          `## Diff (stat)`,
          '```',
          diff.stat,
          '```',
        ]),
    ``,
    `## Original mission (root ${rootId})`,
    root.description ?? root.title,
    // How a built-in review closes. A review of a user pipeline closes on its
    // own step's contract instead, which the dispatcher writes among the
    // closing rules (`stepClosingRules`): its verdict field and values are the
    // pipeline's, not these.
    ...(definition.builtin ? [
      ``,
      `## Expected format for your \`timon task done --comment\``,
      `**FIRST LINE MANDATORY, in plain text** (it alone carries the verdict — it survives any truncation):`,
      '```',
      `verdict: pass`,
      '```',
      `or \`verdict: changes_requested\`. The JSON details below are optional (the verdict does NOT depend on them):`,
      '```json',
      `{`,
      `  "findings": ["finding 1", "finding 2"],`,
      `  "suggested_fixes": "actionable instructions for the coder if changes_requested, otherwise empty"`,
      `}`,
      '```',
      `If the comment is long, pass it via \`--comment-file PATH\` or \`--comment-stdin\` rather than as an inline shell argument (avoids quoting truncation).`,
      `If \`changes_requested\`, the coder will be respawned automatically with your \`suggested_fixes\` injected into its prompt — be precise and actionable.`,
    ] : []),
  ].join('\n');

  dbApi.createTask(reviewId, `review iter:${iteration} — ${root.title}`, reviewer, {
    description,
    priority: Math.max(root.priority, 4),
    deps: [task.id],
    type: 'review',
    // The explicit slug propagates down the chain: without inheritance the
    // child would fall back on the agent and lose role resolution.
    project: root.project,
    // The base is part of the job too: the review carries it for the brief and
    // the merge that follows inherits it from the root.
    baseBranch: task.base_branch ?? root.base_branch,
    // How the chain lands is frozen on its first task and travels with it: a
    // project setting changed mid-way must not split one chain in two modes.
    integrationMode: task.integration_mode ?? root.integration_mode ?? null,
    baseRef: task.base_ref ?? root.base_ref ?? null,
    // Same for the job: a review belonging to no series would escape the
    // fallback plan and its returns would have no pilot.
    seriesId: root.series_id,
    // The group of volets too: it is what picks the review's LLM (TODO #433).
    planGroup: root.plan_group,
    // And the batch: outside it, the batch looked finished between the last
    // code's closure and its review, so the end-of-batch recap left before any
    // review or merge had run (TODO #521).
    groupId: root.group_id,
    creatorMissionId: root.creator_mission_id,
    parentTaskId: task.id,
    chainStepId: next.step.id,
    strictAgent: strict,
  });
  dbApi.setTaskVerificationMeta(reviewId, iteration, rootId);
  console.log(
    `[verification] code ${task.id} DONE → review ${reviewId} (iter ${iteration}, reviewer=${reviewer})`,
  );
  // A chain created outside a mission (a `curl`, the board) has no pilot: its
  // returns go nowhere and the series roles do not apply (TODO #1013).
  if (!root.series_id) {
    console.warn(
      `[verification] review ${reviewId} chained from ${rootId}, which belongs to no series: ` +
      `no pilot gets its returns (attach it: timon task attach ${rootId} --series <pilot mission>)`,
    );
  }
  const created = dbApi.getTask(reviewId);
  if (created) warnSandboxCascadeAhead(created);
}

/** Review approved → creates the `merge` task that integrates the branch into
 *  main. Closes the code → review → merge → doc chain (the doc task is then
 *  created by doc-task.ts when the merge is DONE). Idempotent: skipped if a
 *  merge already depends on this review. Synchronous, so a person's decision
 *  can create it in the same run (`chain-approval-flow.ts`). `iteration` is
 *  the round the evaluator chose for it, recorded on a user pipeline's merge
 *  (`chainRoundOf`); a built-in's merge row stays as it always was. */
export function spawnMergeStep(review: TaskRow, step: PipelineStep, iteration?: number): void {
  if (dbApi.hasChildTask(review.id, 'merge')) {
    console.log(`[verification] review ${review.id} pass → merge already exists, skip`);
    return;
  }
  const chain = chainOf(review);
  // `review` is the step the merge follows: a passing review, or, in a user
  // pipeline, the code task itself (no review before its merge) or any other
  // step whose transition leads to a merge. Only the first line of the brief
  // and the log tell them apart.
  const rootId = review.verification_root_id ?? chain.rootId ?? review.id;
  const after = review.type === 'code'
    ? `Automatic merge: code task [${review.id}] finished, and its pipeline merges with no review before. The branch was produced by code task [${review.verification_root_id ?? review.id}].`
    : review.type !== 'review'
      ? `Automatic merge: ${review.type} task [${review.id}] finished, and its pipeline merges after it. The branch was produced by code task [${rootId}].`
      : null;
  const root = dbApi.getTask(rootId) ?? review;
  const project = projectOfTask(review);
  // Sane default: the project's merge role (roles.json) or the {slug}.merger
  // convention seeded on the fly; falls back on the root's agent only if the
  // slug cannot be found (the root's cwd is the project root for the seed).
  // The project role the pipeline's merge step declares (`merge` for a built-in).
  const mergeDefinition = definitionOf(chain, root.pipeline);
  const strict = isStrictChain(review, root);
  const merger = stepRunnerFor(mergeDefinition, step, 'merge', project, cwdOfTask(root), root, strict) ?? root.agent_name;

  const branch = chainBranchOf(root).branch_name ?? review.branch_name ?? '?';
  // Known base only: a null stays null so the dispatcher's fallback is the one
  // that decides, rather than a 'main' this task never had.
  const knownBase = root.base_branch ?? review.base_branch ?? null;
  const base = knownBase ?? 'main';
  const mergeId = randomUUID();
  const description = [
    after ?? `Automatic merge: review [${review.id}] approved (verdict pass) the branch produced by code task [${rootId}].`,
    ``,
    `**Branch to integrate**: \`${branch}\` → \`${base}\``,
    ``,
    `## What to do`,
    `1. From YOUR worktree (the dispatcher created a dedicated one for you — see`,
    `   the "Where you integrate" section at the end of the brief), integrate`,
    `   \`${branch}\` and resolve conflicts sensibly. NEVER work in the main repo:`,
    `   \`git merge --no-ff -m "${integrateMergeMessage(base)}" ${branch}\``,
    `2. Check that the typecheck passes (orchestrator/ and app/ if touched) before finishing: a package's`,
    `   own \`npm run typecheck\` when it has one (its pre-step generates files git ignores, missing from`,
    `   a fresh worktree), otherwise \`npx tsc --noEmit\`. A type error is never "pre-existing" without proof on the base.`,
    `3. Move \`${base}\` with the command given at the end of the brief (by reference, never a`,
    `   fast-forward of the main repo's HEAD), read it back, then take the FULL sha (40 hex)`,
    `   for \`timon task done --merged-sha\`.`,
    `4. Non-trivial conflict or broken build → do NOT force it: leave the task BLOCKED with the reason (the orchestrator will escalate).`,
    `5. Never delete a file your branch does not ask to delete: an automatic`,
    `   check detects it and will hand the task back to you for repair.`,
    `6. The daemon checks the merge before accepting DONE: \`${branch}\` must be in \`${base}\``,
    `   and the sha must contain it. If the branch was already in \`${base}\` before you`,
    `   started (\`git merge-base --is-ancestor ${branch} ${base}\` succeeds), there is nothing`,
    `   to merge: close with the full sha of \`git rev-parse ${branch}\`.`,
    ``,
    `Merge commits carry an explicit English message (\`-m\`) with no task or mission id, and no mention of Claude/Anthropic/Co-Authored-By: git's default message names the task branch, which a public repository's commit-msg hook refuses.`,
  ].filter(Boolean).join('\n');

  dbApi.createTask(mergeId, `merge — ${root.title}`, merger, {
    description,
    priority: Math.max(root.priority, 3),
    deps: [review.id],
    type: 'merge',
    project: root.project,
    // Without it the merger advanced the repo's ACTIVE branch (18/10/2026: four
    // merges about to land on a feature branch instead of `main`).
    baseBranch: knownBase,
    integrationMode: root.integration_mode ?? review.integration_mode ?? null,
    baseRef: root.base_ref ?? review.base_ref ?? null,
    seriesId: root.series_id,
    planGroup: root.plan_group,
    groupId: root.group_id,
    creatorMissionId: root.creator_mission_id,
    parentTaskId: review.id,
    chainStepId: step.id,
    strictAgent: strict,
  });
  if (iteration !== undefined && !mergeDefinition.builtin) dbApi.setTaskIteration(mergeId, iteration);
  console.log(after
    ? `[verification] ${review.type} ${review.id} DONE → merge ${mergeId} (merger=${merger}, no review right before it)`
    : `[verification] review ${review.id} pass → merge ${mergeId} (merger=${merger})`);
  const created = dbApi.getTask(mergeId);
  if (created) warnSandboxCascadeAhead(created);
}

/**
 * A code step a user pipeline merges right after (no review in between). The
 * code kind's own behaviours still apply, as before a review: nothing after a
 * branch already marked merged, nothing for a branch with no changes (the
 * chain ends there, and the doc follows if the pipeline has one), no second
 * merge on the same code task.
 */
/** False when the merge is skipped for want of anything to merge (marked
 *  merged, no Git, no changes); true when it exists or was created. */
async function handleCodeToMerge(task: TaskRow, step: PipelineStep, iteration: number): Promise<boolean> {
  if (dbApi.hasChildTask(task.id, 'merge')) return true;
  if (task.merged_commit_sha) {
    console.log(`[verification] code ${task.id} marked merged (${task.merged_commit_sha}) — skip merge`);
    return false;
  }
  const diff = await diffSummary(task);
  const integrated = diff && !diff.hasChanges ? await integratedWork(task) : null;
  if (!diff || (!diff.hasChanges && !integrated)) {
    console.log(`[verification] code ${task.id} DONE with no diff — skip merge`);
    return false;
  }
  spawnMergeStep(task, step, iteration);
  return true;
}

/**
 * A code step whose branch steps (its review, its merge) were skipped for
 * want of anything to work on still asks the person's step they lead to on
 * `pass` (`personPastBranchSteps`): the chain's dependents wait for that
 * sign-off (`merge-gate.ts`), and nothing else would ever open it. The
 * skipped steps never ran, so none is asked for an approval; the person's
 * step is bounded by its visit budget as on any transition. True when the
 * step is open (now or already).
 */
async function askPersonPastSkippedBranch(task: TaskRow, chain: ChainDefinition, definition: PipelineDefinition): Promise<boolean> {
  const past = personPastBranchSteps(definition, stepOfTask(task, definition, chain));
  if (!past) return false;
  const next = nextStep(definition, {
    step: past.from, outcome: 'pass', iteration: task.iteration,
    approval: 'approved', counts: countsOf(task, chain.rootId, definition),
  });
  console.log(`[verification] code ${task.id}: nothing to review or merge — on to the person's step ${past.person.id}`);
  return followStep(task, chain, definition, next);
}

async function handleReviewDone(task: TaskRow, resolved?: ChainDefinition): Promise<void> {
  if (!task.verification_root_id) {
    // A review created by hand carries no chain: nothing to iterate or merge.
    console.log(`[verification] review ${task.id} DONE outside a verification chain (no verification_root_id) — skipped`);
    return;
  }
  const chain = chainOf(task, resolved);
  // Without a frozen copy, a chain review reads no pipeline at all, as it
  // always did: it merges on `pass` and loops on `changes_requested`, which
  // is the default pipeline's definition.
  const definition = definitionOf(chain, DEFAULT_PIPELINE);
  const step = stepOfTask(task, definition, chain);
  const counts = countsOf(task, chain.rootId, definition);
  const parsed = parseReviewVerdict(task.done_comment);
  // A review a step run by an agent type stands for decides on its pass rule:
  // one that passes on its contract passes once DONE.
  const outcome = stepOutcome('review', task, step);
  if (outcome === 'pass') {
    const next = nextStep(definition, { step, outcome, iteration: task.iteration, approval: approvalStateOf(task), counts });
    if (spawnsNext(next, 'merge')) {
      spawnMergeStep(task, next.step, next.iteration);
      return;
    }
    // A user pipeline may lead a passing review to another review, or back
    // to a code step: the generic path, as after any other step.
    if (await followStep(task, chain, definition, next)) return;
    console.log(`[verification] review ${task.id} pass → no merge step in pipeline ${definition.id} — skipped`);
    return;
  }
  // An unreadable verdict is the review kind's own behaviour (the evaluator
  // only says the chain waits): the review goes BLOCKED, whatever the pipeline.
  if (outcome === 'unreadable') {
    // Before: a silent `return` → the review stayed DONE and the chain died
    // quietly (no merge, no respawn, no escalation): the most common stall
    // (a reviewer writing prose instead of JSON). We now move the review to
    // BLOCKED → emits task_blocked → the wake loop wakes the orchestrator
    // (which can re-drive or escalate to the user). Never silent again.
    const excerpt = (task.done_comment ?? '(empty)').slice(0, 300);
    const reason =
      `Review verdict not parsable in done_comment (expected: JSON {"verdict":"pass"|"changes_requested",...}). ` +
      `done_comment received: ${excerpt}`;
    // `none`, not the English placeholder: the webview words an empty comment itself.
    const shown = task.done_comment ? excerpt : 'none';
    console.warn(`[verification] review ${task.id} verdict not parsable → BLOCKED (escalated through wake)`);
    dbApi.updateTaskStatus(task.id, 'BLOCKED', {
      blockedReason: reason,
      blockedReasonCode: daemonMessage('review_verdict_unparsable', { excerpt: shown }),
    });
    notifyUser(
      `Review with no usable verdict: ${task.title}`,
      `Review ${task.id} closed without a parsable JSON verdict, so the code→review→merge chain cannot continue.\n\n${reason}\n\nRe-trigger the review or decide manually (merge / new code iteration).`,
      {
        taskId: task.id,
        fromMission: task.mission_id,
        message: daemonMessage('review_verdict_unusable', { title: task.title, taskId: task.id, excerpt: shown }),
      },
    );
    return;
  }

  const rootId = task.verification_root_id;
  const root = dbApi.getTask(rootId);
  if (!root) {
    // Thrown, not returned: a silent exit let task-chain mark the chain DONE
    // with no iteration created. The throw keeps it replayable and, after
    // MAX_CHAIN_ATTEMPTS, escalates it (CHAIN_FAILED + notification).
    console.error(`[verification] review ${task.id} changes_requested → skipped: chain root ${rootId} no longer exists`);
    throw new Error(`review ${task.id} requested changes but its chain root ${rootId} no longer exists — no iteration can be created`);
  }
  const nextIter = task.iteration + 1;
  const next = nextStep(definition, { step, outcome, iteration: task.iteration, counts });

  // Past the loop's bound the chain waits for a person: the ROOT goes BLOCKED,
  // a behaviour of the built-in loop, not of the review that hit the cap.
  if (next.kind === 'waiting') {
    const { step: bound, max, by } = loopBoundOf(next);
    const reason = [
      definition.builtin
        ? `Verification loop: cap of ${max} iterations reached without a 'pass' verdict.`
        : loopBoundText(next),
      ``,
      `Last review: ${task.id}`,
      `Last feedback:`,
      parsed.feedback ?? '(none)',
      ``,
      `This chain runs no further review round, and this task cannot be moved back to Pending.`,
      CAP_WAY_OUT,
    ].join('\n');
    dbApi.updateTaskStatus(rootId, 'BLOCKED', {
      blockedReason: reason,
      blockedReasonCode: daemonMessage('verification_cap_reached', {
        bound: definition.builtin ? 'loop' : by, step: bound, max, reviewId: task.id, feedback: parsed.feedback || 'none',
      }),
    });
    console.warn(
      `[verification] root ${rootId} → BLOCKED (cap ${max} reached on step ${bound}, review ${task.id})`,
    );
    return;
  }
  const feedback = {
    heading: `## Reviewer feedback (iter ${task.iteration} → ${nextIter})`,
    body: parsed.feedback ?? '(the reviewer provided no suggested_fixes — read their done_comment)',
  };
  if (!spawnsNext(next, 'code')) {
    // A user pipeline may send a refused review to another review, or on to
    // a merge: the generic path, with the reviewer's feedback.
    if (await followStep(task, chain, definition, next, feedback)) return;
    console.log(`[verification] review ${task.id} changes_requested → no repair step in pipeline ${definition.id} — skipped`);
    return;
  }

  const existing = findNextIteration(task, rootId);
  if (existing) {
    console.log(
      `[verification] review ${task.id} changes_requested → skipped: iteration ${nextIter} ` +
      `already exists (${existing.id}, ${existing.status})`,
    );
    return;
  }

  spawnRepairIteration(task, root, chain, feedback, next);
}

/**
 * The next step of a chain that is not one of the paths above: a step of a
 * user pipeline's free graph (a review after a review, a code step reached
 * forward or by a `pass` loop, a merge after any step), or a loop past its
 * bound. Creates that step after `task`, once (a replay finds it), or hands a
 * loop past its bound to the pilot by blocking the chain's root, as the
 * review cap does. False when it has nothing to do with `next` (the chain
 * ended, waits for a person, or leads to a doc, which `doc-task.ts` creates).
 */
async function followStep(
  task: TaskRow,
  chain: ChainDefinition,
  definition: PipelineDefinition,
  next: ChainNext,
  feedback?: { heading: string; body: string },
): Promise<boolean> {
  const rootId = chain.rootId;
  if (!rootId) return false;
  const root = dbApi.getTask(rootId);
  if (!root) {
    console.warn(`[verification] ${task.type} ${task.id}: chain root ${rootId} no longer exists — no next step`);
    return false;
  }
  if (next.kind === 'waiting') {
    if (next.reason !== 'max_iterations') return false;
    blockAtLoopBound(task, root, next);
    return true;
  }
  if (next.kind !== 'spawned') return false;
  if (dbApi.hasStepChild(task.id, next.step.id)) {
    console.log(`[verification] ${task.type} ${task.id} → step ${next.step.id} already created, skip`);
    return true;
  }
  if (next.step.kind === 'merge') {
    spawnMergeStep(task, next.step, next.iteration);
    return true;
  }
  if (next.step.kind === 'code') {
    spawnRepairIteration(task, root, chain, feedback ?? {
      heading: `## Previous step (${task.type} ${task.id})`,
      body: `The ${task.type} step before this one finished; carry on the work of this step.`,
    }, next);
    return true;
  }
  if (next.step.kind === 'review') {
    spawnReviewRound(task, root, chain, next.iteration, feedback ?? null, next.step);
    return true;
  }
  if (isHumanStepKind(next.step.kind)) {
    // A person's step: its task waits for its assignee, never an agent.
    openHumanStep(task, root, next.step, next.iteration);
    return true;
  }
  if (next.step.kind === 'chore') {
    spawnAgentStep(task, root, definition, next.step, next.iteration, feedback);
    return true;
  }
  return false;
}

/**
 * A step run by an agent type that touches no repository (`repository:
 * none`), created after `task` in round `iteration` of the chain rooted at
 * `root`: a chore of the chain, on the least busy agent of its type in the
 * project (the dispatcher reads it again at dispatch, and blocks the task
 * when the project has none). Its brief is the chain's context: the original
 * mission and what the step before handed over (`feedback`, a person's form
 * included); the dispatcher adds the step's instructions, its contract and
 * the previous step's output (`stepInstructionsDirective`, `stepClosingRules`,
 * `stepHandoverData`), never the code or review boilerplate. The caller has
 * checked the visit budget and that the step does not follow `task` yet.
 */
export function spawnAgentStep(
  task: TaskRow,
  root: TaskRow,
  definition: PipelineDefinition,
  step: PipelineStep,
  iteration: number,
  feedback?: { heading: string; body: string },
): string {
  const project = projectOfTask(root);
  const runner = stepRunnerOf(definition, step, project, { chosen: root.agent_name, iteration }) ?? root.agent_name;
  const id = randomUUID();
  const description = [
    `Step \`${step.id}\` of the chain of [${root.id}] "${root.title}" (round ${iteration}). It follows ${task.type} task [${task.id}].`,
    ``,
    `## Original mission (root ${root.id})`,
    root.description ?? root.title,
    ...(feedback ? [``, `---`, feedback.heading, feedback.body] : []),
  ].join('\n');
  dbApi.createTask(id, `${step.id} — ${root.title}`, runner, {
    description,
    priority: root.priority,
    deps: [task.id],
    type: 'chore',
    project: root.project,
    baseBranch: root.base_branch,
    integrationMode: root.integration_mode ?? null,
    baseRef: root.base_ref ?? null,
    seriesId: root.series_id,
    planGroup: root.plan_group,
    groupId: root.group_id,
    creatorMissionId: root.creator_mission_id,
    parentTaskId: task.id,
    chainStepId: step.id,
    strictAgent: isStrictChain(task, root),
  });
  dbApi.setTaskVerificationMeta(id, iteration, root.id);
  console.log(`[verification] ${task.type} ${task.id} → step ${step.id}: chore ${id} (agent type ${step.agentType ?? '?'}, runner=${runner})`);
  return id;
}

/**
 * A loop past its bound: the chain's ROOT goes BLOCKED with the step and the
 * bound, and its pilot hears it through the block, exactly as when a review
 * reaches its cap. A person lifts it by moving the root off BLOCKED.
 */
function blockAtLoopBound(task: TaskRow, root: TaskRow, next: Extract<ChainNext, { kind: 'waiting' }>): void {
  if (root.status === 'BLOCKED') return;
  const { step, max, by } = loopBoundOf(next);
  dbApi.updateTaskStatus(root.id, 'BLOCKED', {
    blockedReason: `${loopBoundText(next)} The chain stopped after ${task.type} ${task.id}. `
      + 'Human intervention required — unblock manually after review.',
    blockedReasonCode: daemonMessage('chain_loop_bound_reached', { step, max, bound: by, taskId: task.id }),
  });
  console.warn(`[verification] root ${root.id} → BLOCKED (${by} of step ${step}: ${max})`);
}

/**
 * A new round of a chain's code step `at.step`, at iteration `at.iteration`,
 * created after `task` (the review that requested changes, or any step whose
 * transition leads to a code step): the root's brief with `feedback` under
 * it, on the same branch and worktree, with the LLM and lineage of the job.
 * The caller has checked the loop's bound and that the round does not exist
 * yet.
 */
export function spawnRepairIteration(
  task: TaskRow,
  root: TaskRow,
  chain: ChainDefinition,
  feedback: { heading: string; body: string },
  at: { step: PipelineStep; iteration: number },
): string {
  const rootId = root.id;
  const nextIter = at.iteration;
  // The code iteration this review judged, not the root: a pilot that re-routed
  // iter:N by hand (kanban_update) means iter:N+1 to keep that choice.
  let reviewDeps: string[] = [];
  try { reviewDeps = JSON.parse(task.deps) as string[]; } catch { /* root below */ }
  const reviewed = reviewDeps
    .map((id) => dbApi.getTask(id))
    .find((t): t is TaskRow => t?.type === 'code');
  const llmSource = reviewed ?? root;

  const codeId = randomUUID();
  // The chain's branch: the root's, or, when the root wrote none (its entry
  // step touches no repository), the first code task's. None yet: this step
  // is the first to write, and the dispatcher creates its worktree.
  const holder = chainBranchOf(root);
  const description = [
    root.description ?? '',
    ``,
    `---`,
    feedback.heading,
    feedback.body,
    ``,
    holder.branch_name || root.type === 'code'
      ? `You are working on the same branch \`${holder.branch_name ?? '?'}\` and the same worktree as the previous version. Amend or extend the existing commits to answer the points raised.`
      : 'You are the first step of this chain to write in the repository: the dispatcher gives you the chain\'s own branch and worktree.',
  ].join('\n');

  // The code step's named agent, or the agent of its type `stepRunnerOf`
  // picks, when it has one: the iteration is that step again, and the
  // dispatcher routes it there in any case.
  const coder = stepRunnerOf(definitionOf(chain, root.pipeline), at.step, projectOfTask(root), {
    chosen: root.agent_name, iteration: nextIter,
  }) ?? root.agent_name;
  dbApi.createTask(codeId, `${root.title} [iter:${nextIter}]`, coder, {
    description,
    priority: root.priority,
    deps: [task.id],
    type: 'code',
    project: root.project,
    seriesId: root.series_id,
    creatorMissionId: root.creator_mission_id,
    parentTaskId: task.id,
    strictAgent: isStrictChain(task, root),
    // The LLM chosen for the job is part of the job, like its worktree: without
    // this, iter:2 silently fell back to the role/agent model mid-job (task
    // 1a25fadc, 2026-09-17). Review and merge children deliberately do NOT
    // inherit these — they resolve on their own role/series pair, which is how
    // code and review run on different LLMs.
    backendOverride: llmSource.backend_override,
    modelOverride: llmSource.model_override,
    fallbackBackendOverride: llmSource.fallback_backend_override,
    fallbackModelOverride: llmSource.fallback_model_override,
    permissionModeOverride: llmSource.permission_mode_override,
    // Batch and pipeline are the job's lineage, like project and series: an
    // iteration outside the group lets the end-of-batch recap fire while it
    // still runs, and a null pipeline would silently mean 'full'.
    groupId: root.group_id,
    planGroup: root.plan_group,
    pipeline: iterationPipeline(root, chain),
    baseBranch: root.base_branch,
    integrationMode: root.integration_mode ?? null,
    baseRef: root.base_ref ?? null,
    chainStepId: at.step.id,
  });
  dbApi.setTaskVerificationMeta(codeId, nextIter, rootId);
  // Pre-fills the worktree → the dispatcher sees the columns are already set
  // and reuses them as is (see the idempotent branch of resolveWorktree),
  // instead of creating a new branch for this task.
  if (holder.worktree_path && holder.branch_name && holder.base_branch) {
    dbApi.setTaskWorktree(codeId, holder.worktree_path, holder.branch_name, holder.base_branch);
  }
  console.log(`[verification] ${task.type} ${task.id} ${leftAs(task, definitionOf(chain, root.pipeline), chain)} → code ${codeId} (iter ${nextIter})`);
  return codeId;
}

/** How a finished step left, for the log and the next brief. Read from its
 *  outcome, never from the feedback it hands over: a person's step hands over
 *  what they wrote whether they agreed or not. */
function leftAs(
  task: TaskRow, definition: PipelineDefinition, chain: ChainDefinition,
): 'passed' | 'timed out' | 'changes_requested' | 'sent back' | 'finished' {
  if (approvalStateOf(task) === 'changes_requested') return 'sent back';
  const step = stepOfTask(task, definition, chain);
  if (!step) return 'finished';
  switch (chainStepOutcome(step.kind, task, step)) {
    case 'pass': return 'passed';
    case 'timeout': return 'timed out';
    case 'fail': return task.type === 'review' ? 'changes_requested' : 'sent back';
    default: return 'finished';
  }
}

/**
 * A new review of a chain's latest code iteration, at `iteration`, for the
 * review step `step`, created after `previous`: a later step sent back to the
 * review step (a merge whose `fail` transition leads there, with the
 * person's or reviewer's `feedback`), or, in a user pipeline, any step whose
 * transition leads to a review (a review after a passing review, no
 * feedback). It depends on that code iteration and on `previous`, carries
 * `feedback` under the root's brief, and closes on its step's own contract
 * (`stepClosingRules`). Null when the chain has no code task to review or no
 * reviewer can be resolved: the chain cannot go on, so its root is then
 * BLOCKED with the reason. The caller has checked the loop's bound and that
 * this round does not exist.
 */
export function spawnReviewRound(
  previous: TaskRow,
  root: TaskRow,
  chain: ChainDefinition,
  iteration: number,
  feedback: { heading: string; body: string } | null,
  step: PipelineStep,
): string | null {
  const code = dbApi.listTasksByVerificationRoot(root.id)
    .concat(root)
    .filter((t) => t.type === 'code' && t.status === 'DONE')
    .sort((a, b) => b.iteration - a.iteration)[0];
  if (!code) {
    blockWithoutReview(root, step, previous, 'the chain has no finished code task to review',
      daemonMessage('chain_review_no_code', { step: step.id, taskId: previous.id }));
    return null;
  }
  const definition = definitionOf(chain, root.pipeline);
  const strict = isStrictChain(previous, root);
  const reviewer = stepRunnerFor(definition, step, 'review', projectOfTask(code), cwdOfTask(code), root, strict);
  if (!reviewer) {
    blockWithoutReview(root, step, previous, 'no reviewer was found for this task\'s project',
      daemonMessage('chain_review_no_reviewer', { step: step.id, taskId: previous.id }));
    return null;
  }
  const left = leftAs(previous, definition, chain);
  const reviewId = randomUUID();
  const description = [
    left === 'changes_requested' || left === 'sent back'
      ? `Review of code task [${code.id}] again (iteration ${iteration}): a later step of the chain was sent back to this review.`
      : `Review of code task [${code.id}] (iteration ${iteration}): the ${previous.type} step before this one, task [${previous.id}], finished.`,
    ``,
    `Branch: \`${code.branch_name ?? root.branch_name ?? '?'}\` (base \`${code.base_branch ?? root.base_branch ?? '?'}\`)`,
    `Worktree: \`${code.worktree_path ?? root.worktree_path ?? '?'}\``,
    ``,
    `## Original mission (root ${root.id})`,
    root.description ?? root.title,
    ...(feedback ? [
      ``,
      `---`,
      feedback.heading,
      feedback.body,
    ] : []),
  ].join('\n');
  dbApi.createTask(reviewId, `review iter:${iteration} — ${root.title}`, reviewer, {
    description,
    priority: Math.max(root.priority, 4),
    deps: [code.id, previous.id],
    type: 'review',
    project: root.project,
    baseBranch: code.base_branch ?? root.base_branch,
    integrationMode: code.integration_mode ?? root.integration_mode ?? null,
    baseRef: code.base_ref ?? root.base_ref ?? null,
    seriesId: root.series_id,
    planGroup: root.plan_group,
    groupId: root.group_id,
    creatorMissionId: root.creator_mission_id,
    // The step it follows: the dependency gate reads from it that this round
    // is the chain's own, whatever else it depends on (`ownChainOf`).
    parentTaskId: previous.id,
    chainStepId: step.id,
    strictAgent: strict,
  });
  dbApi.setTaskVerificationMeta(reviewId, iteration, root.id);
  console.log(`[verification] ${previous.type} ${previous.id} ${left} → review ${reviewId} (step ${step.id}, iter ${iteration})`);
  const created = dbApi.getTask(reviewId);
  if (created) warnSandboxCascadeAhead(created);
  return reviewId;
}

/**
 * A review step that cannot be created: the chain's ROOT goes BLOCKED with the
 * reason, so its pilot hears it instead of the chain stopping in silence.
 */
function blockWithoutReview(root: TaskRow, step: PipelineStep, previous: TaskRow, why: string, code: DaemonMessage): void {
  if (root.status === 'BLOCKED') return;
  dbApi.updateTaskStatus(root.id, 'BLOCKED', {
    blockedReason: `Step ${step.id}: no review could be created after ${previous.type} ${previous.id}, ${why}. `
      + 'Human intervention required.',
    blockedReasonCode: code,
  });
  console.warn(`[verification] root ${root.id} → BLOCKED (step ${step.id}: ${why})`);
}

/**
 * Catch-up window. An indispensable bound: before this net existed, branches
 * were merged by hand with no `merge` task tied to their review. With no age
 * limit, reconcile would take them for broken chains and spawn merges on
 * already integrated branches. A genuinely broken chain shows up in minutes,
 * not in days.
 */
const RECONCILE_MAX_AGE_MS = 6 * 60 * 60 * 1000;

/**
 * Safety net: catches broken review→merge chains.
 *
 * `handleReviewDone` only runs on the `task_done` event, and that event is
 * volatile — it is lost if the review turns DONE while no listener is
 * registered (orchestrator restarted mid-flight, write performed by another
 * process), or if the chain fails along the way. When it is lost, the work is
 * approved but NEVER integrated, and nothing flags it: every task shows DONE.
 * Lived through on 2026-08-04 on the vault API task (review iter:2 verdict
 * `pass`, a two-commit branch never merged, found by hand).
 *
 * Rather than guessing which cause applies, we periodically rebuild the
 * expected state: every DONE review with a `pass` verdict, attached to a
 * verification chain, must have a child merge task. `spawnMergeStep` is
 * idempotent (the `hasChildTask` guard), so running over it again creates no
 * duplicate.
 *
 * Scheduled by `reconcile.ts`, which carries all of the system's invariants.
 */
export async function reconcileMissingMerges(): Promise<void> {
  const cutoff = Date.now() - RECONCILE_MAX_AGE_MS;
  for (const task of dbApi.listDoneTasksSince('review', cutoff)) {
    if (!task.verification_root_id) continue;
    if (parseReviewVerdict(task.done_comment).verdict !== 'pass') continue;
    // Only a built-in chain whose definition merges after a passing review.
    const chain = builtinChainOf(task);
    if (!chain) continue;
    const definition = definitionOf(chain, task.pipeline);
    const next = nextStep(definition, { step: stepOfTask(task, definition, chain), outcome: 'pass', iteration: task.iteration });
    if (!spawnsNext(next, 'merge')) continue;
    if (dbApi.hasChildTask(task.id, 'merge')) continue;
    // We do not start a further iteration here: if the root has already moved
    // on (code iter N+1), the chain is living its life and this review is a
    // legitimate dead end.
    if (findNextIteration(task, task.verification_root_id)) continue;

    console.warn(`[verification] reconcile: review ${task.id} pass with no merge → catch-up creation`);
    try {
      spawnMergeStep(task, next.step);
    } catch (err) {
      console.error(`[verification] reconcile: failed on ${task.id}: ${(err as Error).message}`);
    }
  }
}

/**
 * Safety net: catches broken code→review chains.
 *
 * Symmetric to `reconcileMissingMerges`, and added for the same reason one
 * notch higher in the chain: nothing was watching UPSTREAM. A closed `code`
 * task whose review had never started (chain killed in flight between the
 * closure and the review's creation) fell off the radar with no signal at all —
 * and the wake loop assumed that "full pipeline ⇒ the review follows" and did
 * not wake the pilot. Result: work finished, never reviewed, never integrated,
 * and a Kanban that simply looks empty.
 *
 * The invariant: every DONE `code` task on a `full` pipeline, with a non-empty
 * diff, has a child review task. `handleCodeDone` already carries every guard
 * (existing child review, live review elsewhere on the chain, empty diff,
 * project not found) and is therefore idempotent: replaying it on a healthy
 * system creates nothing.
 *
 * Scheduled by `reconcile.ts`, which carries all of the system's invariants.
 */
export async function reconcileMissingReviews(): Promise<void> {
  const cutoff = Date.now() - RECONCILE_MAX_AGE_MS;
  for (const task of dbApi.listDoneTasksSince('code', cutoff)) {
    // Only a built-in chain whose definition reviews the code step.
    const chain = builtinChainOf(task);
    if (!chain) continue;
    const definition = definitionOf(chain, task.pipeline);
    const next = nextStep(definition, { step: stepOfTask(task, definition, chain), outcome: 'pass', iteration: task.iteration });
    if (!spawnsNext(next, 'review')) continue;
    // Already integrated by its coder (merge by reference into a series
    // branch): `handleCodeDone` skips it by design, so selecting it only
    // replayed the same no-op catch-up every 120 s for the whole 6 h window
    // (TODO #1215: task 1e9dbabe, 60 passes in 2 h). The sha is terminal for
    // this invariant: a merged branch is never reviewed afterwards.
    if (task.merged_commit_sha) continue;
    try {
      // Go back through the nominal path: same guards, same logs, no duplicated
      // logic that could drift from the live version.
      await handleCodeDone(task, chain, true);
    } catch (err) {
      console.error(`[verification] reconcile: failed on ${task.id}: ${(err as Error).message}`);
    }
  }
}

/**
 * Safety net: catches `changes_requested` reviews that produced no iteration.
 *
 * Symmetric to `reconcileMissingMerges` / `reconcileMissingReviews` for the
 * third exit of the chain. A review closed `changes_requested` whose chain was
 * marked CHAIN_DONE without creating iteration N+1 (2026-10-12, review
 * da2cae59: a series task depending on the review was taken for the repair)
 * left the series frozen — the dispatcher only logged "waiting for the repair
 * iteration" — and `reconcileUnchainedTasks` could not see it, the chain being
 * DONE. Invariant: every DONE review with a `changes_requested` verdict on a
 * verification chain has an iteration N+1 on that chain.
 *
 * Bounds:
 *   - iteration cap respected: a review that would ask for iteration
 *     MAX+1 is left to the nominal path (explicit BLOCKED of the root). Replaying
 *     it here every 120 s would fight a human who unblocked the root;
 *   - a missing or BLOCKED root is skipped (chain abandoned by hand, or already
 *     escalated), otherwise the same failure would repeat on every pass;
 *   - 6 h window, like the other two.
 *
 * Goes back through `handleReviewDone`: same guards, same logs, no duplicated
 * logic. Idempotent: `findNextIteration` finds the iteration it created.
 *
 * Registered by the `kanban-code` plugin next to its siblings.
 */
export async function reconcileMissingChangesRequested(): Promise<void> {
  const cutoff = Date.now() - RECONCILE_MAX_AGE_MS;
  for (const task of dbApi.listDoneTasksSince('review', cutoff)) {
    if (!task.verification_root_id) continue;
    if (parseReviewVerdict(task.done_comment).verdict !== 'changes_requested') continue;
    // Only a built-in chain. The evaluator answers both former filters: a
    // chain with no repair loop, and a review whose loop is at its bound
    // (left to the nominal path).
    const chain = builtinChainOf(task);
    if (!chain) continue;
    const definition = definitionOf(chain, task.pipeline);
    const next = nextStep(definition, { step: stepOfTask(task, definition, chain), outcome: 'fail', iteration: task.iteration });
    if (!spawnsNext(next, 'code')) continue;
    const root = dbApi.getTask(task.verification_root_id);
    if (!root || root.status === 'BLOCKED') continue;
    if (findNextIteration(task, task.verification_root_id)) continue;

    console.warn(`[verification] reconcile: review ${task.id} changes_requested with no iteration → catch-up`);
    try {
      await handleReviewDone(task, chain);
    } catch (err) {
      console.error(`[verification] reconcile: failed on ${task.id}: ${(err as Error).message}`);
    }
  }
}

/**
 * Safety net of the chains that follow a user pipeline: the next step the
 * definition names is missing.
 *
 * The three rules above are hard-coded recoveries of the built-in chain and
 * leave user chains alone (`builtinChainOf`). This one is their generic
 * counterpart, driven by the evaluator: for a finished step of a user chain,
 * `nextStep` says which step comes next; when the daemon creates that step
 * (`spawned`) and it does not exist, the nominal path is replayed, with every
 * guard it carries (no changes, already merged, a live review, an iteration
 * already there). A doc step is a step like any other here, on both sides: a
 * finished doc leads on to its next step, and a missing doc step is replayed
 * through `doc-task.ts`, its only creator.
 *
 * Same bounds as the built-in rules:
 *   - the evaluator's own: an unreadable output, or a loop at its bound, waits
 *     for a person (`waiting`) and is never replayed;
 *   - a missing or BLOCKED root is skipped (chain abandoned by hand, or
 *     already escalated);
 *   - 6 h window.
 *
 * Idempotent: each replayed path finds the step it created.
 */
export async function reconcileMissingUserSteps(): Promise<void> {
  const cutoff = Date.now() - RECONCILE_MAX_AGE_MS;
  // A person's step closes as a chore; a chore that stands for no step is
  // skipped just below. Sorted as `listTasks` is: a step replayed first may
  // settle what a later one finds.
  const finishedTasks = (['code', 'review', 'merge', 'doc', 'chore'] as const)
    .flatMap((type) => dbApi.listDoneTasksSince(type, cutoff))
    .sort((a, b) => b.priority - a.priority || a.created_at - b.created_at);
  for (const task of finishedTasks) {
    const chain = dbApi.chainDefinitionOf(task);
    if (chain.source !== 'frozen' || chain.definition.builtin || !chain.rootId) continue;
    // Only a step the daemon chains: a review or merge created by hand, a
    // job's merge, stand for none.
    const step = stepOfTask(task, chain.definition, chain);
    if (!step) continue;
    const outcome = chainStepOutcome(step.kind, task, step);
    if (outcome === 'unreadable') continue;
    // A step waiting for a person, or one a person sent back (its iteration
    // is created by the decision itself, `chain-approval-flow.ts`), is never
    // replayed here: the evaluator answers `waiting`, or the next step is
    // not a pass of this step.
    const approval = approvalStateOf(task);
    if (approval === 'changes_requested') continue;
    const finished = { step, outcome, iteration: chainRoundOf(task, chain.rootId), approval };
    const next = nextStep(chain.definition, finished);
    if (next.kind !== 'spawned') continue;
    // The bounds read the whole chain: asked last, only about a step that is
    // still missing.
    const { definition, rootId } = chain;
    const withinBounds = (): boolean =>
      nextStep(definition, { ...finished, counts: countsOf(task, rootId, definition) }).kind === 'spawned';
    const root = dbApi.getTask(chain.rootId);
    if (!root || root.status === 'BLOCKED') continue;
    // A review outside its chain's labels (created by hand) is not one of the
    // steps the daemon chains.
    if (task.type === 'review' && !task.verification_root_id) continue;
    const kind = next.step.kind;
    if (dbApi.hasStepChild(task.id, next.step.id)) continue;
    if (kind === 'doc') {
      if (!withinBounds()) continue;
      // A doc step is `doc-task.ts`'s to create, with its own guards (a doc
      // past the terminal step waits for the work to land, and for nothing
      // else to depend on it) and its idempotency: replayed through it, never
      // created a second way. Imported on use: `doc-task.ts` imports this
      // module.
      const { maybeCreateDocTask } = await import('./doc-task.js');
      try {
        await maybeCreateDocTask(task, chain);
      } catch (err) {
        console.error(`[verification] reconcile: failed on ${task.id}: ${(err as Error).message}`);
      }
      if (dbApi.hasStepChild(task.id, next.step.id)) {
        console.warn(`[verification] reconcile: ${task.type} ${task.id} of pipeline ${chain.definition.id} had no doc step → caught up`);
      }
      continue;
    }
    if (kind === 'review' || kind === 'merge') {
      if (dbApi.hasChildTask(task.id, kind)) continue;
      // A code step whose branch steps are skipped still asks the person's
      // step past them: caught up until it exists, then left alone.
      const past = task.type === 'code' ? personPastBranchSteps(chain.definition, step) : null;
      if (past && dbApi.hasStepChild(task.id, past.person.id)) continue;
      if (task.type === 'code' && task.merged_commit_sha && !past) continue;
    }
    if (task.type === 'review' && task.verification_root_id && findNextIteration(task, task.verification_root_id)) continue;
    if (!withinBounds()) continue;
    console.warn(`[verification] reconcile: ${task.type} ${task.id} of pipeline ${chain.definition.id} has no ${kind} step → catch-up`);
    try {
      await runVerificationChain(task, chain);
    } catch (err) {
      console.error(`[verification] reconcile: failed on ${task.id}: ${(err as Error).message}`);
    }
  }
}

/**
 * Verification chain for a freshly closed task: `code` → review, `review` →
 * merge or next iteration. Called by `task-chain.ts` on closure (the
 * `task_done` event), once per task execution (the `chain_ran` guard). Other
 * types are ignored.
 *
 * Awaitable: the caller must be able to wait for the follow-up task to be
 * created before evaluating terminality (doc) or group completion — otherwise
 * it would observe a state where the follow-up does not exist yet (see
 * task-chain.ts).
 */
export async function runVerificationChain(task: TaskRow, chain?: ChainDefinition): Promise<void> {
  if (task.status !== 'DONE') return;
  if (task.type === 'code') return handleCodeDone(task, chain);
  if (task.type === 'review') return handleReviewDone(task, chain);
  if (task.type === 'merge' || task.type === 'doc') return handleStepDone(task, chain);
  // A person's step closes as a chore of its chain; any other chore stands
  // for no step, and `userChainNext` leaves it alone.
  if (task.type === 'chore') return handleStepDone(task, chain);
}

/**
 * What the evaluator says comes after a finished task of a user pipeline's
 * chain: the step it stands for, and the next one. Null for a built-in chain,
 * a chain with no frozen copy, and a task that stands for none of the part's
 * steps (a merge or doc created by hand, a job's merge). `doc-task.ts` reads
 * it to create the doc step a transition leads to, and nothing else.
 */
export function userChainNext(
  task: TaskRow, resolved?: ChainDefinition,
): { chain: ChainDefinition; definition: PipelineDefinition; step: PipelineStep; next: ChainNext } | null {
  const chain = chainOf(task, resolved);
  if (chain.source !== 'frozen' || chain.definition.builtin || !chain.rootId) return null;
  const definition = chain.definition;
  const step = stepOfTask(task, definition, chain);
  if (!step) return null;
  const next = nextStep(definition, {
    step, outcome: chainStepOutcome(step.kind, task, step), iteration: chainRoundOf(task, chain.rootId),
    approval: approvalStateOf(task), counts: countsOf(task, chain.rootId, definition),
  });
  return { chain, definition, step, next };
}

/**
 * A merge, doc or person's step of a user pipeline whose transition leads on
 * to a step other than a doc (a review, a code round, another merge, a
 * person's step), or loops past its bound. A doc the transition leads to is
 * `doc-task.ts`'s to create. A built-in's merge only leads to its doc, and
 * its doc to nothing, so nothing here runs for one. What a person handed over
 * reaches the next step's brief as data.
 */
async function handleStepDone(task: TaskRow, resolved?: ChainDefinition): Promise<void> {
  const evaluated = userChainNext(task, resolved);
  if (!evaluated) return;
  const feedback = isHumanStepKind(evaluated.step.kind) ? humanStepFeedback(task, evaluated.step) : undefined;
  await followStep(task, evaluated.chain, evaluated.definition, evaluated.next, feedback);
}

/** The repair loop's bound in the default pipeline (`full`), read from its
 *  review step; a chain reads its own definition's. */
export const VERIFICATION_MAX_ITERATIONS: number = maxIterationsOf(definitionFor(DEFAULT_PIPELINE), 'review') ?? 3;

/** The cap of a built-in chain whose root is `rootId`: the bound of the review
 *  step `review` stands for (its chain's first review step when it stands for
 *  none), the default pipeline's when the root cannot be read. */
function chainCapOf(rootId: string, review?: { chain_step_id?: string | null }): number {
  const root = dbApi.getTask(rootId);
  if (!root) return VERIFICATION_MAX_ITERATIONS;
  const definition = dbApi.chainDefinitionOf(root).definition;
  return partStepById(definition, review?.chain_step_id)?.maxIterations ?? maxIterations(definition);
}

/**
 * The cap a closed review stops its chain on, or null when the chain goes on.
 * Read at the review's close, a tick before `handleReviewDone` blocks the
 * root: the pilot's return said `changes_requested` and nothing about the
 * cap, so the pilot requeued the last code round for a rework. `why`: which
 * step's limit it is, in a user pipeline, as the evaluator reads it.
 */
export function reviewReachesCap(task: TaskRow): { max: number; why?: string } | null {
  if (task.type !== 'review' || !task.verification_root_id) return null;
  if (parseReviewVerdict(task.done_comment).verdict !== 'changes_requested') return null;
  const user = userChainNext(task);
  if (user) {
    const { next } = user;
    if (next.kind !== 'waiting' || next.reason !== 'max_iterations') return null;
    return { max: loopBoundOf(next).max, why: loopBoundText(next) };
  }
  const max = chainCapOf(task.verification_root_id, task);
  return task.iteration + 1 > max ? { max } : null;
}

/**
 * What a person can actually do with a capped chain. Moving its first task back
 * to Pending is refused (it would replay the first round), so no message may
 * send them there (issue #602).
 */
export const CAP_WAY_OUT =
  `If the work is good, merge its branch, then mark the chain's first task as merged with the merge commit (Done). ` +
  `Otherwise, create a new coding task with the latest feedback and point the dependent tasks at it.`;

/** Where a chain stopped on the iteration cap: its root and the root's block. */
export interface ChainCapHold {
  rootId: string;
  reason: string;
  code: DaemonMessage;
}

/**
 * The cap hold of the chain `task` belongs to: its root sits BLOCKED on
 * `verification_cap_reached`, or on a loop of a user pipeline past its bound
 * (`chain_loop_bound_reached`). The cap is a stop only a person lifts, by closing
 * the root (`CAP_WAY_OUT`). Checking it only when the next round is created let a
 * pilot that read `changes_requested` put the last code round back in the
 * queue, and the dispatcher ran a fourth round.
 */
export function chainCapHold(
  task: Pick<TaskRow, 'id' | 'type' | 'verification_root_id' | 'status' | 'blocked_reason' | 'blocked_reason_code'>,
  getTask: (id: string) => TaskRow | undefined = (id) => dbApi.getTask(id),
): ChainCapHold | null {
  if (task.type !== 'code' && task.type !== 'review') return null;
  const rootId = task.verification_root_id ?? task.id;
  const root = rootId === task.id ? task : getTask(rootId);
  if (!root || root.status !== 'BLOCKED') return null;
  const code = decodeDaemonMessage(root.blocked_reason_code);
  if (code?.code === 'chain_loop_bound_reached') {
    const reason = [
      `Chain root ${rootId} is blocked at the limit of step ${String(code.params.step)}: no further round runs.`,
      `A person lifts the bound by moving the root off BLOCKED, then puts this task back in the queue.`,
      ``,
      root.blocked_reason ?? '',
    ].join('\n').trimEnd();
    return { rootId, reason, code };
  }
  if (code?.code !== 'verification_cap_reached') return null;
  if (rootId === task.id) {
    // Replaying the root reuses its first review. Only the last round can
    // still hold it, even if an older cap is recorded on the card.
    if (task.type !== 'code') return null;
    const chain = dbApi.listTasksByVerificationRoot(rootId);
    const last = Math.max(0, ...chain.map((t) => t.iteration));
    if (!chain.some((t) => t.iteration === last && t.status === 'DONE' && reviewReachesCap(t) !== null)) return null;
    return {
      rootId, code,
      reason: `Chain root ${rootId} reached the review cap. Retrying it would repeat the first round without a new review. ${CAP_WAY_OUT}`,
    };
  }
  const rootReason = root.blocked_reason ?? '';
  const reason = [
    code.params.bound === 'rounds' || code.params.bound === 'visits'
      ? `Chain root ${rootId} is blocked at the limit of step ${String(code.params.step)}: no further round runs.`
      : `Chain root ${rootId} is blocked on the cap of ${chainCapOf(rootId)} review rounds: no further round runs.`,
    // A root blocked by an older daemon carries no way out of its own.
    ...(rootReason.includes(CAP_WAY_OUT) ? [] : [CAP_WAY_OUT]),
    ``,
    rootReason,
  ].join('\n').trimEnd();
  return { rootId, reason, code };
}
