'use client';

/**
 * The step library, the "Steps" tab of `/kanban/pipelines`: the built-in
 * step templates and the account's own, each opened in the pipeline
 * editor's inspector (who runs it, its models, instructions, what it hands
 * over and what it proves, label above field). A built-in is read-only and
 * duplicated to be changed; an own template is created, changed (each save
 * a new version, the pipelines that name an earlier one keep it), duplicated
 * or deleted (refused while a pipeline uses it, the daemon says which).
 *
 * The template is edited as the one step it describes: the inspector's
 * fields are handed a one-step pipeline whose edits are read back into the
 * template (`step-library-model.ts`); nothing of a graph is shown.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { toast } from 'sonner';
import { ChevronDown, Copy, Plus, Trash2 } from 'lucide-react';
import { AnchoredPopover } from '@/components/anchored-popover';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useCan } from '@/hooks/use-me';
import { hasKey, t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { HumanStepForm } from './human-step-form';
import { proofText } from './pipeline-editor-model';
import type { PipelineEditorValue } from './pipeline-editor-context';
import { MAX_PROOFS } from './pipeline-edit-model';
import { useLeaveGuard } from './pipeline-leave-guard';
import { ListPane } from './list-pane';
import {
  AddProof, AgentFields, agentTypeLabel, AssigneeField, assigneeText, ContractFields, HumanInstructionsField, IssueLines, Labelled, LegacyRunner,
  PassWhenField, PERSON, ProofRow, RepositoryField, RunnerField,
} from './pipeline-step-editing';
import { agentTypeOfPost, setPassWhen, setRepository, shownAgentType } from './agent-type-model';
import { finishNewStepType, newStepTypePending, subscribeNewStepType, type NewStepTypeRequest } from './new-step-type';
import { STEP_ICONS, templateIcon } from './step-icons';
import { useAgents } from '@/plugins-client/agent-chat/use-agents';
import { repositoryOfKind, type KanbanPipelineView, type PipelineOutputField } from './pipeline-types';
import {
  createStepTemplate, deleteStepTemplate, duplicateStepTemplate, listStepTemplates, templateBody, templateChanged, updateStepTemplate,
  type StepTemplateBody, type StepTemplateView,
} from './step-library-api';
import {
  changeTemplateAgentType, namesAgentType, NEW_TEMPLATE_ID, newTemplateDraft, orderTemplates, stepOfTemplate, switchExecutor, templateIssues, templateOfStep,
} from './step-library-model';
import type { PipelineIssue } from './pipeline-edit-model';
import { baseReplaced } from './kanban-proposal-model';
import { subscribeHandoff, takeHandoff } from './proposal-handoff';

type TileTemplate = Pick<StepTemplateBody, 'icon' | 'executor' | 'kind' | 'agentType' | 'repository'>;

/** A built-in's name and description are the daemon's English: translated by id. */
function nameOf(tpl: StepTemplateView): string {
  const key = `kanbanPipelines.library.builtinName.${tpl.id}`;
  return tpl.builtin && hasKey(key) ? t(key) : tpl.name;
}

function descriptionOf(tpl: StepTemplateView): string {
  const key = `kanbanPipelines.library.builtinDescription.${tpl.id}`;
  return tpl.builtin && hasKey(key) ? t(key) : tpl.description;
}

/** Who runs a template's steps: a person, its agent type, else the post its kind stands for. */
function executorText(tpl: Pick<StepTemplateBody, 'executor' | 'kind' | 'agentType' | 'runner'>): string {
  if (tpl.executor === 'human') return t('kanbanPipelines.agentType.person');
  return agentTypeLabel(tpl.agentType ?? agentTypeOfPost(tpl.runner?.role ?? tpl.kind ?? 'code'));
}

function Section({ title, children }: { title?: string; children: ReactNode }): ReactElement {
  return (
    <section className="flex flex-col gap-1.5">
      {title && <h3 className="m-0 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>}
      {children}
    </section>
  );
}

function TemplateTile({ tpl, size = 'sm' }: { tpl: TileTemplate; size?: 'sm' | 'md' }): ReactElement {
  const Icon = templateIcon(tpl);
  const tint = tpl.executor === 'human' ? '--warning' : '--primary';
  return (
    <span aria-hidden className={cn('grid flex-none place-items-center rounded-lg', size === 'md' ? 'size-9' : 'size-7')}
      style={{ background: `hsl(var(${tint}) / 0.16)`, color: `hsl(var(${tint}))` }}>
      <Icon className={size === 'md' ? 'size-[18px]' : 'size-4'} />
    </span>
  );
}

// ─── List ────────────────────────────────────────────────────────────────

function LibraryList({ templates, selectedId, current, shown, dirty, dirtyNew, canEdit, onSelect, onCreate }: {
  templates: readonly StepTemplateView[];
  selectedId: string | null;
  /** The name and picture of the template shown, for the folded list. */
  current: string;
  shown: TileTemplate | null;
  dirty: boolean;
  dirtyNew: boolean;
  canEdit: boolean;
  onSelect: (id: string) => void;
  onCreate: () => void;
}): ReactElement {
  const { builtin, mine } = orderTemplates(templates);
  const item = (tpl: StepTemplateView) => (
    <li key={tpl.id}>
      <button type="button" data-template-item={tpl.id} aria-current={selectedId === tpl.id ? 'true' : undefined} onClick={() => onSelect(tpl.id)}
        className={cn('flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left transition-colors',
          selectedId === tpl.id ? 'bg-primary/10' : 'hover:bg-muted/60')}>
        <TemplateTile tpl={tpl} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-[13px] font-semibold [overflow-wrap:anywhere] pane-wide:truncate">{nameOf(tpl)}</span>
          <span className="text-[11.5px] text-muted-foreground [overflow-wrap:anywhere] pane-wide:truncate">
            {executorText(tpl)}{tpl.builtin ? '' : ` · ${t('kanbanPipelines.library.version', { version: tpl.version })}`}
          </span>
        </span>
      </button>
    </li>
  );
  return (
    <ListPane label={t('kanbanPipelines.library.label')} current={current} dirty={dirty} icon={shown && <TemplateTile tpl={shown} />}>
      <div className="flex flex-col gap-1">
        <h3 className="m-0 px-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t('kanbanPipelines.library.builtin')}</h3>
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">{builtin.map(item)}</ul>
      </div>
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2 px-3">
          <h3 className="m-0 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t('kanbanPipelines.library.mine')}</h3>
          {canEdit && !dirtyNew && (
            <button type="button" data-template-create onClick={onCreate}
              className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] font-medium text-primary hover:bg-primary/10">
              <Plus className="size-3.5" aria-hidden />{t('kanbanPipelines.library.new')}
            </button>
          )}
        </div>
        {mine.length || dirtyNew ? (
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {mine.map(item)}
            {dirtyNew && (
              <li>
                <button type="button" data-template-item={NEW_TEMPLATE_ID} aria-current={selectedId === NEW_TEMPLATE_ID ? 'true' : undefined}
                  onClick={() => onSelect(NEW_TEMPLATE_ID)}
                  className={cn('w-full rounded-lg px-3 py-2 text-left text-[13px] font-semibold', selectedId === NEW_TEMPLATE_ID ? 'bg-primary/10' : 'hover:bg-muted/60')}>
                  {t('kanbanPipelines.library.notSavedYet')}
                </button>
              </li>
            )}
          </ul>
        ) : <p className="m-0 px-3 text-[12px] text-muted-foreground">{t('kanbanPipelines.library.mineEmpty')}</p>}
      </div>
    </ListPane>
  );
}

// ─── Inspector ───────────────────────────────────────────────────────────

const noop = () => {};
const NO_EXTENSIONS = { kinds: [], proofs: [] };

/**
 * The template's step in the pipeline editor's inspector fields. A one-step
 * pipeline stands for it; an edit there is read back into the template.
 */
function TemplateFields({ draft, readOnly, saving, issues, onChange }: {
  draft: StepTemplateBody;
  readOnly: boolean;
  saving: boolean;
  issues: readonly PipelineIssue[];
  onChange: (next: StepTemplateBody) => void;
}): ReactElement {
  const step = stepOfTemplate(draft);
  const pipeline: KanbanPipelineView = {
    id: ':template', name: draft.name, version: 0, builtin: false, steps: [step], owner_user_id: null, created_at: null, updated_at: null,
  };
  const editor: PipelineEditorValue = {
    pipelines: [pipeline], loading: false, error: null, selected: pipeline, select: noop, selectedStepId: step.id, selectStep: noop,
    project: null, agents: {}, extensions: NO_EXTENSIONS, canEdit: !readOnly, readOnly, reload: async () => {},
    dirty: false, dirtyIds: [], edit: ({ steps }) => { if (steps[0]) onChange(templateOfStep(steps[0], draft)); },
    save: async () => false, discard: noop, resolveConflict: async () => false, create: noop, duplicate: async () => false,
    remove: async () => false, saving, conflict: false, writeError: null, issues,
  };
  const human = draft.executor === 'human';
  const verdict = step.proof.find((p) => p.id === 'review_verdict');
  const otherwise = t('kanbanPipelines.library.otherwise');
  const fields = Object.entries(step.output);
  const agents = useAgents();
  const roleOf = (name: string) => agents.find((a) => a.name.toLowerCase() === name.toLowerCase())?.role ?? undefined;
  const shown = human ? { agentType: null, legacy: null } : shownAgentType(step, roleOf);
  // A new agent type pre-fills the template with that type's settings; a
  // template stored with a kind is converted on the way.
  const run = (next: string) => {
    if (next === PERSON) onChange(switchExecutor(draft, 'human'));
    else onChange(changeTemplateAgentType(human ? switchExecutor(draft, 'agent') : draft, next));
  };
  // A step run by an agent type sets the proof of its pass rule through "Passes when".
  const ruled = (id: string) => namesAgentType(draft) && (id === 'review_verdict' || id === 'approved_by_human');

  if (readOnly) {
    return (
      <div data-template-readonly className="flex flex-col gap-4">
        <Section title={t('kanbanPipelines.agentType.label')}>
          <p data-template-runs className="m-0 rounded-lg bg-muted/50 px-3 py-2 text-[12.5px]">
            {human ? assigneeText(step.assignee) : executorText(draft)}
          </p>
        </Section>
        {!human && (
          <Section title={t('kanbanPipelines.repository.label')}>
            <p data-template-repository className="m-0 rounded-lg bg-muted/50 px-3 py-2 text-[12.5px]">
              {t(`kanbanPipelines.repository.option.${draft.repository ?? repositoryOfKind(step.kind) ?? 'none'}`)}
            </p>
          </Section>
        )}
        <Section title={t('kanbanPipelines.inspector.instructions')}>
          <p className="m-0 whitespace-pre-wrap rounded-lg bg-muted/50 px-3 py-2 text-[12px] text-muted-foreground">
            {step.instructions || t('kanbanPipelines.inspector.noInstructionsHint')}
          </p>
        </Section>
        <Section title={t('kanbanPipelines.inspector.handsOver')}>
          {fields.length ? fields.map(([name, field]) => (
            <div key={name} data-output-field={name} className="flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-1.5 text-[12px]">
              <span className="font-medium">{name}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{fieldText(field)}</span>
            </div>
          )) : <p className="m-0 text-[12px] text-muted-foreground">{t('kanbanPipelines.inspector.handsOverEmpty')}</p>}
        </Section>
        <Section title={t('kanbanPipelines.leavesWhen')}>
          {step.proof.length ? step.proof.map((proof, i) => {
            const { key, vars } = proofText(proof);
            return <p key={i} data-proof={proof.id} className="m-0 rounded-lg bg-muted/50 px-3 py-2 text-[12px] font-medium">{t(key, vars)}</p>;
          }) : <p className="m-0 text-[12px] text-muted-foreground">{t('kanbanPipelines.inspector.noProof')}</p>}
        </Section>
      </div>
    );
  }

  return (
    <fieldset disabled={saving} data-template-fields className="contents">
      <Section>
        <RunnerField value={human ? PERSON : shown.agentType} allowPerson onChange={run}
          issues={issues.filter((x) => RUNNER_FIELDS.has(String(x.path[2])))}
          legacy={shown.legacy ? (
            <LegacyRunner step={step} agentType={shown.agentType} onConvert={() => shown.agentType && run(shown.agentType)} />
          ) : undefined} />
        {namesAgentType(draft) && (
          <>
            <RepositoryField value={step.repository ?? 'none'} issues={issues.filter((x) => x.path[2] === 'repository')}
              onChange={(r) => editor.edit({ name: draft.name, steps: [setRepository(step, r)] })} />
            <PassWhenField step={step} issues={issues.filter((x) => x.path[2] === 'passWhen')}
              onChange={(p) => editor.edit({ name: draft.name, steps: [setPassWhen(step, p)] })} />
          </>
        )}
      </Section>
      {human ? (
        <Section>
          <AssigneeField editor={editor} pipeline={pipeline} step={step} />
          <HumanInstructionsField editor={editor} pipeline={pipeline} step={step} />
        </Section>
      ) : (
        <Section title={t('kanbanPipelines.inspector.agent')}>
          <AgentFields editor={editor} pipeline={pipeline} step={step} />
        </Section>
      )}
      <Section title={t('kanbanPipelines.inspector.handsOver')}>
        <ContractFields editor={editor} pipeline={pipeline} step={step} />
      </Section>
      {human && (
        <Section title={t('kanbanPipelines.human.formPreview')}>
          <div data-human-preview className="rounded-lg bg-muted/40 p-3">
            <HumanStepForm fields={step.output} preview values={{}}
              verdict={verdict && verdict.id === 'review_verdict' ? { field: verdict.field, passes: verdict.equals } : null} />
          </div>
        </Section>
      )}
      <Section title={t('kanbanPipelines.leavesWhen')}>
        {step.proof.map((proof, i) => {
          const { key, vars } = proofText(proof);
          if (ruled(proof.id)) {
            return <p key={`${i}:${proof.id}`} data-proof={proof.id} className="m-0 rounded-lg bg-muted/50 px-3 py-2 text-[12px] font-medium">{t(key, vars)}</p>;
          }
          return (
            <div key={`${i}:${proof.id}`} data-proof={proof.id} className="flex flex-col gap-1">
              <ProofRow editor={editor} pipeline={pipeline} step={step} index={i} otherwise={otherwise}
                issues={issues.filter((x) => x.path[2] === 'proof' && x.path[3] === i)}>
                <span className="font-medium">{t(key, vars)}</span>
              </ProofRow>
            </div>
          );
        })}
        {step.proof.length < MAX_PROOFS && <AddProof editor={editor} pipeline={pipeline} step={step} />}
        <IssueLines issues={issues.filter((x) => x.path[2] === 'proof' && typeof x.path[3] !== 'number')} />
        <p className="m-0 text-[11.5px] text-muted-foreground/80">{otherwise}</p>
      </Section>
    </fieldset>
  );
}

/** The issues the runner picker shows: who runs the template's steps. */
const RUNNER_FIELDS = new Set(['agentType', 'role', 'agent', 'executor', 'kind', 'runner']);

/**
 * The template's icon: a dropdown whose every entry shows the icon beside
 * its name, the first one the icon the template draws when it names none.
 */
function IconPicker({ tpl, disabled, onChange }: { tpl: TileTemplate; disabled: boolean; onChange: (icon: string) => void }): ReactElement {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const { icon: current, ...rest } = tpl;
  const Current = templateIcon(tpl);
  const label = (name: string) => (name ? t(`kanbanPipelines.library.icons.${name}`) : t('kanbanPipelines.library.iconDefault'));
  return (
    <>
      <button ref={anchor} type="button" data-template-icon={current ?? ''} aria-haspopup="listbox" aria-expanded={open} disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className="flex h-8 min-w-0 items-center gap-2 rounded-md border border-input bg-muted/40 px-2 text-left text-[12.5px] disabled:opacity-60 [@media_(pointer:coarse)]:text-[16px]">
        <Current className="size-4 flex-none" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{label(current ?? '')}</span>
        <ChevronDown className="size-3.5 flex-none text-muted-foreground" aria-hidden />
      </button>
      <AnchoredPopover open={open} onClose={() => setOpen(false)} anchorRef={anchor} align="start" width={240} label={t('kanbanPipelines.library.icon')}>
        <ul role="listbox" aria-label={t('kanbanPipelines.library.icon')} className="m-0 flex max-h-[50vh] list-none flex-col gap-0.5 overflow-y-auto p-1.5">
          {['', ...Object.keys(STEP_ICONS)].map((name) => {
            const Icon = name ? STEP_ICONS[name]! : templateIcon(rest);
            const selected = (current ?? '') === name;
            return (
              <li key={name || 'default'}>
                <button type="button" role="option" aria-selected={selected} data-template-icon-option={name || 'default'}
                  onClick={() => { onChange(name); setOpen(false); }}
                  className={cn('flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-muted', selected && 'bg-primary/10')}>
                  <Icon className="size-4 flex-none text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{label(name)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </AnchoredPopover>
    </>
  );
}

function Chip({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'accent' }): ReactElement {
  return (
    <span className={cn('inline-flex flex-none items-center rounded-full px-2 py-0.5 text-[11px] font-medium',
      tone === 'accent' ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground')}>
      {children}
    </span>
  );
}

function fieldText(field: PipelineOutputField): string {
  return field.type === 'enum'
    ? t('kanbanPipelines.fieldType.enumOf', { values: field.values.join(' · ') })
    : t(`kanbanPipelines.fieldType.${field.type}`);
}

// ─── Page ────────────────────────────────────────────────────────────────

type Note = { error: string | null; conflict: boolean; issues: PipelineIssue[] };
const NO_NOTE: Note = { error: null, conflict: false, issues: [] };

export function StepLibrary(): ReactElement {
  const canEdit = useCan('kanban-pipelines:manage') === true;
  const [templates, setTemplates] = useState<StepTemplateView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // One draft at a time: the template being changed, or a new one.
  // `baseVersion`: an agent's change opened from its card is saved from the
  // version it was proposed against, not the one listed now (a newer one
  // answers a conflict instead of being overwritten). `baseCreatedAt`: the
  // template it was proposed against, which a save names, so one deleted and
  // created again under its id since answers a conflict too.
  const [draft, setDraft] = useState<{ id: string; body: StepTemplateBody; baseVersion?: number; baseCreatedAt?: number } | null>(null);
  const [note, setNote] = useState<Note>(NO_NOTE);
  const [saving, setSaving] = useState(false);

  const reload = useCallback(async () => {
    const read = await listStepTemplates();
    if (read.ok) { setTemplates(read.value); setError(null); } else setError(read.error);
    setLoading(false);
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  const [handoffs, setHandoffs] = useState(0);
  useEffect(() => subscribeHandoff(() => setHandoffs((n) => n + 1)), []);

  const stored = useMemo(() => templates.find((tpl) => tpl.id === selectedId) ?? null, [templates, selectedId]);
  const isNew = selectedId === NEW_TEMPLATE_ID;
  const selected = isNew ? null : stored ?? templates[0] ?? null;
  const body: StepTemplateBody | null = draft && draft.id === (isNew ? NEW_TEMPLATE_ID : selected?.id)
    ? draft.body : selected ? templateBody(selected) : null;
  const dirty = !!draft && (draft.id === NEW_TEMPLATE_ID || (selected !== null && draft.id === selected.id && templateChanged(selected, draft.body)));
  const readOnly = !canEdit || (!isNew && (selected?.builtin ?? true));
  // The library's draft lives in this component only: the page's tab back to
  // the pipelines unmounts it, so that tab asks as a link out does.
  useLeaveGuard(dirty, '[data-leaves-steps]');

  /** Moving to another template drops an unsaved change, once the person agreed. */
  const leave = async (): Promise<boolean> => {
    if (!dirty) return true;
    return confirmAction({
      title: t('kanbanPipelines.library.leaveTitle'),
      description: t('kanbanPipelines.library.leaveDescription'),
      confirmLabel: t('kanbanPipelines.library.leaveConfirm'),
      destructive: true,
    });
  };
  // An agent's proposal opened from its card: taken once the library is read,
  // as the unsaved draft of the template it changes, or of a new one. An
  // unsaved draft already here is only replaced once the person agreed.
  useEffect(() => {
    if (loading || !canEdit) return;
    const next = takeHandoff('step');
    if (!next) return;
    const target = next.id === null ? null : templates.find((tpl) => tpl.id === next.id);
    if (next.id !== null && (!target || target.builtin)) return;
    // Deleted and created again under its id since: not the template the
    // change was made from. Said aside, so a draft being edited keeps its notes.
    if (target && baseReplaced(next, target)) {
      toast.error(t('kanbanPipelines.proposal.baseReplaced.step'));
      return;
    }
    const id = target ? target.id : NEW_TEMPLATE_ID;
    void (async () => {
      if (dirty && !(await confirmAction({
        title: t('kanbanPipelines.proposal.replaceTitle'),
        description: t('kanbanPipelines.proposal.replaceDescription'),
        confirmLabel: t('kanbanPipelines.proposal.replaceConfirm'),
        destructive: true,
      }))) return;
      setDraft({
        id, body: next.body,
        ...(target && next.version !== null ? { baseVersion: next.version } : {}),
        ...(target && next.baseCreatedAt != null ? { baseCreatedAt: next.baseCreatedAt } : {}),
      });
      setNote(NO_NOTE);
      setSelectedId(id);
    })();
  }, [loading, canEdit, templates, handoffs, dirty]);

  // "Create a new step type…" from a pipeline's "+": a fresh draft, once per
  // request; saving it hands the template back to the pipeline, Cancel nothing.
  const [pendingType, setPendingType] = useState(() => newStepTypePending());
  useEffect(() => subscribeNewStepType(() => setPendingType(newStepTypePending())), []);
  const answered = useRef<NewStepTypeRequest | null>(null);
  useEffect(() => {
    if (loading || !canEdit || !pendingType || answered.current === pendingType) return;
    answered.current = pendingType;
    setDraft({ id: NEW_TEMPLATE_ID, body: newTemplateDraft(t('kanbanPipelines.library.newName')) });
    setNote(NO_NOTE);
    setSelectedId(NEW_TEMPLATE_ID);
  }, [loading, canEdit, pendingType]);
  const cancelNewType = () => {
    setDraft(null);
    setNote(NO_NOTE);
    finishNewStepType(null);
  };

  const select = async (id: string) => {
    if (id === selectedId) return;
    if (!(await leave())) return;
    if (draft && draft.id !== id) setDraft(null);
    setNote(NO_NOTE);
    setSelectedId(id);
  };
  const create = async () => {
    if (!(await leave())) return;
    setDraft({ id: NEW_TEMPLATE_ID, body: newTemplateDraft(t('kanbanPipelines.library.newName')) });
    setNote(NO_NOTE);
    setSelectedId(NEW_TEMPLATE_ID);
  };
  const change = (next: StepTemplateBody) => {
    if (readOnly || saving) return;
    const id = isNew ? NEW_TEMPLATE_ID : selected!.id;
    setDraft((current) => {
      const kept = current?.id === id ? current : null;
      return {
        id, body: next,
        ...(kept?.baseVersion !== undefined ? { baseVersion: kept.baseVersion } : {}),
        ...(kept?.baseCreatedAt !== undefined ? { baseCreatedAt: kept.baseCreatedAt } : {}),
      };
    });
  };

  const save = async () => {
    if (!body || readOnly || saving) return;
    setSaving(true);
    try {
      const own = draft?.id === selected?.id ? draft : null;
      const from = own?.baseVersion !== undefined ? { ...selected!, version: own.baseVersion } : selected!;
      const written = isNew
        ? await createStepTemplate(templateBody(body))
        : await updateStepTemplate(from, templateBody(body), own?.baseCreatedAt);
      if (!written.ok) { setNote({ error: written.error, conflict: written.conflict, issues: written.issues }); return; }
      setNote(NO_NOTE);
      setDraft(null);
      setTemplates((all) => [...all.filter((tpl) => tpl.id !== written.value.id), written.value]);
      setSelectedId(written.value.id);
      if (isNew && newStepTypePending()) finishNewStepType(written.value);
    } finally {
      setSaving(false);
    }
  };
  const duplicate = async () => {
    if (!selected || !canEdit || saving || !(await leave())) return;
    setSaving(true);
    try {
      const copy = await duplicateStepTemplate(selected.id);
      if (!copy.ok) { setNote({ error: copy.error, conflict: false, issues: [] }); return; }
      setNote(NO_NOTE);
      setDraft(null);
      setTemplates((all) => [...all, copy.value]);
      setSelectedId(copy.value.id);
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    if (isNew) { setDraft(null); setSelectedId(null); setNote(NO_NOTE); return; }
    if (!selected || readOnly || saving) return;
    const yes = await confirmAction({
      title: t('kanbanPipelines.library.deleteTitle', { name: selected.name }),
      description: t('kanbanPipelines.library.deleteDescription'),
      confirmLabel: t('kanbanPipelines.edit.delete'),
      destructive: true,
    });
    if (!yes) return;
    setSaving(true);
    try {
      const gone = await deleteStepTemplate(selected.id);
      // Refused while a pipeline uses it: the daemon names the pipelines.
      if (!gone.ok) { setNote({ error: gone.error, conflict: false, issues: [] }); return; }
      setNote(NO_NOTE);
      setDraft(null);
      setTemplates((all) => all.filter((tpl) => tpl.id !== selected.id));
      setSelectedId(null);
    } finally {
      setSaving(false);
    }
  };
  const reloadAfterConflict = async () => {
    setDraft(null);
    setNote(NO_NOTE);
    await reload();
  };

  const placed = templateIssues(note.issues);
  const nameIssues = placed.header.filter((i) => i.path[0] === 'name');
  const shownTemplate = body ?? null;

  return (
    // The container `pane-wide:` measures.
    <div className="flex min-h-0 flex-1 flex-col [container-type:inline-size]">
    <div data-step-library className="timon-island-backdrop flex min-h-0 flex-1 flex-col gap-[var(--timon-island-gap)] overflow-y-auto rounded-[var(--timon-island-radius)] p-1 pane-wide:flex-row pane-wide:overflow-hidden pane-wide:p-[var(--timon-island-gap)]">
      <LibraryList templates={templates} selectedId={isNew ? NEW_TEMPLATE_ID : selected?.id ?? null} dirtyNew={draft?.id === NEW_TEMPLATE_ID}
        current={isNew ? shownTemplate?.name ?? '' : selected ? nameOf(selected) : t('kanbanPipelines.library.label')} shown={shownTemplate} dirty={dirty}
        canEdit={canEdit} onSelect={(id) => void select(id)} onCreate={() => void create()} />
      {/* The same layout as the pipelines: one header bar (name and badges
          on the left, actions on the right), the template's fields below. */}
      <div data-template-workspace className="flex min-w-0 flex-none flex-col gap-[var(--timon-island-gap)] pane-wide:min-h-0 pane-wide:flex-1">
        {shownTemplate && !error && (
          <div data-template-header className="timon-island flex flex-none flex-col gap-2 px-3 py-3 pane-wide:px-4">
                <header className="flex flex-wrap items-center gap-3 pane-wide:flex-nowrap">
                  <span className="flex min-w-0 flex-auto flex-wrap items-center gap-2 pane-wide:flex-1 pane-wide:flex-nowrap">
                    {/* Narrow, the list's button above shows the picture and the name. */}
                    <span className="hidden pane-wide:contents"><TemplateTile tpl={shownTemplate} /></span>
                    {readOnly ? (
                      <h2 className="sr-only m-0 min-w-0 text-[16px] font-semibold pane-wide:not-sr-only pane-wide:truncate">{selected ? nameOf(selected) : shownTemplate.name}</h2>
                    ) : (
                      <Input data-template-name aria-label={t('kanbanPipelines.library.name')} value={shownTemplate.name} maxLength={120}
                        disabled={saving} onChange={(e) => change({ ...shownTemplate, name: e.target.value })}
                        className={cn('h-8 w-full min-w-0 max-w-full text-[15px] font-semibold pane-wide:w-64', nameIssues.length && 'ring-1 ring-destructive')} />
                    )}
                    {!isNew && selected && <Chip>{t(selected.builtin ? 'kanbanPipelines.badge.builtin' : 'kanbanPipelines.badge.mine')}</Chip>}
                    {readOnly && <Chip>{t('kanbanPipelines.readOnly')}</Chip>}
                    {dirty && <Chip tone="accent">{t(isNew ? 'kanbanPipelines.edit.notSavedYet' : 'kanbanPipelines.edit.unsaved')}</Chip>}
                  </span>
                  <span className="flex flex-wrap items-center gap-1.5 pane-wide:flex-none">
                    {isNew && pendingType && (
                      <Button type="button" size="sm" variant="ghost" data-template-cancel-new-type disabled={saving} onClick={cancelNewType}>
                        {t('kanbanPipelines.library.cancelNewType')}
                      </Button>
                    )}
                    {canEdit && !isNew && selected && (
                      <Button type="button" size="sm" variant={selected.builtin ? 'default' : 'ghost'} data-template-duplicate disabled={saving}
                        onClick={() => void duplicate()}>
                        <Copy aria-hidden />{t(selected.builtin ? 'kanbanPipelines.edit.duplicateToEdit' : 'kanbanPipelines.edit.duplicate')}
                      </Button>
                    )}
                    {!readOnly && !(isNew && pendingType) && (
                      <Button type="button" size="sm" variant="ghost" data-template-delete disabled={saving} onClick={() => void remove()}
                        className="text-destructive hover:bg-destructive/10 hover:text-destructive">
                        <Trash2 aria-hidden />{t('kanbanPipelines.edit.delete')}
                      </Button>
                    )}
                    {!readOnly && dirty && !isNew && (
                      <Button type="button" size="sm" variant="ghost" data-template-discard disabled={saving}
                        onClick={() => { setDraft(null); setNote(NO_NOTE); }}>
                        {t('kanbanPipelines.edit.discard')}
                      </Button>
                    )}
                    {!readOnly && (
                      <Button type="button" size="sm" data-template-save disabled={!dirty || saving || note.conflict} onClick={() => void save()}>
                        {t(saving ? 'kanbanPipelines.edit.saving' : 'kanbanPipelines.edit.save')}
                      </Button>
                    )}
                  </span>
                </header>
                <p className="m-0 text-[12px] text-muted-foreground">
                  {selected?.builtin
                    ? t('kanbanPipelines.library.builtinNote')
                    : isNew ? t('kanbanPipelines.library.newNote')
                      : t('kanbanPipelines.library.versionNote', { version: selected?.version ?? 1 })}
                </p>
                {!canEdit && <p className="m-0 rounded-lg bg-muted/60 px-3 py-2 text-[12.5px] text-muted-foreground">{t('kanbanPipelines.edit.noRight')}</p>}
                {note.conflict ? (
                  <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg bg-warning/10 px-3 py-2 text-[12.5px] text-warning">
                    <span data-template-conflict className="min-w-0 flex-1">{t('kanbanPipelines.library.conflict')}</span>
                    <Button type="button" size="sm" variant="ghost" data-template-reload onClick={() => void reloadAfterConflict()}>
                      {t('kanbanPipelines.edit.reload')}
                    </Button>
                  </div>
                ) : note.issues.length > 0 ? (
                  <p role="alert" data-template-refused className="m-0 rounded-lg bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">
                    {t('kanbanPipelines.library.refused', { count: note.issues.length })}
                  </p>
                ) : note.error && (
                  <p role="alert" data-template-error className="m-0 rounded-lg bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">{note.error}</p>
                )}
                {isNew && pendingType && (
                  <p data-template-new-type className="m-0 rounded-lg bg-muted/60 px-3 py-2 text-[12.5px] text-muted-foreground">
                    {t('kanbanPipelines.library.newTypeNote')}
                  </p>
                )}
                <IssueLines issues={placed.header} />
          </div>
        )}
        <section aria-label={t('kanbanPipelines.library.editor')} className="timon-island flex min-w-0 flex-none flex-col overflow-y-auto pane-wide:min-h-0 pane-wide:flex-1">
          {error ? <p role="alert" className="m-auto p-6 text-[13px] text-destructive">{error}</p>
            : !shownTemplate ? <p className="m-auto p-6 text-[13px] text-muted-foreground">{t(loading ? 'kanbanPipelines.library.loading' : 'kanbanPipelines.library.empty')}</p>
              : (
              <div data-template-editor={isNew ? NEW_TEMPLATE_ID : selected?.id} className="mx-auto flex w-full max-w-xl flex-col gap-4 p-3 pane-wide:p-5">
                {readOnly ? (
                  <p className="m-0 text-[12.5px]">{selected ? descriptionOf(selected) : shownTemplate.description}</p>
                ) : (
                  <Labelled label={t('kanbanPipelines.library.description')}>
                    <Textarea data-template-description rows={2} maxLength={500} value={shownTemplate.description} disabled={saving}
                      placeholder={t('kanbanPipelines.library.descriptionHint')}
                      onChange={(e) => change({ ...shownTemplate, description: e.target.value })}
                      className="text-[12.5px] md:text-[12.5px]" />
                  </Labelled>
                )}
                {!readOnly && (
                  <div className="flex flex-col gap-1 text-[12px]">
                    <span className="font-medium">{t('kanbanPipelines.library.icon')}</span>
                    <IconPicker tpl={shownTemplate} disabled={saving} onChange={(icon) => {
                      const { icon: _old, ...rest } = shownTemplate;
                      change(icon ? { ...rest, icon } : rest);
                    }} />
                  </div>
                )}
                <TemplateFields draft={shownTemplate} readOnly={readOnly} saving={saving} issues={placed.step} onChange={change} />
              </div>
            )}
        </section>
      </div>
    </div>
    </div>
  );
}
