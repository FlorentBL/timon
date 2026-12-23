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
 *   3. MAX_ITERATIONS cap. A review that would ask for iteration MAX+1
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
import { dbApi, isCodeOnlyPipeline, type TaskRow } from './db.js';
import { loadConfig } from './agent.js';
import { taskProjectSlug } from './task-project.js';
import { readRoles } from './projects.js';
import { inheritedLlm, previewRoleAgent, resolveRoleAgent } from './agent-seed.js';
import { notifyUser } from './notify.js';
import { daemonMessage, decodeDaemonMessage, type DaemonMessage } from './daemon-message.js';
import { warnSandboxCascadeAhead } from './sandbox-cascade.js';
import { parseReviewVerdict } from './review-verdict.js';
import { execFileHost } from './host/index.js';
import { integrateMergeMessage } from './worktree.js';
import { branchWorkAsync } from './code-gate.js';

const exec = execFileHost;
const MAX_ITERATIONS = 3;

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
  taskType: 'review' | 'merge',
  root: TaskRow | null = null,
): string | null {
  if (!slug) return null;
  const role = taskType === 'review' ? 'reviewer' : 'merger';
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
  if (root?.strict_agent === 1) return previewRoleAgent(slug, role, spec)?.agent ?? null;
  // A reviewer or merger seeded here runs for the pilot that ordered the job:
  // on its backend, not on Claude by default (TIM-0082).
  const inherit = root ? inheritedLlm(root.creator_mission_id) : null;
  return resolveRoleAgent(slug, role, { cwd, spec, inherit });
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
function findNextIteration(review: TaskRow, rootId: string): TaskRow | undefined {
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

function reviewIteration(task: TaskRow, since: number): number | null {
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
    if (review.iteration < task.iteration) continue;
    if (review.created_at >= (since || task.created_at)) return null;
    // A refusal at the same iteration would still veto the new merge.
    iteration = Math.max(iteration, review.iteration + 1);
  }
  if (iteration > MAX_ITERATIONS) {
    throw new Error(`[verification] code ${task.id}: chain ${rootId} reached the cap of ${MAX_ITERATIONS} reviews`);
  }
  return iteration;
}

// Reconciliation bypasses task-chain's lock. If it gets here first, closure
// must wait for the review before deciding whether the batch is complete.
const reviewsInFlight = new Map<string, Promise<void>>();

function handleCodeDone(task: TaskRow, reconcile = false): Promise<void> {
  const pending = reviewsInFlight.get(task.id);
  if (pending) return pending;
  const creation = createReviewIfNeeded(task, reconcile).finally(() => { reviewsInFlight.delete(task.id); });
  reviewsInFlight.set(task.id, creation);
  return creation;
}

async function createReviewIfNeeded(task: TaskRow, reconcile: boolean): Promise<void> {
  // "Code only" pipelines (daytime mode): The user explicitly asked for neither a
  // review nor a verification loop. This is the ONLY automatic path to BLOCKED
  // (iteration cap): cutting it here also cuts automatic blocking, which is
  // exactly what the mode intends.
  if (isCodeOnlyPipeline(task.pipeline)) {
    console.log(`[verification] code ${task.id} pipeline=${task.pipeline} — skip review`);
    return;
  }
  // Marked merged by hand (TIM-0109): reviewing a branch already integrated
  // would only start a chain nobody needs.
  if (task.merged_commit_sha) {
    console.log(`[verification] code ${task.id} marked merged (${task.merged_commit_sha}) — skip review`);
    return;
  }

  const since = missionStart(task);
  if (reviewIteration(task, since) === null) return;
  if (reconcile) console.warn(`[verification] reconcile: code ${task.id} DONE with no review → catch-up`);

  const diff = await diffSummary(task);
  // An empty `base...HEAD` may only mean the coder merged the branch already:
  // its commits are then reviewed from where the branch started.
  const integrated = diff && !diff.hasChanges ? await integratedWork(task) : null;
  if (!diff || (!diff.hasChanges && !integrated)) {
    console.log(`[verification] code ${task.id} DONE with no diff — skip review`);
    return;
  }

  // The live handler, the sweep, a manual review or another code task of the
  // chain can all win while git runs. Keep this check and the insert in the
  // same synchronous turn.
  const current = dbApi.getTask(task.id);
  if (current?.status !== 'DONE' || current.mission_id !== task.mission_id || current.merged_commit_sha) return;
  const iteration = reviewIteration(current, since);
  if (iteration === null) return;

  const project = projectOfTask(task);
  const reviewer = roleAgentForProject(project, cwdOfTask(task), 'review', task);
  if (!reviewer) {
    console.warn(`[verification] code ${task.id}: project slug not found (agent=${task.agent_name}) — skip review`);
    return;
  }

  const rootId = task.verification_root_id ?? task.id;
  const root = dbApi.getTask(rootId) ?? task;

  const reviewId = randomUUID();
  const description = [
    `Automatic review of code task [${task.id}] (iteration ${iteration}/${MAX_ITERATIONS}).`,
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
    strictAgent: task.strict_agent === 1 || root.strict_agent === 1,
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
 *  merge already depends on this review. */
async function spawnMergeTask(review: TaskRow): Promise<void> {
  if (dbApi.hasChildTask(review.id, 'merge')) {
    console.log(`[verification] review ${review.id} pass → merge already exists, skip`);
    return;
  }
  const rootId = review.verification_root_id ?? review.id;
  const root = dbApi.getTask(rootId) ?? review;
  const project = projectOfTask(review);
  // Sane default: the project's merge role (roles.json) or the {slug}.merger
  // convention seeded on the fly; falls back on the root's agent only if the
  // slug cannot be found (the root's cwd is the project root for the seed).
  const merger = roleAgentForProject(project, cwdOfTask(root), 'merge', root) ?? root.agent_name;

  const branch = root.branch_name ?? review.branch_name ?? '?';
  // Known base only: a null stays null so the dispatcher's fallback is the one
  // that decides, rather than a 'main' this task never had.
  const knownBase = root.base_branch ?? review.base_branch ?? null;
  const base = knownBase ?? 'main';
  const mergeId = randomUUID();
  const description = [
    `Automatic merge: review [${review.id}] approved (verdict pass) the branch produced by code task [${rootId}].`,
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
    strictAgent: review.strict_agent === 1 || root.strict_agent === 1,
  });
  console.log(`[verification] review ${review.id} pass → merge ${mergeId} (merger=${merger})`);
  const created = dbApi.getTask(mergeId);
  if (created) warnSandboxCascadeAhead(created);
}

async function handleReviewDone(task: TaskRow): Promise<void> {
  if (!task.verification_root_id) {
    // A review created by hand carries no chain: nothing to iterate or merge.
    console.log(`[verification] review ${task.id} DONE outside a verification chain (no verification_root_id) — skipped`);
    return;
  }
  const parsed = parseReviewVerdict(task.done_comment);
  if (parsed.verdict === 'pass') {
    await spawnMergeTask(task);
    return;
  }
  if (parsed.verdict === 'unknown') {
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

  if (nextIter > MAX_ITERATIONS) {
    const reason = [
      `Verification loop: cap of ${MAX_ITERATIONS} iterations reached without a 'pass' verdict.`,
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
        max: MAX_ITERATIONS, reviewId: task.id, feedback: parsed.feedback || 'none',
      }),
    });
    console.warn(
      `[verification] root ${rootId} → BLOCKED (cap ${MAX_ITERATIONS} reached, review ${task.id})`,
    );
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

  // The code iteration this review judged, not the root: a pilot that re-routed
  // iter:N by hand (kanban_update) means iter:N+1 to keep that choice.
  let reviewDeps: string[] = [];
  try { reviewDeps = JSON.parse(task.deps) as string[]; } catch { /* root below */ }
  const reviewed = reviewDeps
    .map((id) => dbApi.getTask(id))
    .find((t): t is TaskRow => t?.type === 'code');
  const llmSource = reviewed ?? root;

  const codeId = randomUUID();
  const description = [
    root.description ?? '',
    ``,
    `---`,
    `## Reviewer feedback (iter ${task.iteration} → ${nextIter})`,
    parsed.feedback ?? '(the reviewer provided no suggested_fixes — read their done_comment)',
    ``,
    `You are working on the same branch \`${root.branch_name ?? '?'}\` and the same worktree as the previous version. Amend or extend the existing commits to answer the points raised.`,
  ].join('\n');

  dbApi.createTask(codeId, `${root.title} [iter:${nextIter}]`, root.agent_name, {
    description,
    priority: root.priority,
    deps: [task.id],
    type: 'code',
    project: root.project,
    seriesId: root.series_id,
    creatorMissionId: root.creator_mission_id,
    parentTaskId: task.id,
    strictAgent: task.strict_agent === 1 || root.strict_agent === 1,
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
    pipeline: root.pipeline,
    baseBranch: root.base_branch,
    integrationMode: root.integration_mode ?? null,
    baseRef: root.base_ref ?? null,
  });
  dbApi.setTaskVerificationMeta(codeId, nextIter, rootId);
  // Pre-fills the worktree → the dispatcher sees the columns are already set
  // and reuses them as is (see the idempotent branch of resolveWorktree),
  // instead of creating a new branch for this task.
  if (root.worktree_path && root.branch_name && root.base_branch) {
    dbApi.setTaskWorktree(codeId, root.worktree_path, root.branch_name, root.base_branch);
  }
  console.log(
    `[verification] review ${task.id} changes_requested → code ${codeId} (iter ${nextIter})`,
  );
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
 * verification chain, must have a child merge task. `spawnMergeTask` is
 * idempotent (the `hasChildTask` guard), so running over it again creates no
 * duplicate.
 *
 * Scheduled by `reconcile.ts`, which carries all of the system's invariants.
 */
export async function reconcileMissingMerges(): Promise<void> {
  const cutoff = Date.now() - RECONCILE_MAX_AGE_MS;
  for (const task of dbApi.listDoneTasksSince('review', cutoff)) {
    if (!task.verification_root_id) continue;
    if (isCodeOnlyPipeline(task.pipeline)) continue;
    if (parseReviewVerdict(task.done_comment).verdict !== 'pass') continue;
    if (dbApi.hasChildTask(task.id, 'merge')) continue;
    // We do not start a further iteration here: if the root has already moved
    // on (code iter N+1), the chain is living its life and this review is a
    // legitimate dead end.
    if (findNextIteration(task, task.verification_root_id)) continue;

    console.warn(`[verification] reconcile: review ${task.id} pass with no merge → catch-up creation`);
    try {
      await spawnMergeTask(task);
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
    if (isCodeOnlyPipeline(task.pipeline)) continue;
    // Already integrated by its coder (merge by reference into a series
    // branch): `handleCodeDone` skips it by design, so selecting it only
    // replayed the same no-op catch-up every 120 s for the whole 6 h window
    // (TODO #1215: task 1e9dbabe, 60 passes in 2 h). The sha is terminal for
    // this invariant: a merged branch is never reviewed afterwards.
    if (task.merged_commit_sha) continue;
    try {
      // Go back through the nominal path: same guards, same logs, no duplicated
      // logic that could drift from the live version.
      await handleCodeDone(task, true);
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
    if (isCodeOnlyPipeline(task.pipeline)) continue;
    if (parseReviewVerdict(task.done_comment).verdict !== 'changes_requested') continue;
    if (task.iteration + 1 > MAX_ITERATIONS) continue;
    const root = dbApi.getTask(task.verification_root_id);
    if (!root || root.status === 'BLOCKED') continue;
    if (findNextIteration(task, task.verification_root_id)) continue;

    console.warn(`[verification] reconcile: review ${task.id} changes_requested with no iteration → catch-up`);
    try {
      await handleReviewDone(task);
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
export async function runVerificationChain(task: TaskRow): Promise<void> {
  if (task.status !== 'DONE') return;
  if (task.type === 'code') return handleCodeDone(task);
  if (task.type === 'review') return handleReviewDone(task);
}

export const VERIFICATION_MAX_ITERATIONS = MAX_ITERATIONS;

/**
 * The cap a closed review stops its chain on, or null when the chain goes on.
 * Read at the review's close, a tick before `handleReviewDone` blocks the
 * root: the pilot's return said `changes_requested` and nothing about the
 * cap, so the pilot requeued the last code round for a rework.
 */
export function reviewReachesCap(
  task: Pick<TaskRow, 'type' | 'verification_root_id' | 'iteration' | 'done_comment'>,
): number | null {
  if (task.type !== 'review' || !task.verification_root_id) return null;
  if (parseReviewVerdict(task.done_comment).verdict !== 'changes_requested') return null;
  return task.iteration + 1 > MAX_ITERATIONS ? MAX_ITERATIONS : null;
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
 * `verification_cap_reached`. The cap is a stop only a person lifts, by closing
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
    `Chain root ${rootId} is blocked on the cap of ${MAX_ITERATIONS} review rounds: no further round runs.`,
    // A root blocked by an older daemon carries no way out of its own.
    ...(rootReason.includes(CAP_WAY_OUT) ? [] : [CAP_WAY_OUT]),
    ``,
    rootReason,
  ].join('\n').trimEnd();
  return { rootId, reason, code };
}
