/**
 * The 30-day rule of the Google Workspace AI Tools Addendum, and the sweep
 * that finishes what a disconnect or a retention pass had to leave for later
 * (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md §6).
 *
 * Core, started by `@timon/agents`: the Addendum binds content already read
 * and revocations already owed whether or not the connector module still
 * runs. Switched off, the connector only stops telling which accounts are
 * connected (`connectedGoogleAccounts()` answers null).
 *
 *  - Daily: every Google result whose mark expired is erased (`google-purge.ts`), in
 *    the missions of the touch ledger that read an account long enough ago for
 *    one to have expired; a ledger row with nothing left to expire goes.
 *    Plugins get `google.retention.due` per account with the cutoff, and drop
 *    their own derived data read before it. `TIMON_GOOGLE_RETENTION_DAYS`
 *    shortens the delay, never lengthens it.
 *  - Hourly: the files of a mission that was running when its content was
 *    erased (its CLI's session, its scratch) go once it stopped, and the
 *    revocations Google could not be reached for are retried.
 * A running mission's content is erased in the database like any other's:
 * only its files wait.
 */
import {
  connectedGoogleAccounts, deleteGoogleTouch, googleRetentionMs, googleTouches, setGoogleTouchPurgePending,
} from './google-content.js';
import { isRunning } from './agent.js';
import { emitGoogleRetentionDue } from './google-events.js';
import {
  addPurgeCounts, defaultSessionRoots, emptyPurgeCounts, purgeGoogleContent, purgeMissionFiles,
  type GooglePurgeCounts, type GooglePurgeDeps,
} from './google-purge.js';
import { retryGoogleRevocations } from './google-revocations.js';

export const defaultPurgeDeps: GooglePurgeDeps = { isRunning, sessionRoots: defaultSessionRoots };

export type GoogleRetentionOutcome = { counts: GooglePurgeCounts; ledger_dropped: number; accounts: number };

/** One retention pass. Never throws on one mission: a failure is logged and the next one runs. */
export function runGoogleRetention(now: number = Date.now(), deps: GooglePurgeDeps = defaultPurgeDeps): GoogleRetentionOutcome {
  const cutoff = now - googleRetentionMs();
  const counts = emptyPurgeCounts();
  const rows = googleTouches();
  const due = new Map<string, string[]>();
  for (const row of rows) {
    if (!row.mission_id || row.first_touch_at > cutoff) continue;
    const list = due.get(row.account) ?? [];
    list.push(row.mission_id);
    due.set(row.account, list);
  }
  const pending = new Set<string>();
  const failed = new Set<string>();
  for (const [account, missions] of due) {
    try {
      const done = purgeGoogleContent(missions, { account, expiredBy: now, reason: 'retention', now }, deps);
      addPurgeCounts(counts, done.counts);
      for (const id of done.pending) pending.add(id);
    } catch (err) {
      failed.add(account);
      console.warn(`[google-retention] retention of account ${account} failed: ${(err as Error).message}`);
    }
  }
  let dropped = 0;
  for (const row of rows) {
    if (row.mission_id && pending.has(row.mission_id)) {
      setGoogleTouchPurgePending(row.account, row.holder, true);
      continue;
    }
    // Everything it read has now expired and been erased.
    if (row.last_touch_at <= cutoff && !row.purge_pending && !failed.has(row.account)) {
      deleteGoogleTouch(row.account, row.holder);
      dropped++;
    }
  }
  const accounts = new Set([...(connectedGoogleAccounts() ?? []), ...rows.map((r) => r.account)]);
  for (const account of accounts) emitGoogleRetentionDue({ account, cutoff });
  if (counts.results || dropped) {
    console.log(`[google-retention] retention: ${counts.results} Google result(s) erased in ${counts.missions} mission(s), ${dropped} ledger row(s) closed`);
  }
  return { counts, ledger_dropped: dropped, accounts: accounts.size };
}

/**
 * Finishes the purges left pending: the files of missions that no longer run.
 * The row then goes when its account is gone or everything it read expired;
 * otherwise it stays, for the next expiries. With the connector off nobody
 * can say the account is gone: the row stays until it expires.
 */
export function finishPendingGooglePurges(now: number = Date.now(), deps: GooglePurgeDeps = defaultPurgeDeps): number {
  const cutoff = now - googleRetentionMs();
  const known = connectedGoogleAccounts();
  const connected = known ? new Set(known) : null;
  let finished = 0;
  for (const row of googleTouches()) {
    if (!row.purge_pending || !row.mission_id || deps.isRunning(row.mission_id)) continue;
    try {
      purgeMissionFiles(row.mission_id, deps);
    } catch (err) {
      console.warn(`[google-retention] files of mission ${row.mission_id} not purged yet: ${(err as Error).message}`);
      continue;
    }
    finished++;
    const gone = connected !== null && !connected.has(row.account);
    if (gone || row.last_touch_at <= cutoff) deleteGoogleTouch(row.account, row.holder);
    else setGoogleTouchPurgePending(row.account, row.holder, false);
  }
  return finished;
}

const HOUR = 3_600_000;

export type GoogleSweepState = { lastRetentionDay: string };

/**
 * One tick of the sweep: the retention pass on the first tick of a day, then
 * the pending files and the revocations owed. Never throws.
 */
export async function runGoogleSweep(
  state: GoogleSweepState,
  now: number = Date.now(),
  deps: GooglePurgeDeps = defaultPurgeDeps,
): Promise<void> {
  try {
    const d = new Date(now);
    const day = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    if (day !== state.lastRetentionDay) {
      state.lastRetentionDay = day;
      runGoogleRetention(now, deps);
    }
    finishPendingGooglePurges(now, deps);
    await retryGoogleRevocations(now);
  } catch (err) {
    console.warn(`[google-retention] sweep failed: ${(err as Error).message}`);
  }
}

/**
 * Starts the sweep: once shortly after boot (a revocation a stopped daemon
 * left unsent goes then), hourly after that, the retention once a day.
 * Returns what stops it.
 */
export function startGoogleRetention(): () => void {
  const state: GoogleSweepState = { lastRetentionDay: '' };
  let running = false;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await runGoogleSweep(state);
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => { void tick(); }, 60_000);
  const timer = setInterval(() => { void tick(); }, HOUR);
  first.unref?.();
  timer.unref?.();
  return () => { clearTimeout(first); clearInterval(timer); };
}
