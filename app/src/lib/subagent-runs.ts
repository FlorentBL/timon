/**
 * The disposable subagents a mission launched, as the chat shows them above
 * the composer: one line per run while it goes, with its live duration, then
 * its final state for a short moment.
 *
 * Built from the two rows the daemon writes in the launching mission's thread
 * (`orchestrator/src/plugins-bundled/missions/subagent-lifecycle.ts`):
 * `subagent_started` and `subagent_finished`, joined by `run_id`. Both carry
 * metadata only (backend, model, times, status), never the prompt nor the
 * answer.
 *
 * Applying a row is idempotent: the history page, its prelude, the cache delta
 * and the SSE replay of an opening stream may all hand the same row over.
 */

export const SUBAGENT_STARTED = 'subagent_started';
export const SUBAGENT_FINISHED = 'subagent_finished';

/** How long a finished run stays above the composer with its final state. */
export const SUBAGENT_LINGER_MS = 8_000;

export const SUBAGENT_FINAL_STATUSES = ['done', 'failed', 'refused', 'output_limit', 'quota', 'timeout', 'cancelled'] as const;
export type SubagentFinalStatus = (typeof SUBAGENT_FINAL_STATUSES)[number];
export type SubagentRunStatus = 'running' | SubagentFinalStatus;

export type SubagentRun = {
  runId: string;
  backend: string;
  model: string;
  /** Epoch ms when the daemon accepted the run, queue wait included. */
  startedAt: number;
  /** Past this, a run with no finish was cut by a daemon restart. `null` when only the finish was seen. */
  deadlineAt: number | null;
  status: SubagentRunStatus;
  finishedAt: number | null;
  durationMs: number | null;
};

type Row = Record<string, unknown>;

function row(value: unknown): Row | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : null;
}
function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}
function time(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}
function isFinal(value: unknown): value is SubagentFinalStatus {
  return typeof value === 'string' && (SUBAGENT_FINAL_STATUSES as readonly string[]).includes(value);
}

/** The lifecycle row type of a journal row, or null for any other row. */
export function subagentEventType(metaType: unknown, payload: unknown): typeof SUBAGENT_STARTED | typeof SUBAGENT_FINISHED | null {
  const type = metaType || row(payload)?.type;
  return type === SUBAGENT_STARTED || type === SUBAGENT_FINISHED ? type : null;
}

/**
 * `runs` with one lifecycle row applied. Returns the same array when the row
 * changes nothing (malformed, already applied, or a start after its finish),
 * so a React state update bails out.
 */
export function applySubagentEvent(
  runs: readonly SubagentRun[],
  type: string,
  payload: unknown,
): readonly SubagentRun[] {
  const p = row(payload);
  const runId = text(p?.run_id);
  const startedAt = time(p?.started_at);
  if (!p || !runId || startedAt === null) return runs;
  const backend = text(p.backend) ?? '';
  const model = text(p.model) ?? '';
  const index = runs.findIndex((r) => r.runId === runId);
  const known = index >= 0 ? runs[index] : null;

  let next: SubagentRun;
  if (type === SUBAGENT_STARTED) {
    // A start replayed after its finish (or twice) adds nothing.
    if (known) return runs;
    next = { runId, backend, model, startedAt, deadlineAt: time(p.deadline_at), status: 'running', finishedAt: null, durationMs: null };
  } else if (type === SUBAGENT_FINISHED) {
    if (!isFinal(p.status)) return runs;
    if (known && known.status !== 'running') return runs;
    const finishedAt = time(p.finished_at);
    const durationMs = time(p.duration_ms) ?? (finishedAt !== null ? Math.max(0, finishedAt - startedAt) : null);
    // The finish names what really ran: a series fallback can differ from the start.
    next = {
      runId,
      backend: backend || known?.backend || '',
      model: model || known?.model || '',
      startedAt,
      deadlineAt: known?.deadlineAt ?? null,
      status: p.status,
      finishedAt: finishedAt ?? (durationMs !== null ? startedAt + durationMs : startedAt),
      durationMs,
    };
  } else {
    return runs;
  }

  const updated = known ? runs.map((r, i) => (i === index ? next : r)) : [...runs, next];
  return prune(updated, Math.max(next.finishedAt ?? 0, next.startedAt));
}

/**
 * Drops what can no longer show, judged on the journal's own clock so a
 * replay of an old thread prunes as the live one did: a finish past its
 * linger, a start past its deadline (its finish will never come).
 */
function prune(runs: SubagentRun[], reference: number): SubagentRun[] {
  return runs.filter((r) => {
    if (r.status !== 'running') return (r.finishedAt ?? r.startedAt) + SUBAGENT_LINGER_MS >= reference;
    return r.deadlineAt === null || r.deadlineAt + SUBAGENT_LINGER_MS >= reference;
  });
}

/**
 * The runs to show at `now`, in start order: a run still within its deadline,
 * and a finished one for {@link SUBAGENT_LINGER_MS} after its end. A finish
 * replayed from an old thread is past its linger and never shows.
 */
export function visibleSubagentRuns(runs: readonly SubagentRun[], now: number): SubagentRun[] {
  return runs
    .filter((r) => (r.status === 'running'
      ? r.deadlineAt === null || r.deadlineAt > now
      : (r.finishedAt ?? r.startedAt) + SUBAGENT_LINGER_MS > now))
    .sort((a, b) => a.startedAt - b.startedAt);
}

/** True while at least one run is still going at `now`. */
export function hasRunningSubagent(runs: readonly SubagentRun[], now: number): boolean {
  return visibleSubagentRuns(runs, now).some((r) => r.status === 'running');
}

/** Whole seconds the run took, or has taken so far at `now`. Never negative (clock skew). */
export function subagentElapsedSeconds(run: SubagentRun, now: number): number {
  const ms = run.status === 'running' ? now - run.startedAt : (run.durationMs ?? 0);
  return Math.max(0, Math.floor(ms / 1000));
}

/**
 * The mission's own tool call that launched the run (`subagent_run` through
 * MCP, whatever prefix the CLI gives it). Its "tool in flight" line would say
 * the same thing as the subagent's line, so it steps aside while one runs.
 */
export function isSubagentToolName(name: string | null | undefined): boolean {
  return typeof name === 'string' && /(^|[_.:])subagent_run$/.test(name);
}
