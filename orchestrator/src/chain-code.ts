/**
 * Which code a chain carries, read from a task of it: the one place a merge's
 * or a doc's chain is resolved for the merge guard, the TO DO closure and the
 * doc brief.
 */
import { dbApi, type TaskRow } from './db.js';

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

/**
 * Root code tasks a merge integrates.
 *
 * The verification loop does not tag a `merge` with `verification_root_id` —
 * only its review is tagged — so the walk is merge → deps (review or code) →
 * root. It never follows a CODE task's own deps: those may name an earlier,
 * unrelated feature whose idea this merge has nothing to do with.
 */
export function codeRootsOfMerge(merge: TaskRow): TaskRow[] {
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
