/**
 * Which code a chain carries, read from a task of it: the one place a merge's
 * or a doc's chain is resolved for the merge guard, the TO DO closure and the
 * doc brief.
 */
import { dbApi, type TaskRow } from './db.js';
import { isChainRoot } from './pipeline-chain.js';
import type { PipelineDefinition, PipelineStep } from './pipeline-definition.js';

export function depsOf(task: TaskRow): string[] {
  try {
    const deps: unknown = JSON.parse(task.deps);
    return Array.isArray(deps) ? deps.filter((d): d is string => typeof d === 'string') : [];
  } catch {
    return [];
  }
}

export function chainRoot(task: TaskRow): TaskRow {
  if (!task.verification_root_id) return task;
  return dbApi.getTask(task.verification_root_id) ?? task;
}

/**
 * The task that holds a chain's branch and worktree: its root when the root
 * wrote the worktree, as every root did; else, for a chain whose entry step
 * touches no repository or is a person's, its first code task that has one.
 */
export function chainBranchOf(root: TaskRow): TaskRow {
  if (root.branch_name) return root;
  return dbApi.listTasksByVerificationRoot(root.id)
    .filter((t) => t.type === 'code' && t.branch_name)
    .sort((a, b) => a.iteration - b.iteration)[0] ?? root;
}

export type UserChainStep = { root: TaskRow; definition: PipelineDefinition; step: PipelineStep };

/**
 * The user pipeline chain `task` is a step of, and that step. Read from the
 * task's place in the chain, never from what it depends on: its only
 * dependency may be a person's, an agent's or a doc step, which carries
 * neither branch nor idea, and a dependency added by hand may name another
 * job. So it goes up the steps the daemon chained (`parent_task_id`).
 *
 * Null for a built-in chain, and for a task that stands for no step (a merge
 * or doc made by hand, a job's grouped or landing merge).
 */
export function userChainOfStep(task: TaskRow): UserChainStep | null {
  let anchor = task;
  const seen = new Set<string>();
  while (!anchor.verification_root_id && !isChainRoot(anchor) && anchor.chain_step_id && anchor.parent_task_id) {
    const up = seen.has(anchor.id) ? undefined : dbApi.getTask(anchor.parent_task_id);
    if (!up) break;
    seen.add(anchor.id);
    anchor = up;
  }
  const { source, definition, rootId } = dbApi.chainDefinitionOf(anchor);
  if (source !== 'frozen' || definition.builtin || !rootId) return null;
  const step = dbApi.chainStepOf(task, definition, rootId);
  const root = dbApi.getTask(rootId);
  return step && root ? { root, definition, step } : null;
}

/** Every task of the chain rooted at `rootId`. A user pipeline's merge may
 *  follow a doc step, which the verification chain does not walk through. */
export function chainTasksOf(rootId: string): TaskRow[] {
  const root = dbApi.getTask(rootId);
  return root && userChainOfStep(root) ? dbApi.listChainSteps(rootId) : dbApi.listVerificationChain(rootId);
}

/**
 * The roots of the chains a merge integrates: its own chain's for a user
 * pipeline's merge step (`userChainOfStep`), else read from its dependencies.
 *
 * The verification loop does not tag a `merge` with `verification_root_id` —
 * only its review is tagged — so the walk is merge → deps (review or code) →
 * root. It never follows a CODE task's own deps: those may name an earlier,
 * unrelated feature whose idea this merge has nothing to do with.
 */
export function codeRootsOfMerge(merge: TaskRow): TaskRow[] {
  const own = userChainOfStep(merge);
  if (own) return [own.root];
  const roots = new Map<string, TaskRow>();
  const add = (t: TaskRow) => { const root = chainRoot(t); roots.set(root.id, root); };
  let followsReview = false;
  for (const depId of depsOf(merge)) {
    const dep = dbApi.getTask(depId);
    if (!dep) continue;
    if (dep.type === 'code') add(dep);
    if (dep.type !== 'review') continue;
    followsReview = true;
    const reviewed = dep.verification_root_id ? [dep.verification_root_id] : depsOf(dep);
    for (const id of reviewed) {
      const code = dbApi.getTask(id);
      if (code?.type === 'code') add(code);
    }
  }
  // `code-group`: the final merge consolidates the whole batch. Restricted to
  // that pipeline — a merge created by hand in a `full` batch would otherwise
  // close ideas whose code has not been merged — and to DONE work: a slice left
  // BLOCKED did not land with the others. A merge that follows a review is one
  // feature's chain merge, which sits in its batch too (TODO #521): in a batch
  // mixing `full` and `code-group` slices it integrates its own branch only.
  if (merge.group_id && !followsReview) {
    for (const t of dbApi.listTasksByGroup(merge.group_id)) {
      if (t.type === 'code' && t.pipeline === 'code-group' && t.status === 'DONE') add(t);
    }
  }
  return [...roots.values()];
}
