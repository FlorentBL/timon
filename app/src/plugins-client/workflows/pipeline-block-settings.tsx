'use client';

/**
 * The inspector of the workflow's Pipeline block (`kanban.pipeline`): the
 * project, the pipeline among those that can run there (the others offered
 * disabled, with their reason, as on the series plan card), the root task's
 * title and description, and the links to the Pipelines page.
 *
 * Nothing about the pipeline's steps is set here: the pipeline, its project
 * adjustments and the agent types decide.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Plus } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { hasKey, t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { planPipelineOptions, unavailableText, type PlanPipelineOption } from '@/lib/series-plan-pipelines';
import { useProjects } from '@/plugins-client/agent-chat/use-agents';
import type { KanbanPipelineView } from '@/plugins-client/kanban/pipeline-types';
import { pipelineCreatedSince, pipelinesPageHref, rememberPipelineReturn, takePipelineReturn, workflowNodeHref } from './pipeline-block-model';
import type { Workflow, WorkflowNode } from './types';

const INPUT = 'h-8 text-xs [@media_(pointer:coarse)]:text-[16px]';
const SELECT = 'h-8 w-full rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media_(pointer:coarse)]:text-[16px]';

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Label className="text-[11px] font-medium text-muted-foreground">{label}</Label>
      {children}
      {hint && <p className="text-[10px] leading-snug text-muted-foreground/70">{hint}</p>}
    </div>
  );
}

/** A built-in's name in the person's language, a person's pipeline by its own. */
export function pipelineOptionName(option: Pick<PlanPipelineOption, 'id' | 'name' | 'builtin'>): string {
  const key = `kanbanPipelines.builtinName.${option.id}`;
  return option.builtin && hasKey(key) ? t(key) : option.name;
}

function reasonText(option: PlanPipelineOption): string | null {
  if (!option.unavailable) return null;
  const { key, vars } = unavailableText(option.unavailable);
  return t(key, vars);
}

/** The pipelines the account sees, judged for `project` (none: not judged). */
function usePipelines(project: string): KanbanPipelineView[] | null {
  const [listed, setListed] = useState<KanbanPipelineView[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    setListed(null);
    const query = project ? `?project=${encodeURIComponent(project)}` : '';
    void fetch(`/api/ui/kanban/pipelines${query}`, { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() as Promise<{ pipelines?: KanbanPipelineView[] }> : { pipelines: [] }))
      .then((value) => { if (!cancelled) setListed(Array.isArray(value.pipelines) ? value.pipelines : []); })
      .catch(() => { if (!cancelled) setListed([]); });
    return () => { cancelled = true; };
  }, [project]);
  return listed;
}

export function PipelineBlockSettings({ workflow, node, onChange }: {
  workflow: Workflow;
  node: WorkflowNode;
  onChange: (config: Record<string, unknown>) => void;
}) {
  const config = node.config;
  const workflowId = workflow.id;
  const nodeId = node.id;
  const project = str(config.project);
  const pipeline = str(config.pipeline);
  const projects = useProjects();
  const listed = usePipelines(project);
  const options = useMemo(() => planPipelineOptions(listed ?? []), [listed]);
  const chosen = options.find((option) => option.id === pipeline);
  const set = (patch: Record<string, unknown>) => {
    const next = { ...config, ...patch };
    for (const [key, value] of Object.entries(patch)) if (value === undefined || value === '') delete next[key];
    onChange(next);
  };

  // Back from "New pipeline…": the pipeline made meanwhile goes into the
  // block. Once per list read: the errand is taken, a second pass finds none.
  const latest = useRef({ config, onChange });
  latest.current = { config, onChange };
  useEffect(() => {
    if (!listed) return;
    const errand = takePipelineReturn(workflowId, nodeId);
    if (!errand) return;
    const created = pipelineCreatedSince(errand.known, listed);
    const { config: current, onChange: change } = latest.current;
    if (created && created !== current.pipeline) change({ ...current, pipeline: created });
  }, [listed, workflowId, nodeId]);

  const returnTo = workflowNodeHref(workflow.slug, node.id);
  const leaveToCreate = () => rememberPipelineReturn({ workflowId: workflow.id, nodeId: node.id, known: (listed ?? []).map((p) => p.id) });

  return (
    <div className="space-y-3">
      <Field label={t('workflows.fields.project')}>
        <select className={SELECT} value={project} onChange={(event) => set({ project: event.target.value })}>
          <option value="">—</option>
          {projects.map((item) => <option key={item.slug} value={item.slug}>{item.name || item.slug}</option>)}
          {project && !projects.some((item) => item.slug === project) && <option value={project}>{project}</option>}
        </select>
      </Field>
      <Field label={t('workflows.pipelineBlock.pipeline')} hint={project ? undefined : t('workflows.pipelineBlock.pickProject')}>
        <select className={SELECT} value={pipeline} onChange={(event) => set({ pipeline: event.target.value })} disabled={!listed}>
          <option value="">{listed ? '—' : t('common.loading')}</option>
          {options.map((option) => {
            const reason = reasonText(option);
            return (
              <option key={option.id} value={option.id} disabled={!!reason && option.id !== pipeline}>
                {reason ? t('workflows.pipelineBlock.optionUnavailable', { name: pipelineOptionName(option), reason }) : pipelineOptionName(option)}
              </option>
            );
          })}
          {pipeline && listed && !chosen && <option value={pipeline}>{t('workflows.pipelineBlock.missing', { id: pipeline })}</option>}
        </select>
        {chosen && reasonText(chosen) && <p className="text-[10.5px] leading-snug text-destructive" data-pipeline-unavailable="">{reasonText(chosen)}</p>}
        {pipeline && listed && !chosen && <p className="text-[10.5px] leading-snug text-destructive">{t('workflows.pipelineBlock.missingHint')}</p>}
      </Field>
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {chosen && (
          <a href={pipelinesPageHref({ pipeline: chosen.id, project, returnTo })} className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline" data-pipeline-open="">
            <ExternalLink className="size-3" aria-hidden />{t('workflows.pipelineBlock.open')}
          </a>
        )}
        <a href={pipelinesPageHref({ project, returnTo })} onClick={leaveToCreate} className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline" data-pipeline-new="">
          <Plus className="size-3" aria-hidden />{t('workflows.pipelineBlock.new')}
        </a>
      </div>
      <Field label={t('workflows.fields.title')} hint={t('workflows.pipelineBlock.titleHint')}>
        {/* i18n-exempt: a sample template path, read as typed */}
        <Input value={str(config.title)} placeholder="{{input.text}}" onChange={(event) => set({ title: event.target.value })} className={INPUT} />
      </Field>
      <Field label={t('workflows.fields.description')}>
        <Textarea value={str(config.description)} onChange={(event) => set({ description: event.target.value })} className="min-h-[88px] text-xs [@media_(pointer:coarse)]:text-[16px]" />
      </Field>
      <Field label={t('workflows.pipelineBlock.base')} hint={t('workflows.pipelineBlock.baseHint')}>
        {/* code-font: a git branch name, read by git as typed; i18n-exempt: a sample branch name */}
        <Input value={str(config.base)} placeholder="main" onChange={(event) => set({ base: event.target.value.trim() })} className={cn(INPUT, 'font-mono')} />
      </Field>
      <p className="text-[10.5px] leading-snug text-muted-foreground/80">{t('workflows.pipelineBlock.explain')}</p>
    </div>
  );
}
