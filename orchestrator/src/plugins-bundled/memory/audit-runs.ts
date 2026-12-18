/**
 * The curator's latest passes, summed up from its decision lines: what the
 * memory page lists, without shipping every line's text and rationale.
 */
import type { MemoryAuditRow } from '../../db.js';

export type AuditRunSummary = {
  runId: string | null;
  ts: number;
  project: string | null;
  counts: Record<string, number>;
  total: number;
};

/** How many passes the memory page lists. */
export const AUDIT_RUNS_SHOWN = 12;

/**
 * One summary per pass, newest first, at most `max`. `rows` come newest
 * first (`listMemoryAudit`): a pass keeps the project of its newest line and
 * the time of its latest one; two passes at the same time keep that order.
 */
export function summarizeAuditRuns(rows: readonly MemoryAuditRow[], max = AUDIT_RUNS_SHOWN): AuditRunSummary[] {
  const byRun = new Map<string | null, AuditRunSummary>();
  for (const row of rows) {
    let summary = byRun.get(row.run_id);
    if (!summary) {
      // No prototype: an action named like an Object member counts as any other.
      summary = { runId: row.run_id, ts: row.ts, project: row.project, counts: Object.create(null) as Record<string, number>, total: 0 };
      byRun.set(row.run_id, summary);
    }
    summary.ts = Math.max(summary.ts, row.ts);
    summary.counts[row.action] = (summary.counts[row.action] ?? 0) + 1;
    summary.total += 1;
  }
  return [...byRun.values()].sort((a, b) => b.ts - a.ts).slice(0, max);
}
