/**
 * The two lines a disposable subagent leaves in the thread of the mission that
 * launched it: `subagent_started`, then `subagent_finished` with the same
 * `run_id`. The chat draws the run from them as a call in flight above the
 * composer, with its duration.
 *
 * Metadata only. The prompt and the answer never enter these events: the
 * answer is untrusted data the mission receives through its own tool call,
 * and the thread is read by more people than the caller (shares, admins).
 *
 * Persisted through `insertEvent`, so a reload mid-run finds the start again
 * (`mission-history-page.ts` replays a start older than the page while no
 * finish names it and its `deadline_at` is still ahead), and published on the
 * bus for the open thread. The SSE stream and `GET /api/missions/:id` only
 * hand them to those who already see the mission.
 *
 * A call without a mission (the local CLI on the daemon credential) writes
 * nothing: there is no thread to write to.
 */
import { bus } from '../../bus.js';
import { dbApi } from '../../db.js';
import { SubagentError, type PromptResult } from './subagent-runner.js';

export const SUBAGENT_STARTED_EVENT = 'subagent_started';
export const SUBAGENT_FINISHED_EVENT = 'subagent_finished';

export const SUBAGENT_STATUSES = ['done', 'failed', 'refused', 'output_limit', 'quota', 'timeout', 'cancelled'] as const;
export type SubagentStatus = (typeof SUBAGENT_STATUSES)[number];

export type SubagentStarted = {
  type: typeof SUBAGENT_STARTED_EVENT;
  run_id: string;
  backend: string;
  model: string;
  format: 'text' | 'list' | 'json';
  /** Epoch ms when the daemon accepted the run, queue wait included. */
  started_at: number;
  /**
   * Epoch ms past which the run cannot still be going: the call's own timeout
   * aborts it there. A start with no finish after this point was cut by a
   * daemon restart, and is no longer shown as running.
   */
  deadline_at: number;
};

export type SubagentFinished = {
  type: typeof SUBAGENT_FINISHED_EVENT;
  run_id: string;
  status: SubagentStatus;
  /** What actually ran: a series fallback can differ from the start. */
  backend: string;
  model: string;
  started_at: number;
  finished_at: number;
  duration_ms: number;
  /** As the CLI reported it; `null` when the run produced no answer. */
  usage: PromptResult['usage'] | null;
  /** The daemon's own error code (`subagent_timeout`…), never a message; `null` on `done`. */
  error_code: string | null;
};

export type SubagentLifecycleEvent = SubagentStarted | SubagentFinished;

const STATUS_BY_CODE: Record<string, SubagentStatus> = {
  subagent_refused: 'refused',
  // The daemon declined to queue it: a refusal of the launch, not a CLI failure.
  subagent_queue_full: 'refused',
  subagent_output_limit: 'output_limit',
  subagent_quota: 'quota',
  subagent_timeout: 'timeout',
  subagent_cancelled: 'cancelled',
};

/** How a settled run reads in the thread, from what its promise rejected with. */
export function subagentOutcome(error: unknown): { status: SubagentStatus; error_code: string } {
  if (error instanceof SubagentError) return { status: STATUS_BY_CODE[error.code] ?? 'failed', error_code: error.code };
  return { status: 'failed', error_code: 'subagent_failed' };
}

/**
 * Writes the event in the mission's journal and publishes it. Never throws:
 * a mission deleted mid-run, or a full disk, must not turn a finished run
 * into a failed call.
 */
export function recordSubagentEvent(missionId: string, payload: SubagentLifecycleEvent): void {
  try {
    const row = dbApi.insertEvent(missionId, payload.type, payload);
    bus.publish({ kind: 'event', missionId, type: payload.type, timestamp: row.timestamp, payload, id: row.id });
  } catch { /* The run's own answer is what the caller waits for. */ }
}
