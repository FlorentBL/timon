/**
 * The "Tasks" rail follows the Kanban board: a task's own project wins,
 * otherwise it belongs to its assigned agent's project.
 */
import { ALL_FILTER, taskProject } from './kanban-filters';

/** Per browser, like the Project TO DO widget's choice. */
export const QUEUE_RAIL_PROJECT_KEY = 'timon.queue-rail.project';

type QueueTask = { agent_name: string; project?: string | null; status: string };

/**
 * `slug` is the project to keep; `ALL_FILTER` (or null) keeps every project's
 * pending and in-progress tasks. An absent agent supplies no fallback project.
 */
export function filterQueueByProject<T extends QueueTask>(
  tasks: readonly T[],
  slug: string | null,
  projectByAgent: ReadonlyMap<string, string | null>,
): { running: T[]; queued: T[] } {
  const matching = tasks.filter((task) =>
    !slug || slug === ALL_FILTER || taskProject(task, projectByAgent) === slug);
  return {
    running: matching.filter((task) => task.status === 'IN_PROGRESS'),
    queued: matching.filter((task) => task.status === 'PENDING'),
  };
}

export function readQueueRailProject(storage: Pick<Storage, 'getItem'> | null): string {
  try { return storage?.getItem(QUEUE_RAIL_PROJECT_KEY) || ALL_FILTER; } catch { return ALL_FILTER; }
}

export function writeQueueRailProject(storage: Pick<Storage, 'setItem' | 'removeItem'> | null, slug: string): void {
  try {
    if (slug === ALL_FILTER) storage?.removeItem(QUEUE_RAIL_PROJECT_KEY);
    else storage?.setItem(QUEUE_RAIL_PROJECT_KEY, slug);
  } catch { /* private mode: the choice just isn't kept */ }
}

/** At most what one `?ids=` read of the mission list answers for. */
const QUEUE_MISSIONS_MAX = 200;

/**
 * The missions the rail reads beside its tasks: those of the in-progress
 * tasks, the only cards that show whether their mission is thinking or
 * waiting for an answer. Every project's, so changing the project filter
 * needs no new read.
 */
export function queueMissionIds(tasks: readonly { status: string; mission_id?: string | null }[]): string[] {
  const ids = new Set<string>();
  for (const task of tasks) if (task.status === 'IN_PROGRESS' && task.mission_id) ids.add(task.mission_id);
  return [...ids].slice(0, QUEUE_MISSIONS_MAX);
}
