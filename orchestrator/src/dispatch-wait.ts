/**
 * Why a ready task has not started yet (#195).
 *
 * The dispatcher holds every launch while the machine is overloaded, while the
 * live-mission cap or the parallel-task cap is reached, or while the disk is
 * almost full. Until now only the daemon journal said so: the task stayed a
 * plain PENDING, and a held queue read as a stalled one. Each tick records here
 * the reason it held each ready task for, and the task routes add it to the row
 * as `dispatch_wait`.
 *
 * In memory on purpose: the reason only means something while the daemon that
 * ticks is alive, it changes every minute, and writing it to every PENDING row
 * each tick would churn the database for a value nobody needs after a restart.
 */
import type { TaskRow } from './db.js';

export type DispatchWaitCode = 'load' | 'global_cap' | 'max_parallel' | 'disk' | 'project_budget_reached';

/** What a tick held a task for, before the store dates it. */
export type DispatchHold = {
  code: DispatchWaitCode;
  /** English sentence, the same one the journal prints. */
  reason: string;
  /** `load`: one-minute load average and the threshold it is above. */
  load1?: number;
  threshold?: number;
  /** `global_cap`: live missions and their cap; `max_parallel`: running tasks and theirs;
   *  `project_budget_reached`: tokens consumed over the window and the budget. */
  current?: number;
  max?: number;
};

export type DispatchWait = DispatchHold & {
  /** Since when the task waits for this same reason (ms). */
  since: number;
  /** Last tick that confirmed it (ms). */
  checked_at: number;
};

/** Ticks a reason outlives when no tick confirms it (a stopped dispatcher). */
const STALE_TICKS = 3;

let waits = new Map<string, DispatchWait>();
let globalHold: DispatchWait | null = null;
let staleAfterMs = STALE_TICKS * 60_000;

/** Set by `startDispatcher`: a slower tick keeps its reasons longer. */
export function setDispatchWaitInterval(intervalMs: number): void {
  staleAfterMs = STALE_TICKS * Math.max(1_000, intervalMs);
}

/** The holds of one tick, published at its end whatever path it left by. */
export class DispatchWaitTick {
  private readonly held = new Map<string, DispatchHold>();
  private hold: DispatchHold | null = null;
  private readonly pinned = new Map<string, DispatchHold>();

  /** A reason of the task's own (its project's budget): it outlasts any hold on
   *  the queue, which would free before it does. */
  pin(hold: DispatchHold, taskIds: Iterable<string>): void {
    for (const id of taskIds) this.pinned.set(id, hold);
  }

  /** The whole queue is held (load, caps, disk): the health route says so too. */
  holdAll(hold: DispatchHold, taskIds: Iterable<string>): void {
    this.hold = hold;
    this.holdSome(hold, taskIds);
  }

  /** Tasks the tick reached but could not start, for a reason not their own. */
  holdSome(hold: DispatchHold, taskIds: Iterable<string>): void {
    for (const id of taskIds) this.held.set(id, hold);
  }

  publish(now = Date.now()): void {
    const next = new Map<string, DispatchWait>();
    for (const [id, hold] of new Map([...this.held, ...this.pinned])) {
      const prev = waits.get(id);
      next.set(id, { ...hold, since: prev && prev.code === hold.code ? prev.since : now, checked_at: now });
    }
    waits = next;
    globalHold = this.hold
      ? { ...this.hold, since: globalHold && globalHold.code === this.hold.code ? globalHold.since : now, checked_at: now }
      : null;
  }
}

function fresh(wait: DispatchWait | null | undefined, now: number): wait is DispatchWait {
  return !!wait && now - wait.checked_at <= staleAfterMs;
}

/** The reason a PENDING task waits for, or null once it started or nothing holds it. */
export function dispatchWaitOf(task: Pick<TaskRow, 'id' | 'status'>, now = Date.now()): DispatchWait | null {
  if (task.status !== 'PENDING') return null;
  const wait = waits.get(task.id);
  return fresh(wait, now) ? wait : null;
}

/** The hold on the whole queue, for `GET /api/health/resources`. */
export function currentDispatchHold(now = Date.now()): DispatchWait | null {
  return fresh(globalHold, now) ? globalHold : null;
}

/** A task that starts loses its reason at once, without waiting for the tick's end. */
export function clearDispatchWait(taskId: string): void {
  waits.delete(taskId);
}

/** Test seam: forget every reason. */
export function resetDispatchWaits(): void {
  waits = new Map();
  globalHold = null;
  staleAfterMs = STALE_TICKS * 60_000;
}
