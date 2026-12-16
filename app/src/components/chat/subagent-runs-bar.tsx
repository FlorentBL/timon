'use client';

/**
 * Disposable subagents banner, above the composer, next to the tool in flight
 * and the delegations.
 *
 * Same need as the running-tool bar: a `subagent_run` call can hold the
 * mission for minutes, and the thread says nothing meanwhile. One line per
 * run says that a subagent works, on which model, and for how long; once it
 * ends, the line keeps its final state and duration for a short moment
 * (`SUBAGENT_LINGER_MS`), then leaves. Several runs in parallel stack, up to
 * {@link MAX_LINES} lines, the rest counted on one more line.
 *
 * Absent as soon as nothing runs: silence is the normal state.
 */

// Explicit import: the test compilation turns JSX into `React.createElement`
// (tsconfig `jsx: preserve`), like `delegations-bar.tsx`.
import React, { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import { t } from '@/lib/i18n';
import {
  subagentElapsedSeconds,
  visibleSubagentRuns,
  type SubagentRun,
  type SubagentRunStatus,
} from '@/lib/subagent-runs';
import { composerTrayClass } from './composer-trays';
import { fmtElapsedShort } from './tool-call';
import { shortModelSlug } from './chat-format';

/** Lines shown before the rest is counted: the trays must not push the thread away. */
export const MAX_LINES = 3;

const STATUS_KEY: Record<SubagentRunStatus, string> = {
  running: 'subagentRuns.status.running',
  done: 'subagentRuns.status.done',
  failed: 'subagentRuns.status.failed',
  refused: 'subagentRuns.status.refused',
  output_limit: 'subagentRuns.status.outputLimit',
  quota: 'subagentRuns.status.quota',
  timeout: 'subagentRuns.status.timeout',
  cancelled: 'subagentRuns.status.cancelled',
};

/** The tone of a final state: a failure reads as one, a limit as a warning. */
function statusTone(status: SubagentRunStatus): string {
  switch (status) {
    case 'failed':
    case 'refused':
      return 'text-destructive';
    case 'output_limit':
    case 'quota':
    case 'timeout':
      return 'text-[hsl(var(--warning))]';
    default:
      return 'text-muted-foreground';
  }
}

export function SubagentRunsBar({
  runs,
  compact = false,
  now: fixedNow,
}: {
  runs: readonly SubagentRun[];
  compact?: boolean;
  /** Pins the clock (tests). Otherwise the bar reads the time at each render. */
  now?: number;
}) {
  // The tick only forces a render; the time is read at render, so a run that
  // arrives after a long idle stretch is judged on the current clock, not on
  // the last tick's.
  const [, setTick] = useState(0);
  const now = fixedNow ?? Date.now();
  const visible = visibleSubagentRuns(runs, now);
  const active = visible.length > 0 && fixedNow === undefined;
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [active]);

  if (visible.length === 0) return null;
  const shown = visible.slice(0, MAX_LINES);
  const rest = visible.length - shown.length;

  return (
    // A strip of `ComposerTrays`, which gives the gutters and the width: the
    // same as the tool in flight, so they stack without a shift.
    <div
      role="group"
      aria-label={t('subagentRuns.group')}
      data-subagent-runs=""
      className={cn(composerTrayClass(compact), 'flex min-w-0 flex-col gap-0.5 border-border/60 px-3 py-1')}
      style={{ backgroundColor: 'hsl(var(--background))' }}
    >
      {shown.map((run) => {
        const running = run.status === 'running';
        const model = run.model ? shortModelSlug(run.model) : run.backend;
        return (
          <div
            key={run.runId}
            data-subagent-run={run.runId}
            data-status={run.status}
            className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground"
            title={run.model && run.backend ? t('subagentRuns.title', { model: run.model, backend: run.backend }) : undefined}
          >
            <span
              className={cn('size-1.5 flex-none rounded-full', running ? 'animate-pulse bg-primary' : 'bg-muted-foreground/40')}
              aria-hidden="true"
            />
            <span className="flex-none font-medium">{t('subagentRuns.label')}</span>
            <span className="flex-none tabular-nums" data-subagent-elapsed="">
              {fmtElapsedShort(subagentElapsedSeconds(run, now))}
            </span>
            {model && <span className="min-w-0 truncate font-medium text-foreground">{model}</span>}
            {!running && (
              <span className={cn('ml-auto flex-none', statusTone(run.status))}>{t(STATUS_KEY[run.status])}</span>
            )}
          </div>
        );
      })}
      {rest > 0 && (
        <div className="truncate text-[10.5px] text-muted-foreground/70" data-subagent-more="">
          {t('subagentRuns.more', { count: rest })}
        </div>
      )}
    </div>
  );
}
