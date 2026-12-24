'use client';

/**
 * The project's row "Adjustments for this project" (`project.settings`, in
 * the panel's Pipelines section, under the default pipeline) and its
 * screen: a pipeline drawn as the project runs it, read-only for its
 * structure (the steps and their arrows are the pipeline's, as is who runs
 * each step), and an inspector whose every field may be changed for this
 * project only. A changed field is marked "adjusted for this project", says
 * what the pipeline has, and goes back to it in one click; only what differs
 * is stored (`pipeline-adjustment-model.ts`), the daemon judges the result.
 *
 * Only an account's own pipelines are adjusted: a built-in is duplicated
 * first. Writing needs `kanban-pipelines:manage` and `projects:manage`;
 * without them the screen reads.
 */
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useProjectSettings } from '@/components/project-settings-slot';
import { useCan } from '@/hooks/use-me';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { listKanbanPipelines, listPipelineAdjustments, resetPipelineAdjustment, savePipelineAdjustment } from './pipeline-api';
import {
  adjustedFields, adjustedPipeline, adjustedStepIds, fieldValueText, patchOf, placeAdjustmentIssues, resetField, withStepPatch,
  type AdjustableStepField, type AdjustmentSteps,
} from './pipeline-adjustment-model';
import { defaultRepositoryOf, setPassWhen, setRepository } from './agent-type-model';
import type { PipelineIssue } from './pipeline-edit-model';
import type { PipelineEditorValue } from './pipeline-editor-context';
import { orderPipelines } from './pipeline-editor-model';
import {
  AddProof, AgentFields, AssigneeField, ContractFields, DeadlineField, HumanInstructionsField, IssueLines, PassWhenField, ProofRow, RepositoryField,
} from './pipeline-step-editing';
import { Canvas, pipelineName, runnerText, stepTitle } from './product-pipeline-editor';
import { onProjectDefaultChanged, readList, storedDefault } from './project-default-pipeline-setting';
import { proofText } from './pipeline-editor-model';
import type { KanbanPipelineView, PipelineExtensions, PipelineStepView } from './pipeline-types';
import { InspectorSelect } from './inspector-select';

const NO_EXTENSIONS: PipelineExtensions = { kinds: [], proofs: [] };
const NO_AGENTS: Readonly<Record<string, string>> = Object.freeze(Object.create(null) as Record<string, string>);
const noop = () => {};

/** The editor value the inspector's fields and the canvas read, over the adjusted pipeline. */
function editorOver(
  pipeline: KanbanPipelineView, stepId: string, select: (id: string) => void, readOnly: boolean, saving: boolean,
  issues: PipelineIssue[], edit: PipelineEditorValue['edit'],
): PipelineEditorValue {
  return {
    pipelines: [pipeline], loading: false, error: null, selected: pipeline, select: noop, selectedStepId: stepId, selectStep: select,
    project: null, agents: NO_AGENTS, extensions: NO_EXTENSIONS, canEdit: !readOnly, readOnly, reload: async () => {},
    dirty: false, dirtyIds: [], edit, save: async () => false, discard: noop, resolveConflict: async () => false, create: noop,
    duplicate: async () => false, remove: async () => false, saving, conflict: false, writeError: null, issues,
  };
}

/** One changed field: what it is, what the pipeline has, and the way back to it. */
function AdjustedLine({ field, base, onReset, readOnly }: {
  field: AdjustableStepField; base: PipelineStepView; onReset: () => void; readOnly: boolean;
}): ReactElement {
  const value = fieldValueText(base, field);
  return (
    <li data-adjusted-field={field} className="flex items-center gap-2 rounded-md bg-primary/10 px-2.5 py-1.5 text-[12px]">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="font-medium">{t(`kanbanPipelines.adjust.field.${field}`)}</span>
        <span className="truncate text-[11.5px] text-muted-foreground">
          {value === null ? t('kanbanPipelines.adjust.pipelineNone') : t('kanbanPipelines.adjust.pipelineValue', { value })}
        </span>
      </span>
      {!readOnly && (
        <Button type="button" size="sm" variant="ghost" data-adjusted-reset={field} onClick={onReset}
          aria-label={t('kanbanPipelines.adjust.resetField', { field: t(`kanbanPipelines.adjust.field.${field}`) })}>
          <RotateCcw aria-hidden />{t('kanbanPipelines.adjust.reset')}
        </Button>
      )}
    </li>
  );
}

/** The selected step's fields, as the project runs it; arrows and who runs it stay the pipeline's. */
function AdjustmentInspector({ editor, pipeline, base, steps, onSteps, readOnly }: {
  editor: PipelineEditorValue;
  pipeline: KanbanPipelineView;
  base: KanbanPipelineView;
  steps: AdjustmentSteps;
  onSteps: (next: AdjustmentSteps) => void;
  readOnly: boolean;
}): ReactElement | null {
  const step = pipeline.steps.find((s) => s.id === editor.selectedStepId) ?? pipeline.steps[0];
  const baseStep = base.steps.find((s) => s.id === step?.id);
  if (!step || !baseStep) return null;
  const changed = adjustedFields(steps, step.id);
  const patch = (next: PipelineStepView) => editor.edit({ name: pipeline.name, steps: pipeline.steps.map((s) => (s.id === step.id ? next : s)) });
  const issuesOf = (...prefixes: string[]) => editor.issues.filter((i) => i.path[0] === 'steps' && pipeline.steps[i.path[1] as number]?.id === step.id
    && prefixes.some((p) => String(i.path[2]) === p));
  const chain = step.scope === 'part' && step.createdBy === 'daemon';
  const ruled = (id: string) => step.agentType !== undefined && (id === 'review_verdict' || id === 'approved_by_human');
  return (
    <aside data-adjustment-inspector={step.id} aria-label={t('kanbanPipelines.inspector.label')}
      className="flex w-full flex-none flex-col gap-4 rounded-xl bg-card p-3 pane-wide:w-80 pane-wide:overflow-y-auto pane-wide:p-4">
      <fieldset disabled={editor.saving} className="contents">
        <header className="flex flex-col gap-0.5">
          <span className="text-[14px] font-semibold">{stepTitle(step)}</span>
          <span data-adjust-runner className="text-[11.5px] text-muted-foreground">
            {step.kind === 'human' ? t('kanbanPipelines.agentType.person') : runnerText(step, NO_AGENTS)}
          </span>
          <span className="text-[11.5px] text-muted-foreground/80">{t('kanbanPipelines.adjust.fixed')}</span>
        </header>
        {changed.length > 0 && (
          <ul data-adjusted-fields className="m-0 flex list-none flex-col gap-1 p-0">
            {changed.map((field) => (
              <AdjustedLine key={field} field={field} base={baseStep} readOnly={readOnly} onReset={() => onSteps(resetField(steps, step.id, field))} />
            ))}
          </ul>
        )}
        {!chain ? (
          <p className="m-0 text-[12px] text-muted-foreground">{t('kanbanPipelines.adjust.notAdjustable')}</p>
        ) : (
          <>
            {step.agentType !== undefined && (
              <>
                <RepositoryField value={step.repository ?? defaultRepositoryOf(step.agentType)} issues={issuesOf('repository', 'kind')}
                  onChange={(r) => patch(setRepository(step, r))} />
                <PassWhenField step={step} issues={issuesOf('passWhen')} onChange={(p) => patch(setPassWhen(step, p))} />
              </>
            )}
            {step.kind === 'human' ? (
              <>
                <AssigneeField editor={editor} pipeline={pipeline} step={step} />
                <DeadlineField editor={editor} pipeline={pipeline} step={step} />
                <HumanInstructionsField editor={editor} pipeline={pipeline} step={step} />
              </>
            ) : <AgentFields editor={editor} pipeline={pipeline} step={step} />}
            <section className="flex flex-col gap-1.5">
              <h3 className="m-0 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t('kanbanPipelines.inspector.handsOver')}</h3>
              <ContractFields editor={editor} pipeline={pipeline} step={step} />
            </section>
            <section className="flex flex-col gap-1.5">
              <h3 className="m-0 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t('kanbanPipelines.leavesWhen')}</h3>
              {step.proof.map((proof, i) => {
                const { key, vars } = proofText(proof);
                const body = <span className="font-medium">{t(key, vars)}</span>;
                return ruled(proof.id) || readOnly ? (
                  <p key={`${i}:${proof.id}`} data-proof={proof.id} className="m-0 rounded-lg bg-muted/50 px-3 py-2 text-[12px]">{body}</p>
                ) : (
                  <div key={`${i}:${proof.id}`} data-proof={proof.id} className="flex flex-col gap-1">
                    <ProofRow editor={editor} pipeline={pipeline} step={step} index={i} otherwise={t('kanbanPipelines.library.otherwise')}
                      issues={issuesOf('proof')}>{body}</ProofRow>
                  </div>
                );
              })}
              {!readOnly && <AddProof editor={editor} pipeline={pipeline} step={step} />}
            </section>
          </>
        )}
      </fieldset>
    </aside>
  );
}

function AdjustmentsDialog({ project, pipelines, stored, canWrite, onClose, onSaved }: {
  project: string;
  pipelines: KanbanPipelineView[];
  stored: ReadonlyMap<string, AdjustmentSteps>;
  canWrite: boolean;
  onClose: () => void;
  onSaved: (pipelineId: string, steps: AdjustmentSteps) => void;
}): ReactElement {
  const [pipelineId, setPipelineId] = useState(() => pipelines.find((p) => stored.has(p.id))?.id ?? pipelines[0]?.id ?? '');
  const base = pipelines.find((p) => p.id === pipelineId) ?? null;
  const [steps, setSteps] = useState<AdjustmentSteps>(() => stored.get(pipelineId) ?? {});
  const [stepId, setStepId] = useState<string>(() => base?.steps[0]?.id ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<PipelineIssue[]>([]);
  const dirty = JSON.stringify(steps) !== JSON.stringify(stored.get(pipelineId) ?? {});
  const readOnly = !canWrite;

  const pick = (id: string) => {
    setPipelineId(id);
    setSteps(stored.get(id) ?? {});
    setStepId(pipelines.find((p) => p.id === id)?.steps[0]?.id ?? '');
    setError(null);
    setIssues([]);
  };
  const shown = useMemo(() => (base ? adjustedPipeline(base, steps) : null), [base, steps]);
  const editor = useMemo(() => {
    if (!shown || !base) return null;
    return editorOver(shown, stepId, setStepId, readOnly, saving, placeAdjustmentIssues(issues, shown.steps), ({ steps: next }) => {
      if (readOnly) return;
      const edited = next.find((s) => s.id === stepId);
      const original = base.steps.find((s) => s.id === stepId);
      if (edited && original) setSteps((all) => withStepPatch(all, stepId, patchOf(original, edited)));
    });
  }, [shown, base, stepId, readOnly, saving, issues]);
  // The canvas is the pipeline's structure: drawn read-only, a click selects.
  const canvasEditor = useMemo(() => (editor ? { ...editor, readOnly: true, canEdit: false } : null), [editor]);

  const save = async () => {
    if (!base || readOnly || saving) return;
    setSaving(true);
    try {
      const written = await savePipelineAdjustment(project, base.id, steps);
      if (!written.ok) { setError(written.error); setIssues(written.issues); return; }
      setError(null);
      setIssues([]);
      setSteps(written.steps);
      onSaved(base.id, written.steps);
    } finally {
      setSaving(false);
    }
  };
  const resetAll = async () => {
    if (!base || readOnly || saving) return;
    setSaving(true);
    try {
      const gone = await resetPipelineAdjustment(project, base.id);
      if (!gone.ok) { setError(gone.error); return; }
      setError(null);
      setIssues([]);
      setSteps({});
      onSaved(base.id, {});
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent data-pipeline-adjustments-dialog={project}
        className="flex max-h-[90vh] w-[min(1100px,95vw)] max-w-none flex-col gap-3 overflow-hidden p-3 [container-type:inline-size] sm:p-6">
        <DialogTitle>{t('kanbanPipelines.adjust.title')}</DialogTitle>
        <DialogDescription>{t('kanbanPipelines.adjust.description', { project })}</DialogDescription>
        {!pipelines.length ? (
          <p className="m-0 text-[12.5px] text-muted-foreground">{t('kanbanPipelines.adjust.none')}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <InspectorSelect data-adjust-pipeline aria-label={t('kanbanPipelines.adjust.pipeline')} value={pipelineId} className={cn('w-64 max-w-full')}
                disabled={saving} onChange={(e) => pick(e.target.value)}>
                {pipelines.map((p) => (
                  <option key={p.id} value={p.id}>{stored.has(p.id) ? t('kanbanPipelines.adjust.pipelineAdjusted', { name: p.name }) : p.name}</option>
                ))}
              </InspectorSelect>
              {readOnly && <span className="text-[11.5px] text-muted-foreground">{t('kanbanPipelines.adjust.noRight')}</span>}
            </div>
            {error && <p role="alert" data-adjust-error className="m-0 rounded-lg bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">{error}</p>}
            <IssueLines issues={issues.filter((i) => i.path[0] !== 'steps')} />
            {shown && editor && canvasEditor && (
              <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto rounded-xl bg-muted/40 p-1.5 pane-wide:flex-row pane-wide:overflow-hidden pane-wide:p-3">
                <div className="min-w-0 flex-none pane-wide:flex-1 pane-wide:overflow-auto">
                  <Canvas pipeline={shown} editor={canvasEditor} adjusted={adjustedStepIds(steps)} />
                </div>
                <AdjustmentInspector editor={editor} pipeline={shown} base={base!} steps={steps} onSteps={setSteps} readOnly={readOnly} />
              </div>
            )}
          </>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {canWrite && stored.has(pipelineId) && (
            <Button type="button" size="sm" variant="ghost" data-adjust-reset-all disabled={saving} onClick={() => void resetAll()} className="mr-auto">
              {t('kanbanPipelines.adjust.resetAll')}
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>{t('kanbanPipelines.adjust.close')}</Button>
          {canWrite && (
            <Button type="button" size="sm" data-adjust-save disabled={!dirty || saving} onClick={() => void save()}>
              {t(saving ? 'kanbanPipelines.edit.saving' : 'kanbanPipelines.edit.save')}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function PipelineAdjustmentsSetting(): ReactElement | null {
  const settings = useProjectSettings();
  const project = settings?.project ?? null;
  const canPipelines = useCan('kanban-pipelines:manage') === true;
  const canProjects = useCan('projects:manage') === true;
  const canWrite = canPipelines && canProjects;
  const [pipelines, setPipelines] = useState<KanbanPipelineView[] | null>(null);
  const [stored, setStored] = useState<ReadonlyMap<string, AdjustmentSteps>>(new Map());
  const [projectDefault, setProjectDefault] = useState<KanbanPipelineView | null>(null);
  const [open, setOpen] = useState(false);

  const reload = useCallback(async () => {
    if (!project) return;
    const [listed, adjustments, seen] = await Promise.all([listKanbanPipelines(), listPipelineAdjustments(project), readList(project)]);
    // Only an account's own pipelines are adjusted: a built-in is duplicated first.
    setPipelines(listed.ok ? orderPipelines(listed.value).mine : []);
    setStored(adjustments.ok ? new Map([...adjustments.value].map(([id, a]) => [id, a.steps])) : new Map());
    const id = storedDefault(seen?.projectDefault ?? null);
    setProjectDefault(id ? seen?.pipelines.find((p) => p.id === id) ?? null : null);
  }, [project]);
  useEffect(() => { void reload(); }, [reload]);
  // The Default pipeline row above writes the default: follow it.
  useEffect(() => onProjectDefaultChanged((changed) => { if (changed === project) void reload(); }), [project, reload]);

  if (!project || pipelines === null) return null;
  const count = [...stored.keys()].filter((id) => pipelines.some((p) => p.id === id)).length;
  // With a default pipeline, the line says first whether it runs adjusted here.
  const defaultAdjusted = !!projectDefault && stored.has(projectDefault.id) && pipelines.some((p) => p.id === projectDefault.id);
  const parts = projectDefault
    ? [t(defaultAdjusted ? 'kanbanPipelines.adjust.rowDefaultAdjusted' : 'kanbanPipelines.adjust.rowDefaultAsWritten', { name: pipelineName(projectDefault) })]
    : [];
  if (count > (defaultAdjusted ? 1 : 0)) parts.push(t('kanbanPipelines.adjust.rowAdjusted', { count }));
  if (!parts.length) parts.push(t('kanbanPipelines.adjust.rowNone'));
  return (
    <div data-pipeline-adjustments={project} className="flex min-w-0 items-center gap-2 rounded-md px-2.5 py-2">
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] font-medium text-foreground">{t('kanbanPipelines.adjust.rowTitle')}</div>
        <div data-pipeline-adjustments-status={count} data-pipeline-adjustments-default={projectDefault ? String(defaultAdjusted) : undefined}
          className="truncate text-[11px] text-muted-foreground">
          {parts.join(' · ')}
        </div>
        {/* The pipelines themselves are written there; a plain link, the settings may have no router. */}
        <a href={`/kanban/pipelines?project=${encodeURIComponent(project)}`} data-pipeline-adjustments-page
          className="text-[11px] font-medium text-primary hover:underline">
          {t('kanbanPipelines.adjust.openPage')}
        </a>
      </div>
      <Button type="button" variant="outline" size="sm" data-pipeline-adjustments-open onClick={() => setOpen(true)} className="shrink-0">
        {t('kanbanPipelines.adjust.open')}
      </Button>
      {open && (
        <AdjustmentsDialog project={project} pipelines={pipelines} stored={stored} canWrite={canWrite} onClose={() => setOpen(false)}
          onSaved={(id, steps) => setStored((all) => {
            const next = new Map(all);
            if (Object.keys(steps).length) next.set(id, steps);
            else next.delete(id);
            return next;
          })} />
      )}
    </div>
  );
}
