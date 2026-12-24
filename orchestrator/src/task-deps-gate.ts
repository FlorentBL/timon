/**
 * Whether a task's dependencies let it run: the gate the dispatcher applies
 * before it starts a task. Kept apart from the dispatcher so every other path
 * that acts for a task (the opening of a job's pull request) holds it to the
 * same readiness.
 */
import { depApprovalOf } from './chain-approval.js';
import { chainLanding, integrationOfTask } from './chain-landing.js';
import { dbApi, type TaskRow } from './db.js';
import { releasedBeforeLanding } from './job-github-steps.js';
import { evaluateDeps, ownChainOf, type DepGate, type UserChainLookup } from './merge-gate.js';
import { chainStepOutcome } from './human-step.js';
import { pluginJobHold } from './plugin-job-state.js';

/** Evaluates a task's deps (all DONE, + `pass` verdict required on a
 *  `merge` task's `review` deps, agreement across the WHOLE verification
 *  chain, and a `code` dep of a `full` pipeline only counts once its chain's
 *  merge is DONE, and one integrated into another base only once that base
 *  landed), then the plugin steps of a `code` dep's job: they run once its
 *  parts are complete, and its dependents outside the job (not a later part,
 *  not a review of one) wait until they all passed
 *  (`plugin-job-state.ts`). Logic lives in merge-gate.ts. */
export function taskDepsGate(task: TaskRow): DepGate {
  const parts = partsDepsGate(task);
  if (!parts.ok) return parts;
  // A step of a chain is what its job's plugin steps wait for: they start once
  // the chain reached its terminal step. A merge or a doc carries no root of
  // its own (`verification_root_id`), so `inPluginJob` cannot tell.
  const ownRoot = ownChainOf(task, (id) => dbApi.getTask(id), depApprovalOf, userChainOf, chainStepOutcome)?.rootId;
  for (const depId of depIds(task)) {
    if (depId === ownRoot) continue;
    const dep = dbApi.getTask(depId);
    const waitingFor = dep ? pluginJobHold(dep, task) : null;
    if (waitingFor) return { ok: false, blockedReason: null, waitingFor };
  }
  return parts;
}

function depIds(task: Pick<TaskRow, 'deps'>): string[] {
  try {
    const deps: unknown = JSON.parse(task.deps);
    return Array.isArray(deps) ? deps.filter((d): d is string => typeof d === 'string') : [];
  } catch {
    return [];
  }
}

/** The user pipeline chain a task stands in, on its root's frozen copy. */
const userChainOf: UserChainLookup = (dep) => {
  const row = dbApi.getTask(dep.id);
  const chain = row ? dbApi.chainDefinitionOf(row) : null;
  if (!chain || chain.source !== 'frozen' || chain.definition.builtin || !chain.rootId) return null;
  return { definition: chain.definition, rootId: chain.rootId };
};

/** The gate of the parts alone, without their job's plugin steps: what a
 *  job's plugin steps wait for before they run (`plugin-job-steps.ts`). */
export function partsDepsGate(task: Pick<TaskRow, 'type' | 'deps'> & Partial<TaskRow>): DepGate {
  return evaluateDeps(
    task,
    (id) => dbApi.getTask(id),
    (rootId) => dbApi.listTasksByVerificationRoot(rootId),
    // The doc steps of a user pipeline's chain too: one may be its terminal
    // step, which releases the chain's dependents.
    (rootId) => dbApi.listChainSteps(rootId),
    (dep) => {
      const row = dbApi.getTask(dep.id);
      if (!row) return 'local';
      const landing = chainLanding(row);
      // A job whose pipeline ends before the merge (GitHub steps without
      // `wait_remote_merge`) frees its dependents once its last step is met.
      if (landing === 'integrated') {
        const integration = integrationOfTask(row);
        if (integration && releasedBeforeLanding(integration)) return 'landed';
      }
      return landing;
    },
    (dep) => dbApi.gateDefinitionOf(dep),
    (dep) => depApprovalOf(dep),
    userChainOf,
    // A person's step is read from its settlement, never from its comment.
    chainStepOutcome,
  );
}
