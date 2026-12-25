'use client';

/**
 * The project's row "Default pipeline" (`project.settings`, beside the
 * pipeline adjustments): the Kanban pipeline its new tasks and series start in
 * when nobody names one (`orchestrator/src/project-default-pipeline.ts`). The
 * row shows its name, its steps and who would run it in this project (the
 * planner card's crew), or none; its menu lists the account's pipelines, those
 * that cannot run here disabled with why, "None" to clear it, and the
 * Pipelines page.
 *
 * A default the daemon no longer applies (deleted, an agent type left without
 * an agent) stays named, with the reason: new work falls back meanwhile.
 * Writing it needs `projects:manage`; without it the row reads.
 */

import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAgentIdentities } from '@/components/agent-avatar';
import { useProjectSettings } from '@/components/project-settings-slot';
import { CrewStack, crewFaces } from '@/components/series-plan-form';
import { useCan } from '@/hooks/use-me';
import { apiErrorMessage, responseErrorMessage } from '@/lib/api-error';
import { t } from '@/lib/i18n';
import { blocCrew } from '@/lib/series-plan-crew';
import { planPipelineOptions, projectDefaultRefusalText, type ProjectDefaultRefusal } from '@/lib/series-plan-pipelines';
import { pipelineName, stepTitle } from './product-pipeline-editor';
import type { KanbanPipelineView } from './pipeline-types';

type ProjectDefaultRead = { pipeline: string | null; refusal: ProjectDefaultRefusal | null };
type ListRead = { pipelines: KanbanPipelineView[]; projectDefault: ProjectDefaultRead | null };

/** The reason a default is not applied, in one sentence. */
function defaultRefusalText(refusal: ProjectDefaultRefusal): string {
  const { key, vars } = projectDefaultRefusalText(refusal);
  return t(key, vars);
}

/** The id the project stores, usable or not; null when it names none. */
export function storedDefault(read: ProjectDefaultRead | null): string | null {
  return read?.pipeline ?? read?.refusal?.pipeline ?? null;
}

/** Its steps in order, as one line: "Code → Review → Merge → Doc". */
export function stepsLine(pipeline: Pick<KanbanPipelineView, 'steps'>): string {
  return pipeline.steps.map(stepTitle).join(' → ');
}

/** The pipelines as this project sees them, with its default; null when they cannot be read. */
export async function readList(project: string): Promise<ListRead | null> {
  try {
    const res = await fetch(`/api/ui/kanban/pipelines?project=${encodeURIComponent(project)}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const body = (await res.json()) as { pipelines?: KanbanPipelineView[]; project_default?: ProjectDefaultRead };
    return { pipelines: Array.isArray(body.pipelines) ? body.pipelines : [], projectDefault: body.project_default ?? null };
  } catch {
    return null;
  }
}

/**
 * Who reads the project's default besides this row (the adjustments row says
 * whether it is adjusted): told after a successful write, so it does not keep
 * naming the old default until the panel is reopened.
 */
const defaultListeners = new Set<(project: string) => void>();

/** Calls `listener` with the project whose default was just written; returns the unsubscribe. */
export function onProjectDefaultChanged(listener: (project: string) => void): () => void {
  defaultListeners.add(listener);
  return () => { defaultListeners.delete(listener); };
}

/** Writes the project's default (null clears it); the error to show, or null. */
async function writeDefault(project: string, pipeline: string | null): Promise<string | null> {
  try {
    const res = await fetch(`/api/ui/projects/${encodeURIComponent(project)}/meta`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ default_pipeline: pipeline }),
    });
    return res.ok ? null : await responseErrorMessage(res);
  } catch {
    return apiErrorMessage(null);
  }
}

export function ProjectDefaultPipelineSetting(): ReactElement | null {
  const settings = useProjectSettings();
  const project = settings?.project ?? null;
  const canWrite = useCan('projects:manage') === true;
  const { identityOf } = useAgentIdentities();
  const [read, setRead] = useState<ListRead | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!project) return;
    setRead(await readList(project));
  }, [project]);
  useEffect(() => { void reload(); }, [reload]);

  if (!project || !read) return null;
  const options = planPipelineOptions(read.pipelines);
  const id = storedDefault(read.projectDefault);
  const current = id ? read.pipelines.find((p) => p.id === id) ?? null : null;
  const refusal = read.projectDefault?.refusal ?? null;
  const option = id ? options.find((o) => o.id === id) ?? null : null;
  const crew = current?.crew && option
    ? crewFaces(blocCrew(option.id, option, { pilot: '', pipelines: { [option.id]: current.crew } }), identityOf, () => null, () => false)
    : [];
  const name = current ? pipelineName(current) : id;

  const pick = async (next: string) => {
    const value = next === '' ? null : next;
    if (value === id || saving) return;
    setSaving(true);
    try {
      const failed = await writeDefault(project, value);
      setError(failed);
      if (!failed) {
        for (const listener of defaultListeners) listener(project);
        await reload();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div data-project-default-pipeline={project} className="flex min-w-0 flex-col gap-1 rounded-md px-2.5 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-[12.5px] font-medium text-foreground">{t('kanbanPipelines.projectDefault.rowTitle')}</div>
          <div data-project-default-name={id ?? ''} className="truncate text-[11px] text-muted-foreground">
            {name ?? t('kanbanPipelines.projectDefault.none')}
            {current && current.steps.length > 0 && <span> · {stepsLine(current)}</span>}
          </div>
        </div>
        {crew.length > 0 && <CrewStack bloc={name ?? ''} faces={crew} />}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="sm" data-project-default-open disabled={saving} className="shrink-0"
              aria-label={t('kanbanPipelines.projectDefault.change')}>
              {t('kanbanPipelines.projectDefault.choose')}<ChevronDown aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-80 max-w-[90vw]">
            <DropdownMenuLabel>{t('kanbanPipelines.projectDefault.menuLabel')}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={id ?? ''} onValueChange={(v) => void pick(v)}>
              {options.map((o) => (
                <DropdownMenuRadioItem key={o.id} value={o.id} data-project-default-choice={o.id}
                  disabled={!canWrite || !!o.unavailable || o.id === 'code-group'}>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate">{pipelineName(o)}</span>
                    {(o.unavailable || o.id === 'code-group') && (
                      <span className="text-[11px] text-muted-foreground">
                        {o.unavailable ? defaultRefusalText({ pipeline: o.id, reason: 'unavailable', unavailable: o.unavailable })
                          : t('kanbanPipelines.projectDefault.grouped')}
                      </span>
                    )}
                  </span>
                </DropdownMenuRadioItem>
              ))}
              <DropdownMenuRadioItem value="" data-project-default-choice="" disabled={!canWrite}>
                {t('kanbanPipelines.projectDefault.clear')}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            {/* A plain link: the settings may have no router. */}
            <DropdownMenuItem asChild>
              <a href={`/kanban/pipelines?project=${encodeURIComponent(project)}`} data-project-default-page>
                {t('kanbanPipelines.adjust.openPage')}
              </a>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <p className="m-0 text-[11px] text-muted-foreground">{t('kanbanPipelines.projectDefault.hint')}</p>
      {refusal && (
        <p role="status" data-project-default-refused={refusal.reason} className="m-0 text-[11px] text-amber-700 dark:text-amber-300">
          {t('kanbanPipelines.projectDefault.refused', { reason: defaultRefusalText(refusal) })}
        </p>
      )}
      {!canWrite && <p className="m-0 text-[11px] text-muted-foreground">{t('kanbanPipelines.projectDefault.noRight')}</p>}
      {error && <p role="alert" data-project-default-error className="m-0 text-[11px] text-destructive">{error}</p>}
    </div>
  );
}
