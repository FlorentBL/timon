'use client';

import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { finishNewStepType, hasNewStepTypeOutcome, newStepTypePending, subscribeNewStepType } from './new-step-type';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { PipelineEditorHost } from './pipeline-editor-host';
import { StepLibrary } from './step-library';
import { WorkflowReturnLink } from '@/plugins-client/workflows/workflow-return-link';

type Tab = 'pipelines' | 'steps';

/** `?tab=steps` opens the step library; anything else, the pipelines. */
export function readPipelinesTab(search: string): Tab {
  return new URLSearchParams(search).get('tab') === 'steps' ? 'steps' : 'pipelines';
}

/** `/kanban/pipelines`: how a job goes through the Kanban, pipeline by
 *  pipeline, and the library of steps the pipelines are made of. */
export function KanbanPipelinesPage(): ReactElement {
  const [tab, setTab] = useState<Tab>(() => readPipelinesTab(typeof window === 'undefined' ? '' : window.location.search));
  const open = useCallback((next: Tab) => {
    // Leaving the Steps tab another way than Save or Cancel gives the pipeline nothing.
    if (next === 'pipelines' && newStepTypePending()) finishNewStepType(null);
    setTab(next);
    // The tab is in the address, so a reload or a shared link opens it again.
    const url = new URL(window.location.href);
    if (next === 'steps') url.searchParams.set('tab', 'steps');
    else url.searchParams.delete('tab');
    window.history.replaceState(window.history.state, '', url);
  }, []);
  // "Create a new step type…" opens the Steps tab; its save or cancel comes back.
  useEffect(() => subscribeNewStepType(() => {
    if (newStepTypePending()) open('steps');
    else if (hasNewStepTypeOutcome()) open('pipelines');
  }), [open]);
  const tabButton = (id: Tab, label: string) => (
    <button type="button" role="tab" id={`kanban-pipelines-tab-${id}`} aria-selected={tab === id} aria-controls={`kanban-pipelines-panel-${id}`}
      data-pipelines-tab={id} data-leaves-steps={tab === 'steps' && id !== 'steps' ? '' : undefined} onClick={() => open(id)}
      className={cn('rounded-md px-3 py-1 text-[13px] font-medium transition-colors',
        tab === id ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
      {label}
    </button>
  );
  return (
    // The page can be a narrow island in a wide window: its margins follow its own width.
    <div className="h-full min-h-0 [container-type:inline-size]">
    <div className="relative z-[1] flex h-full min-h-0 flex-col px-2 pb-2 pt-3 pane-wide:px-6 pane-wide:pb-4">
      <header className="flex flex-wrap items-center gap-3 pb-3">
        <Link
          href="/kanban"
          aria-label={t('kanbanPipelines.backToKanban')}
          className="grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ArrowLeft className="size-4" aria-hidden />
        </Link>
        <h1 className="m-0 text-[22px] font-semibold -tracking-[0.01em]">{t('kanbanPipelines.title')}</h1>
        <span className="text-[13px] text-muted-foreground">{t('kanbanPipelines.subtitle')}</span>
        <WorkflowReturnLink />
        <div role="tablist" aria-label={t('kanbanPipelines.tabs.label')} className="ml-auto flex items-center gap-1 rounded-lg bg-muted/60 p-1">
          {tabButton('pipelines', t('kanbanPipelines.tabs.pipelines'))}
          {tabButton('steps', t('kanbanPipelines.tabs.steps'))}
        </div>
      </header>
      {/* What the open tab holds, in one line: the two are siblings, not a page and its annex. */}
      <p data-pipelines-tab-hint={tab} className="m-0 pb-3 text-[12.5px] text-muted-foreground">
        {t(tab === 'steps' ? 'kanbanPipelines.tabs.stepsHint' : 'kanbanPipelines.tabs.pipelinesHint')}
      </p>
      <div role="tabpanel" id={`kanban-pipelines-panel-${tab}`} aria-labelledby={`kanban-pipelines-tab-${tab}`} className="flex min-h-0 flex-1 flex-col">
        {tab === 'steps' ? <StepLibrary /> : <PipelineEditorHost />}
      </div>
    </div>
    </div>
  );
}
