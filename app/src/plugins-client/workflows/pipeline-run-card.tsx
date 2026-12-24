'use client';

/**
 * On a run's page, what each Pipeline block of the run started: its root task
 * on the board, and how the chain ended. A run cancelled while a chain ran
 * did not stop it: the card says so, the chain is stopped on the board.
 */
import Link from 'next/link';
import { SquareKanban } from 'lucide-react';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { safeJson, type RunNode, type WorkflowDefinition } from './types';

type PipelineNodeOutput = { taskId?: unknown; pipeline?: unknown; outcome?: unknown; reason?: unknown; mergedSha?: unknown };

/** One line per Pipeline block that has run: its latest attempt. */
export type PipelineRunView = {
  nodeId: string; label: string; taskId: string | null; pipeline: string;
  state: 'running' | 'done' | 'failed' | 'cancelled'; reason: string | null; mergedSha: string | null;
};

export function pipelineRunViews(definition: WorkflowDefinition, nodes: readonly RunNode[]): PipelineRunView[] {
  const views: PipelineRunView[] = [];
  for (const node of definition.nodes) {
    if (node.type !== 'kanban.pipeline') continue;
    const row = nodes.filter((item) => item.node_id === node.id).sort((a, b) => b.attempt - a.attempt)[0];
    if (!row || row.status === 'pending' || row.status === 'skipped') continue;
    const output = (safeJson(row.output) ?? {}) as PipelineNodeOutput;
    const state = row.status === 'cancelled' ? 'cancelled'
      : output.outcome === 'done' ? 'done'
        : output.outcome === 'failed' || row.status === 'error' ? 'failed' : 'running';
    views.push({
      nodeId: node.id, label: node.label || node.id,
      taskId: typeof output.taskId === 'string' ? output.taskId : null,
      pipeline: typeof output.pipeline === 'string' ? output.pipeline : String(node.config.pipeline ?? ''),
      state, reason: typeof output.reason === 'string' ? output.reason : null,
      mergedSha: typeof output.mergedSha === 'string' ? output.mergedSha : null,
    });
  }
  return views;
}

const TONE: Record<PipelineRunView['state'], string> = {
  running: 'text-[hsl(var(--info))]', done: 'text-[hsl(var(--success))]', failed: 'text-destructive', cancelled: 'text-muted-foreground',
};

export function PipelineRunCards({ views }: { views: readonly PipelineRunView[] }) {
  if (views.length === 0) return null;
  return (
    <div className="space-y-2 px-2 pb-2">
      {views.map((view) => (
        <div key={view.nodeId} className="rounded-xl bg-muted/50 p-3" data-pipeline-run={view.state}>
          <div className="flex items-center gap-1.5 text-[11px] font-semibold"><SquareKanban className="size-3.5 text-primary" aria-hidden />{view.label}</div>
          <p className={cn('mt-1 text-[12px] font-medium', TONE[view.state])}>{t(`workflows.pipelineRun.state.${view.state}`)}</p>
          {view.reason && <p className="mt-0.5 text-[11px] text-muted-foreground">{t(`workflows.pipelineRun.reason.${view.reason}`)}</p>}
          {view.state === 'cancelled' && view.taskId && <p className="mt-0.5 text-[11px] text-muted-foreground">{t('workflows.pipelineRun.cancelledHint')}</p>}
          {view.mergedSha && <p className="mt-0.5 text-[11px] tabular-nums text-muted-foreground">{t('workflows.pipelineRun.merged', { sha: view.mergedSha.slice(0, 10) })}</p>}
          {view.taskId && (
            <Link href={`/kanban?task=${encodeURIComponent(view.taskId)}`} className="mt-1.5 inline-block text-[11px] text-primary hover:underline">{t('workflows.pipelineRun.openTask')}</Link>
          )}
        </div>
      ))}
    </div>
  );
}
