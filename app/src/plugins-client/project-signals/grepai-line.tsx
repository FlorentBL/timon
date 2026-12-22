'use client';

/**
 * The code index line of a project (`project.signal`, client half of
 * `@timon/grepai`): whether grepai's watcher keeps the project's index warm,
 * then stop, restart, index or rebuild. grepai is a tool of its own, not part of
 * Timon: this line is registered only while its module runs, and nothing
 * else on the Projects page knows about it.
 */

import { useEffect, useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { Play, RefreshCw, ScanSearch, Square, Zap } from 'lucide-react';
import { useProjectSignal } from '@/components/project-signal/project-signal';
import { ProjectSignalAction, ProjectSignalLine } from '@/components/project-signal/signal-line';
import { apiErrorMessage } from '@/lib/api-error';
import { t } from '@/lib/i18n';
import { createProjectStatusStore, postProjectAction } from '@/lib/project-status-store';
import { gaveUp, indexDetail, indexProblems, indexSignal, indexTone, type Watcher } from './grepai-readings';
import { lineTone } from './signal';

const GREPAI_POLL_MS = 8_000;

/** Every project's watcher, from one call. */
export const grepaiStatus = createProjectStatusStore<Watcher>({
  url: '/api/ui/grepai',
  read: (body) => {
    const watchers = (body as { watchers?: unknown } | null)?.watchers;
    return Array.isArray(watchers) ? watchers as Watcher[] : null;
  },
  pollMs: GREPAI_POLL_MS,
});

type IndexAction = 'start' | 'stop' | 'init' | 'rebuild';

async function runIndexAction(slug: string, action: IndexAction): Promise<void> {
  const body = await postProjectAction(`/api/ui/grepai/${encodeURIComponent(slug)}/${action}`, (j, status) => apiErrorMessage(j, { status }));
  if (body.watcher) grepaiStatus.set(body.watcher as Watcher);
}

export function GrepaiSignalLine(): ReactElement | null {
  const signal = useProjectSignal();
  const slug = signal?.project ?? null;
  const watcher = grepaiStatus.use(slug);
  const [busy, setBusy] = useState<IndexAction | null>(null);

  async function act(action: IndexAction): Promise<void> {
    if (!slug) return;
    setBusy(action);
    try {
      await runIndexAction(slug, action);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  // The band runs them project after project and lists a failure: they must reject, not toast.
  const asleep = signal?.asleep ?? false;
  const problems = indexProblems(watcher, asleep, {
    start: () => (slug ? runIndexAction(slug, 'start') : Promise.resolve()),
    init: () => (slug ? runIndexAction(slug, 'init') : Promise.resolve()),
    rebuild: () => (slug ? runIndexAction(slug, 'rebuild') : Promise.resolve()),
    icons: { start: <Play aria-hidden />, init: <Zap aria-hidden />, rebuild: <RefreshCw aria-hidden /> },
  });
  const report = signal?.report;
  useEffect(() => { report?.(problems); });

  // No folder, and no error to name about it: nothing to index.
  if (!signal || !watcher || (watcher.state === 'no-cwd' && !watcher.cwd_error)) return null;

  return (
    <ProjectSignalLine
      icon={<ScanSearch aria-hidden />}
      label={t('agentsGrid.grepaiIndex')}
      text={indexSignal(watcher).text}
      detail={indexDetail(watcher)}
      tone={lineTone(indexTone(watcher, asleep))}
    >
      {watcher.state === 'running' && (
        <ProjectSignalAction label={t('agentsGrid.stopGrepaiWatcher')} busy={busy === 'stop'} onClick={() => void act('stop')}>
          <Square aria-hidden />
        </ProjectSignalAction>
      )}
      {watcher.state === 'stopped' && (
        <ProjectSignalAction label={t('agentsGrid.restartGrepaiWatcher')} tone={asleep ? undefined : 'broken'} busy={busy === 'start'} onClick={() => void act('start')}>
          <Play aria-hidden />
        </ProjectSignalAction>
      )}
      {gaveUp(watcher) && (
        <ProjectSignalAction label={t('agentsGrid.rebuildIndex')} tone={asleep ? undefined : 'broken'} busy={busy === 'rebuild'} onClick={() => void act('rebuild')}>
          <RefreshCw aria-hidden />
        </ProjectSignalAction>
      )}
      {watcher.state === 'not-indexed' && (
        <ProjectSignalAction label={t('agentsGrid.indexProject')} tone={asleep ? undefined : 'attention'} busy={busy === 'init'} onClick={() => void act('init')}>
          <Zap aria-hidden />
        </ProjectSignalAction>
      )}
    </ProjectSignalLine>
  );
}
