/**
 * Which board column a task lands in, as a pure function so the page stays a
 * wiring layer and the tests need no DOM.
 *
 * The status comes from the database at runtime, not from the type system: a
 * row written by an older version or by hand can carry a value the board has
 * no column for (TIM-0101: `CANCELLED`). Indexing the columns with it threw
 * "Cannot read properties of undefined (reading 'push')" and took the whole
 * page down. An unknown status is a task that no longer runs, so it joins DONE
 * — never BLOCKED, which asks for a human.
 */
export const BOARD_STATUSES = ['PENDING', 'IN_PROGRESS', 'DONE', 'BLOCKED'] as const;
export type BoardStatus = (typeof BOARD_STATUSES)[number];

export function columnStatus(status: string): BoardStatus {
  return (BOARD_STATUSES as readonly string[]).includes(status) ? (status as BoardStatus) : 'DONE';
}

export function groupByColumn<T extends { status: string }>(tasks: readonly T[]): Record<BoardStatus, T[]> {
  const byCol: Record<BoardStatus, T[]> = { PENDING: [], IN_PROGRESS: [], DONE: [], BLOCKED: [] };
  for (const t of tasks) byCol[columnStatus(t.status)].push(t);
  return byCol;
}

/** What a task says of the person it waits for, as the daemon's list carries it. */
export type WaitingTask = {
  id: string;
  status: string;
  created_at: number;
  awaiting_person?: { can_answer: boolean; deadline_at: number | null } | null;
  awaiting_approval?: { can_resolve: boolean; requested_at: number } | null;
};

/** A person's step the viewer may answer, listed apart from the tasks. */
export type ListedStep = { task_id: string; deadline_at: number | null; opened_at: number };

export type NeedsYouEntry<T, S> = { kind: 'task'; task: T } | { kind: 'step'; step: S };

/**
 * Does the chain stop here until someone answers? A pending approval, or a
 * person's step whose task is still queued: a BLOCKED one (its assignee is
 * gone) has no form to fill in, and keeps its reason in its own column.
 */
export function waitsForPerson(task: WaitingTask): boolean {
  return !!task.awaiting_approval || (!!task.awaiting_person && task.status === 'PENDING');
}

/**
 * The board's columns, what waits for a person taken out of its status column
 * into one of its own. There, the nearest deadline first, then the oldest wait.
 *
 * `loaded` is every task read, `shown` those the filters keep: a filter never
 * hides what the viewer has to answer. `steps` are the viewer's own waiting
 * steps: one whose task is not loaded (its assignee may not read the chain)
 * gets its entry from the step itself.
 */
export function splitBoard<T extends WaitingTask, S extends ListedStep>(
  loaded: readonly T[], shown: readonly T[], steps: readonly S[],
): { needsYou: NeedsYouEntry<T, S>[]; byColumn: Record<BoardStatus, T[]> } {
  const kept = new Set(shown.map((t) => t.id));
  const known = new Set(loaded.map((t) => t.id));
  const waiting = loaded.filter((t) =>
    waitsForPerson(t) && (kept.has(t.id) || !!t.awaiting_person?.can_answer || !!t.awaiting_approval?.can_resolve));
  const ranked: { entry: NeedsYouEntry<T, S>; deadline: number; since: number }[] = [
    ...waiting.map((task) => ({
      entry: { kind: 'task' as const, task },
      deadline: task.awaiting_person?.deadline_at ?? Number.POSITIVE_INFINITY,
      since: task.awaiting_approval?.requested_at ?? task.created_at,
    })),
    ...steps.filter((s) => !known.has(s.task_id)).map((step) => ({
      entry: { kind: 'step' as const, step },
      deadline: step.deadline_at ?? Number.POSITIVE_INFINITY,
      since: step.opened_at,
    })),
  ];
  ranked.sort((a, b) => (a.deadline === b.deadline ? a.since - b.since : a.deadline - b.deadline));
  return {
    needsYou: ranked.map((r) => r.entry),
    byColumn: groupByColumn(shown.filter((t) => !waitsForPerson(t))),
  };
}
