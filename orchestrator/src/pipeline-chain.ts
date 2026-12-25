/**
 * Which pipeline definition a Kanban task follows.
 *
 * Only the root `code` task of a chain names a pipeline (`tasks.pipeline`):
 * the review, the merge, the doc and the repair iterations it spawns carry
 * none, or an inherited copy. A chain's definition is therefore read from its
 * root, and the root carries a frozen copy of the definition taken when it
 * started, so a definition edited or removed later never changes a chain in
 * flight.
 *
 * Pure on purpose (no SQLite, no I/O): the caller hands in how to read a task
 * and the root's stored copy, so the dispatch gates can resolve a definition
 * from plain rows in their tests. The storage itself lives in `db.ts`.
 */
import {
  storedPipelineDefinitionSchema, withLegacyDocTransition, type PipelineDefinition, type PipelineStep,
} from './pipeline-definition.js';
import { entryStepOf, hasPartStepOfKind, partStepById, partStepOf, type ChainCounts } from './pipeline-evaluator.js';
import { builtinDefinitionFor, isBuiltinPipelineId } from './pipeline-modes.js';

/** The columns of a task the resolution reads. */
export type ChainTaskLike = {
  id: string;
  type: string;
  deps: string;
  verification_root_id: string | null;
  pipeline: string | null;
};

/** What `isDaemonChainStep` reads besides the chain columns. */
export type ChainStepLike = ChainTaskLike & {
  landing?: string | null;
  parent_task_id: string | null;
  /** The step the daemon created the task for (`tasks.chain_step_id`). */
  chain_step_id?: string | null;
};

/** A frozen copy as stored with the chain root. */
export type FrozenPipelineCopy = {
  pipeline_id: string;
  version: number;
  definition: string;
};

/** Kinds of follow-up the daemon chains after a code task. Any other type
 *  (`chore`, `research`…) starts no pipeline chain. */
const FOLLOW_UP_TYPES: ReadonlySet<string> = new Set(['review', 'merge', 'doc']);

/** Bound of the walk up `deps`: a code → review → merge → doc chain is three
 *  links; the margin covers follow-ups created by hand, never a cycle. */
const MAX_DEPTH = 16;

/**
 * Can the task be a chain's root? A `code` task, as every root was; or a
 * `chore` that names a user pipeline, the root of a pipeline whose entry
 * step touches no repository or is a person's (`rootTaskTypeOf`). A chore
 * that names none (`pipeline` null, or a built-in) is the ordinary chore it
 * always was.
 */
export function isChainRoot(task: Pick<ChainTaskLike, 'type' | 'pipeline' | 'verification_root_id'>): boolean {
  if (task.type === 'code') return true;
  return task.type === 'chore' && !task.verification_root_id && task.pipeline != null && !isBuiltinPipelineId(task.pipeline);
}

function firstDep(task: ChainTaskLike): string | null {
  let deps: unknown;
  try { deps = JSON.parse(task.deps); } catch { return null; }
  if (!Array.isArray(deps)) return null;
  return deps.find((d): d is string => typeof d === 'string') ?? null;
}

/**
 * The root `code` task of the chain a task belongs to, or null when it belongs
 * to none (a `chore`, a manual doc with no code before it, a root deleted
 * since). `verification_root_id` wins (reviews and repair iterations carry
 * it); otherwise a review, merge or doc goes up its first dependency, which is
 * how the daemon links a merge to its review and a doc to what it documents.
 * A grouped merge depends on several parts: the first one stands for them,
 * since every part of a group follows the same pipeline.
 */
export function chainRootOf<T extends ChainTaskLike>(task: T, getTask: (id: string) => T | undefined): T | null {
  const seen = new Set<string>();
  let current: T | undefined = task;
  for (let depth = 0; current && depth < MAX_DEPTH; depth++) {
    if (seen.has(current.id)) return null;
    seen.add(current.id);
    if (current.verification_root_id) {
      const root = getTask(current.verification_root_id);
      return root && isChainRoot(root) ? root : null;
    }
    if (isChainRoot(current)) return current;
    if (!FOLLOW_UP_TYPES.has(current.type)) return null;
    const up = firstDep(current);
    current = up ? getTask(up) : undefined;
  }
  return null;
}

/** The copy stored for a root when it starts: the definition as it is now,
 *  serialised whole so a later version of the same id cannot alter it. */
export function freezePipelineCopy(definition: PipelineDefinition): FrozenPipelineCopy {
  return { pipeline_id: definition.id, version: definition.version, definition: JSON.stringify(definition) };
}

/**
 * Reads a stored copy back (a chain root's frozen copy, or a saved pipeline);
 * null when it no longer passes the schema (a row written by hand, a step
 * rule made stricter since), so the caller falls back instead of running a
 * chain on a definition it cannot trust. The graph rules are not among them:
 * they judge a definition when it is written, and a copy stored before they
 * existed keeps the behaviour it was stored with, its implicit doc step
 * included (`withLegacyDocTransition`).
 */
export function readPipelineCopy(copy: FrozenPipelineCopy): PipelineDefinition | null {
  let raw: unknown;
  try { raw = JSON.parse(copy.definition); } catch { return null; }
  const parsed = storedPipelineDefinitionSchema.safeParse(withLegacyDocTransition(raw));
  return parsed.success ? parsed.data : null;
}

export type ChainDefinition = {
  definition: PipelineDefinition;
  /** The chain root, null when the task belongs to no code chain. */
  rootId: string | null;
  /** `frozen`: the root's stored copy. `fallback`: no usable copy (a chain
   *  started before copies existed, or a task outside any chain), resolved
   *  from `tasks.pipeline` as before. */
  source: 'frozen' | 'fallback';
};

/**
 * The definition a task follows: its chain root's frozen copy, else the
 * built-in named by the root's `pipeline`, else (no chain root) the one named
 * by the task itself, which is `full` for every task that names none. The
 * fallbacks read the built-ins only: a user pipeline is followed through its
 * frozen copy, never through its live row (`builtinDefinitionFor`).
 */
export function chainDefinitionOf<T extends ChainTaskLike>(
  task: T,
  read: { getTask: (id: string) => T | undefined; getCopy: (rootId: string) => FrozenPipelineCopy | undefined },
): ChainDefinition {
  const root = chainRootOf(task, read.getTask);
  if (!root) return { definition: builtinDefinitionFor(task.pipeline), rootId: null, source: 'fallback' };
  const copy = read.getCopy(root.id);
  const frozen = copy ? readPipelineCopy(copy) : null;
  if (frozen) return { definition: frozen, rootId: root.id, source: 'frozen' };
  return { definition: builtinDefinitionFor(root.pipeline), rootId: root.id, source: 'fallback' };
}

/**
 * Is the task a step the daemon created for its chain? The root itself, a
 * review or repair iteration it tagged with `verification_root_id`, the merge
 * it chained after one of those reviews (`parent_task_id`, never a landing
 * merge) or, in a user pipeline with no review, after the code step, and the
 * doc it created after one of those steps. Anything else hanging under the
 * chain (a review or merge created by hand, the grouped merge, the merge that
 * lands a job, the doc of such a task) is not: a dependency locates a chain,
 * it never makes a task one of its steps.
 */
export function isDaemonChainStep<T extends ChainStepLike>(
  task: T,
  rootId: string,
  mergesAfterCode: boolean,
  getTask: (id: string) => T | undefined,
): boolean {
  if (task.landing) return false;
  // Only the daemon records a step on a task it creates for a chain.
  if (task.chain_step_id) return true;
  if (task.id === rootId || task.verification_root_id === rootId) return true;
  if (!task.parent_task_id) return false;
  if (task.type === 'doc') {
    const documented = getTask(task.parent_task_id);
    return !!documented && documented.type !== 'doc' && isDaemonChainStep(documented, rootId, mergesAfterCode, getTask);
  }
  if (task.type !== 'merge') return false;
  const parent = getTask(task.parent_task_id);
  if (parent?.type === 'review') return parent.verification_root_id === rootId;
  // A user pipeline with no review chains its merge after the code step.
  return mergesAfterCode && parent?.type === 'code' && (parent.id === rootId || parent.verification_root_id === rootId);
}

/**
 * The step of `definition` a task of the chain rooted at `rootId` stands for:
 *  - the step the daemon recorded when it created the task (`chain_step_id`);
 *  - the entry step for the root itself, which the plan creates with no step;
 *  - for a task created before step ids existed and not stamped since (a
 *    chain with no frozen copy), the step inferred from its type: the first
 *    part step of that kind, which was the only one while a part held one
 *    step per kind. Only a step the daemon created is inferred
 *    (`isDaemonChainStep`).
 * Undefined for a task that stands for none of the part's steps (a review or
 * merge created by hand, a job's grouped or landing merge, a recorded step
 * the definition no longer has).
 */
export function chainStepOf<T extends ChainStepLike>(
  task: T,
  definition: PipelineDefinition,
  rootId: string | null,
  getTask: (id: string) => T | undefined,
): PipelineStep | undefined {
  if (task.chain_step_id) return partStepById(definition, task.chain_step_id);
  if (rootId === null) return undefined;
  if (task.id === rootId) return entryStepOf(definition);
  if (task.landing) return undefined;
  const mergesAfterCode = !hasPartStepOfKind(definition, 'review');
  if (!isDaemonChainStep(task, rootId, mergesAfterCode, getTask)) return undefined;
  return partStepOf(definition, task.type);
}

/**
 * What the evaluator's bounds are checked against (`nextStep`), read from the
 * tasks of a chain:
 *  - `visits`: the tasks that stand for a step, the root for the entry step;
 *  - `sentBack`: the times a step sent the work back, one per task created
 *    after a task of that step and standing for an earlier one.
 * A task created after `after` is counted in neither: it is the very answer
 * `after`'s transition gives, and a replay of `after` must not charge it again.
 */
export function chainCountsOf<T extends { id: string; parent_task_id: string | null }>(
  tasks: readonly T[],
  definition: PipelineDefinition,
  stepOf: (task: T) => PipelineStep | undefined,
  after?: string,
): ChainCounts {
  const stepIndex = new Map(definition.steps.map((step, i) => [step.id, i]));
  const stepIds = new Map(tasks.map((task) => [task.id, stepOf(task)?.id]));
  const visits = new Map<string, number>();
  const sentBack = new Map<string, number>();
  const add = (counts: Map<string, number>, id: string): void => { counts.set(id, (counts.get(id) ?? 0) + 1); };
  for (const task of tasks) {
    if (after !== undefined && task.parent_task_id === after) continue;
    const step = stepIds.get(task.id);
    if (step === undefined) continue;
    add(visits, step);
    const from = task.parent_task_id ? stepIds.get(task.parent_task_id) : undefined;
    if (from !== undefined && stepIndex.get(step)! < stepIndex.get(from)!) add(sentBack, from);
  }
  return { visits: (id) => visits.get(id) ?? 0, sentBack: (id) => sentBack.get(id) ?? 0 };
}
