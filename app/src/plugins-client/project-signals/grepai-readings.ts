/**
 * The code index of a project, as grepai's watcher reports it: what its
 * line says and the problems it reports. grepai is not part of Timon: this
 * line exists only while the `@timon/grepai` module runs.
 */

import type { ReactNode } from 'react';
import type { ProjectSignalProblem } from '@/components/project-signal/problems';
import { t } from '@/lib/i18n';
import { cwdValue } from '@/app/agents-grid/cwd-value';
import { humanAge, type CwdReport } from '@/app/agents-grid/types';
import type { PastilleTone, Signal } from './signal';

export type WatcherState = 'running' | 'stopped' | 'not-indexed' | 'no-cwd';

export type Watcher = CwdReport & {
  slug: string;
  state: WatcherState;
  cwd: string | null;
  pid: number | null;
  indexed_at: number | null;
  index_age_ms: number | null;
  index_bytes: number | null;
  /** Automatic relaunches of the watcher; absent from an older daemon. */
  supervision?: {
    restarts: number;
    retry_at: number | null;
    gave_up: boolean;
    last_error: string | null;
  } | null;
};

/** The daemon stopped relaunching a watcher that died after each relaunch:
 *  saying "stopped" would hide that restarting it by hand is unlikely to help. */
export function gaveUp(watcher: Watcher): boolean {
  return watcher.state === 'stopped' && watcher.supervision?.gave_up === true;
}

/** Beyond this, the index is deemed doubtful even if a watcher runs. */
export const GREPAI_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

export function indexSignal(watcher: Watcher | null): Signal {
  if (!watcher || watcher.state === 'no-cwd') return { tone: watcher?.cwd_error ? 'warn' : 'idle', text: cwdValue(watcher) };
  const age = watcher.index_age_ms !== null ? humanAge(watcher.index_age_ms) : null;
  if (watcher.state === 'running') {
    const stale = watcher.index_age_ms !== null && watcher.index_age_ms > GREPAI_STALE_AFTER_MS;
    return stale
      ? { tone: 'warn', text: t('agentsGrid.staleSince', { age: age ?? '' }) }
      : { tone: 'ok', text: t('agentsGrid.upToDate', { age: age ? ` · ${age}` : '' }) };
  }
  if (watcher.state === 'not-indexed') return { tone: 'idle', text: t('agentsGrid.neverIndexed') };
  if (gaveUp(watcher)) return { tone: 'alert', text: t('agentsGrid.watcherKeepsCrashing') };
  return { tone: 'alert', text: t('agentsGrid.watcherStopped', { age: age ? ` · ${age}` : '' }) };
}

export function indexDetail(watcher: Watcher | null): string {
  if (!watcher || watcher.state === 'no-cwd') return cwdValue(watcher);
  const age = watcher.index_age_ms !== null ? humanAge(watcher.index_age_ms) : null;
  if (watcher.state === 'running') {
    return watcher.index_age_ms !== null && watcher.index_age_ms > GREPAI_STALE_AFTER_MS
      ? t('agentsGrid.staleSince', { age: age ?? '' })
      : t('agentsGrid.upToDate', { age: age ? ` · ${age}` : '' });
  }
  if (watcher.state === 'not-indexed') return t('agentsGrid.neverIndexed');
  if (gaveUp(watcher)) {
    const error = watcher.supervision?.last_error;
    return error ? t('agentsGrid.watcherKeepsCrashingError', { error }) : t('agentsGrid.watcherKeepsCrashing');
  }
  return t('agentsGrid.watcherStopped', { age: age ? ` · ${age}` : '' });
}

export function indexTone(watcher: Watcher | null, asleep: boolean): PastilleTone {
  if (!watcher || watcher.state === 'no-cwd') return watcher?.cwd_error ? 'warn' : 'neutral';
  if (watcher.state === 'running') {
    return watcher.index_age_ms !== null && watcher.index_age_ms > GREPAI_STALE_AFTER_MS ? 'warn' : 'ok';
  }
  // Asleep, an index left cold is the expected state: nothing to colour.
  if (asleep) return 'neutral';
  return watcher.state === 'stopped' ? 'alert' : 'warn';
}

/**
 * What a project's code index asks of a person: a watcher stopped, an index
 * never built. A project asleep does not need its index kept warm: neither is
 * a problem there. The band restarts or indexes them project after project.
 */
export function indexProblems(watcher: Watcher | null, asleep: boolean, gestures: {
  start: () => Promise<unknown>;
  init: () => Promise<unknown>;
  rebuild: () => Promise<unknown>;
  icons: { start: ReactNode; init: ReactNode; rebuild: ReactNode };
}): ProjectSignalProblem[] {
  if (asleep || !watcher) return [];
  if (watcher.state === 'stopped') {
    // A watcher the daemon gave up on usually fails on a damaged index, which a restart does not repair.
    const rebuild = gaveUp(watcher);
    return [{
      kind: 'watcher-stopped', tone: 'broken', order: 50, icon: rebuild ? gestures.icons.rebuild : gestures.icons.start,
      label: t('agentsGrid.card.problem.watcherStopped'),
      action: rebuild
        ? { label: t('agentsGrid.rebuildIndex'), run: gestures.rebuild }
        : { label: t('agentsGrid.restartGrepaiWatcher'), run: gestures.start },
      bulk: { label: (projects) => t('agentsGrid.band.bulk.restartAll', { count: projects }), run: gestures.start },
      groupLabel: (projects) => t('agentsGrid.band.box.watcherStopped', { count: projects }),
    }];
  }
  if (watcher.state === 'not-indexed') {
    return [{
      kind: 'never-indexed', tone: 'attention', order: 60, icon: gestures.icons.init,
      label: t('agentsGrid.card.problem.neverIndexed'),
      action: { label: t('agentsGrid.indexProject'), run: gestures.init },
      bulk: { label: (projects) => t('agentsGrid.band.bulk.indexAll', { count: projects }), run: gestures.init },
      groupLabel: (projects) => t('agentsGrid.band.box.neverIndexed', { count: projects }),
    }];
  }
  return [];
}
