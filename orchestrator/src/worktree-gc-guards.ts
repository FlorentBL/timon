/**
 * Guards of the worktree garbage collector, isolated from `worktree-gc.ts` to
 * be testable: this module imports neither `db.js` nor `agent.js`, so it does not
 * touch SQLite at load.
 *
 * What they protect: a freshly created worktree is NOT a leftover.
 * On 2026-08-13, a GC pass fell between the creation of the worktree of
 * task b73f0bd2 and the write of its `worktree_path` column. The folder
 * being in no known path and its branch still pointing at HEAD
 * (no commit), it was judged orphaned and integrated: deleted. The agent's
 * mission died 82 ms after its spawn, cwd missing.
 */
import { statSync } from 'node:fs';

/** Was the folder touched too recently for us to touch it?
 *  An unreadable path is treated as young: we abstain rather than
 *  delete on the strength of a failed `stat`. */
export function isWithinGrace(path: string, graceMs: number, now: number): boolean {
  try {
    return now - statSync(path).mtimeMs < graceMs;
  } catch {
    return true;
  }
}

export type OrphanVerdict = 'skip' | 'grace' | 'candidate';

/**
 * Is a folder of `~/.timon/worktrees/` a candidate for deletion?
 *
 * - `skip`: it belongs to a living task — nothing to decide, move on.
 * - `grace`: too young to be a leftover; to look at again on the next pass.
 * - `candidate`: no task claims it any more. The absolute guard
 *   (unintegrated branch = never delete) remains to be applied next,
 *   it lives in `worktree-gc.ts` because it queries git.
 */
export function classifyOrphan(input: {
  /** Path already claimed by a task's `worktree_path` column. */
  isKnownPath: boolean;
  /** A task carries the folder's id, whatever its worktree_path column. */
  taskExists: boolean;
  /**
   * That task is DONE, past its own grace, and records no worktree: it let
   * go of the folder (a removal that failed after the column was cleared, or a
   * detach) and nothing will ever look at it again unless the disk is read.
   * Never true for a PENDING / IN_PROGRESS / BLOCKED task: a spawn writes
   * `worktree_path` after the folder exists (2026-08-13).
   */
  taskReleased?: boolean;
  withinGrace: boolean;
}): OrphanVerdict {
  if (input.isKnownPath) return 'skip';
  if (input.taskExists && !input.taskReleased) return 'skip';
  if (input.withinGrace) return 'grace';
  return 'candidate';
}

/**
 * Per-folder memory of refused or failed removals, so a folder git cannot
 * remove (a submodule, a lock, unmerged work) is not probed again every pass:
 * each probe is a handful of git processes. From the second
 * consecutive failure the wait doubles from {@link BACKOFF_BASE_MS} up to {@link BACKOFF_MAX_MS}. After
 * {@link GIVE_UP_AFTER} failures the folder is reported once as given up and
 * only retried at the maximum interval. A folder whose mtime moved (someone
 * touched it) starts over.
 */
export const BACKOFF_BASE_MS = 10 * 60_000;
export const BACKOFF_MAX_MS = 60 * 60_000;
export const GIVE_UP_AFTER = 5;

type Failure = { failures: number; nextAt: number; mtimeMs: number | null };
const failures = new Map<string, Failure>();

function mtimeOf(path: string): number | null {
  try { return statSync(path).mtimeMs; } catch { return null; }
}

/** Is `path` still waiting out its backoff? */
export function inBackoff(path: string, now: number): boolean {
  const f = failures.get(path);
  if (!f) return false;
  if (f.mtimeMs !== mtimeOf(path)) {
    failures.delete(path);
    return false;
  }
  return now < f.nextAt;
}

/** Records a failed or refused removal; returns what the caller should log. */
export function recordFailure(path: string, now: number): { failures: number; log: 'first' | 'give-up' | null } {
  const prev = failures.get(path);
  const count = (prev?.failures ?? 0) + 1;
  // The first refusal is retried at the next pass: a merge landing in git does not touch the folder.
  const wait = count < 2 ? 0 : Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (count - 2));
  failures.set(path, { failures: count, nextAt: now + wait, mtimeMs: mtimeOf(path) });
  return { failures: count, log: count === 1 ? 'first' : count === GIVE_UP_AFTER ? 'give-up' : null };
}

export function clearFailure(path: string): void {
  failures.delete(path);
}

/** Tests only. */
export function resetBackoff(): void {
  failures.clear();
}
