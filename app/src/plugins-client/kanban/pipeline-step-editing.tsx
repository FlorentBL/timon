'use client';

/**
 * The editing controls of the product's pipeline editor: the "+" that inserts
 * a step on an arrow, and the inspector's fields when the selected pipeline
 * can be changed (an own pipeline, with `kanban-pipelines:manage`). Every
 * change goes through `editor.edit` with the whole steps list, rewritten by
 * the pure helpers of `pipeline-edit-model.ts`; nothing here talks to the
 * daemon.
 */

import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { ChevronDown, Plus, Trash2, type LucideIcon } from 'lucide-react';
import { AnchoredPopover } from '@/components/anchored-popover';
import { ModelPickerPopover, type ModelPick, type ModelPickerTriggerProps } from '@/components/model-picker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { hasKey, t } from '@/lib/i18n';
import { useAgents } from '@/plugins-client/agent-chat/use-agents';
import { cn } from '@/lib/utils';
import type { PipelineEditorValue } from './pipeline-editor-context';
import {
  agentTypeOfPost, BUILTIN_AGENT_TYPES, canChooseAgentType, decisionFields, decisionOn, defaultRepositoryOf, passWhenOf, setAgentType, setPassWhen,
  setRepository, shownAgentType, toAgentStep, toPersonStep,
} from './agent-type-model';
import { startNewStepType } from './new-step-type';
import { setReplaceNotice } from './replace-notice';
import { templateIcon } from './step-icons';
import {
  APPROVAL_PROOF, canAddApproval, defaultStep, templateKindOf,
  ENUM_VALUE, FIELD_TYPES, fieldOfType, insertableJobKinds, insertableKinds, insertGithubStep,
  insertPluginStep, MAX_INSTRUCTIONS_LENGTH, MAX_ITERATIONS, MAX_VISITS, partLine, setStepConfig,
  failTargets, isEarlier, setMaxVisits, setTransition, transitionTargets, humanStep, insertBuiltStep, templateStep, setAssignee, setDeadline, MAX_DEADLINE_HOURS,
  insertFirstStep, replaceableKinds, replaceStep, STEP_KIND_ORDER, type ReplaceRemoval,
  MAX_OUTPUT_FIELDS, MAX_PROOFS, newProof, parseEnumValues, PROOF_FIELD_TYPE, proofFields, removeOutputField, removeProof,
  setOnFail, setOutputField, setPublicationApproval, setProof, setStepFallback, setStepModel, SLUG, issueField, stepIssues, uniqueFieldName, updateStep,
  detachedFromTemplate, isInheritedField, isInheritedProof, fallbackFromTemplate, fallbackNeverLocked, modelFromTemplate, resetStepFallback,
  resetStepModel, setStepNeverSwitch,
  type InheritedContract, type PipelineIssue, type ProofId,
} from './pipeline-edit-model';
import { readInheritedContract } from './pipeline-api';
import { useStepLibrary, type StepTemplateView } from './step-library-api';
import { hasApproval, stepEvents, visitBudget } from './pipeline-editor-model';
import { STEP_REPOSITORY } from './pipeline-types';
import { InspectorSelect, INSPECTOR_FIELD } from './inspector-select';
import type {
  ChainStepKind, GithubStepKind, KanbanPipelineView, PassWhen, PipelineConfigValue, PipelineFieldType, PipelineOutputField, PipelineStepKind, PipelineStepProof,
  PipelineStepView, PluginFieldView, PluginStepKindView, StepRepository,
} from './pipeline-types';


/** Applies `patch` to one step of the selected pipeline. */
function useStepPatch(editor: PipelineEditorValue, pipeline: KanbanPipelineView) {
  return (id: string, patch: (step: PipelineStepView) => PipelineStepView) =>
    editor.edit({ name: pipeline.name, steps: updateStep(pipeline.steps, id, patch) });
}

/**
 * What the step's template gives it (`readInheritedContract`); null while it
 * is read, or when it cannot be, and the editor then keeps the whole contract
 * as given.
 */
function useInheritedContract(ref: string | undefined): InheritedContract | null {
  const [read, setRead] = useState<{ ref: string; value: InheritedContract | null } | null>(null);
  useEffect(() => {
    if (!ref) return;
    let live = true;
    void readInheritedContract(ref).then((value) => { if (live) setRead({ ref, value }); });
    return () => { live = false; };
  }, [ref]);
  return ref && read?.ref === ref ? read.value : null;
}

/** A step made from a template: where it comes from, and the deliberate way to rewrite what it gives. */
function TemplateLink({ template, onDetach }: { template: string; onDetach: () => void }): ReactElement {
  return (
    <div data-step-template={template} className="flex flex-col gap-1 rounded-lg bg-muted/50 px-2.5 py-2">
      <p className="m-0 text-[11.5px] text-muted-foreground">{t('kanbanPipelines.edit.templateLinked', { template })}</p>
      <Button type="button" variant="ghost" size="sm" data-step-template-detach className="self-start" onClick={onDetach}>
        {t('kanbanPipelines.edit.templateDetach')}
      </Button>
    </div>
  );
}

/** The API's refusals about one part of a step, in the daemon's words, where the field is. */
export function IssueLines({ issues }: { issues: readonly PipelineIssue[] }): ReactElement | null {
  if (!issues.length) return null;
  return (
    <ul data-step-issues className="m-0 flex list-none flex-col gap-0.5 p-0">
      {issues.map((issue, i) => (
        <li key={i} role="alert" className="rounded-md bg-destructive/10 px-2 py-1 text-[11.5px] text-destructive">{issue.message}</li>
      ))}
    </ul>
  );
}

// ─── "+" on an arrow ─────────────────────────────────────────────────────

/** One entry of the "+" menu: the template's icon, its name and a muted line. */
function InsertEntry({ icon: Icon, name, hint, onClick, data }: {
  icon: LucideIcon; name: string; hint?: string; onClick: () => void; data: Record<string, string>;
}): ReactElement {
  return (
    <button type="button" {...data} onClick={onClick} className="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-muted">
      <Icon className="size-4 flex-none text-muted-foreground" aria-hidden />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-[13px]">{name}</span>
        {hint && <span className="truncate text-[11.5px] text-muted-foreground">{hint}</span>}
      </span>
    </button>
  );
}

/** A step of the "+" list, built against the pipeline's steps (null for a
 *  template that names no runner). A new agent's step names its agent type;
 *  a doc keeps its post, the librarian's, which only a doc step holds. */
export type StepChoice = (steps: readonly PipelineStepView[]) => PipelineStepView | null;

const kindChoice = (kind: ChainStepKind): StepChoice => (steps) => {
  const step = defaultStep(kind, steps);
  return kind === 'doc' ? step : setAgentType(step, agentTypeOfPost(kind));
};

/**
 * The list every "+" opens, and "Replace with…" too: the built-in kinds that
 * fit (`kinds`), a person's step, then the account's own templates by name and
 * icon, ending with "Create a new step type…", which opens the Steps tab on a
 * fresh draft and comes back with the step made from it (`onCreateType`).
 */
function StepChoices({ open, title, kinds, kindLabel, onPick, onCreateType }: {
  open: boolean;
  title: string;
  kinds: readonly ChainStepKind[];
  kindLabel: (kind: PipelineStepKind) => string;
  onPick: (choice: StepChoice) => void;
  onCreateType: () => void;
}): ReactElement {
  // The account's own templates: the built-in ones are the kinds above.
  const library = useStepLibrary(open).filter((tpl) => !tpl.builtin);
  // A doc is written once the chain has ended: a doc template only where a doc fits.
  const fits = (template: StepTemplateView) => {
    const kind = templateKindOf(template);
    return kind === 'human' || (kind !== undefined && (kind !== 'doc' || kinds.includes('doc')));
  };
  return (
    <div className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto p-2">
      <p className="m-0 px-2 pb-1 text-[11.5px] text-muted-foreground">{title}</p>
      {kinds.map((kind) => (
        <InsertEntry key={kind} data={{ 'data-insert-kind': kind }} onClick={() => onPick(kindChoice(kind))}
          icon={templateIcon({ executor: 'agent', kind })} name={kindLabel(kind)} />
      ))}
      <InsertEntry data={{ 'data-insert-kind': 'human' }} onClick={() => onPick(humanStep)} icon={templateIcon({ executor: 'human' })}
        name={kindLabel('human')} hint={t('kanbanPipelines.edit.insertPersonHint')} />
      {library.some(fits) && (
        <p className="m-0 px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {t('kanbanPipelines.edit.fromLibrary')}
        </p>
      )}
      {library.filter(fits).map((template) => (
        <InsertEntry key={template.id} data={{ 'data-insert-template': `${template.id}@${template.version}` }}
          onClick={() => onPick((steps) => templateStep(template, steps))} icon={templateIcon(template)} name={template.name}
          hint={template.description || undefined} />
      ))}
      <button type="button" data-insert-new-type onClick={onCreateType}
        className="mt-1 flex items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] font-medium text-primary hover:bg-primary/10">
        <Plus className="size-4 flex-none" aria-hidden />{t('kanbanPipelines.edit.newStepType')}
      </button>
    </div>
  );
}

/**
 * The "+" on the arrow after `afterId`, opening the step list; the step
 * picked is inserted there. Absent when nothing fits after that step (a doc
 * leads nowhere).
 */
export function InsertStepButton({
  editor, pipeline, afterId, kindLabel,
}: {
  editor: PipelineEditorValue;
  pipeline: KanbanPipelineView;
  afterId: string;
  kindLabel: (kind: PipelineStepKind) => string;
}): ReactElement | null {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const kinds = insertableKinds(pipeline.steps, afterId);
  if (editor.readOnly || !kinds.length) return null;
  const pick = (choice: StepChoice) => {
    const step = choice(pipeline.steps);
    if (!step) return;
    const next = insertBuiltStep(pipeline.steps, afterId, step);
    editor.edit({ name: pipeline.name, steps: next.steps });
    editor.selectStep(next.id);
    setOpen(false);
  };
  return (
    <>
      <button
        ref={anchor}
        type="button"
        data-insert-after={afterId}
        aria-label={t('kanbanPipelines.edit.insertAfter', { step: afterId })}
        aria-expanded={open}
        disabled={editor.saving}
        onClick={() => setOpen((o) => !o)}
        className="grid size-6 place-items-center rounded-full bg-card text-muted-foreground shadow-sm ring-1 ring-success/50 transition-colors hover:bg-primary hover:text-primary-foreground"
      >
        <Plus className="size-3.5" aria-hidden />
      </button>
      <AnchoredPopover open={open} onClose={() => setOpen(false)} anchorRef={anchor} align="start" width={260}
        label={t('kanbanPipelines.edit.insertTitle')}>
        <StepChoices open={open} title={t('kanbanPipelines.edit.insertTitle')} kinds={kinds} kindLabel={kindLabel} onPick={pick}
          onCreateType={() => { setOpen(false); startNewStepType({ pipelineId: pipeline.id, afterId }); }} />
      </AnchoredPopover>
    </>
  );
}

/**
 * The one control of an empty pipeline's canvas: "+ Add the first step",
 * opening the same list as every "+". The step picked starts the chain.
 */
export function FirstStepButton({ editor, pipeline, kindLabel }: {
  editor: PipelineEditorValue;
  pipeline: KanbanPipelineView;
  kindLabel: (kind: PipelineStepKind) => string;
}): ReactElement | null {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  if (editor.readOnly) return null;
  const pick = (choice: StepChoice) => {
    const step = choice([]);
    if (!step) return;
    const next = insertFirstStep(step);
    editor.edit({ name: pipeline.name, steps: next.steps });
    editor.selectStep(next.id);
    setOpen(false);
  };
  return (
    <>
      <Button ref={anchor} type="button" variant="outline" size="sm" data-add-first-step aria-expanded={open} disabled={editor.saving}
        onClick={() => setOpen((o) => !o)}>
        <Plus aria-hidden />{t('kanbanPipelines.edit.addFirstStep')}
      </Button>
      <AnchoredPopover open={open} onClose={() => setOpen(false)} anchorRef={anchor} align="start" width={260}
        label={t('kanbanPipelines.edit.insertTitle')}>
        {/* A doc is written once the chain has ended: never the first step. */}
        <StepChoices open={open} title={t('kanbanPipelines.edit.insertTitle')} kinds={STEP_KIND_ORDER.filter((k) => k !== 'doc')}
          kindLabel={kindLabel} onPick={pick}
          onCreateType={() => { setOpen(false); startNewStepType({ pipelineId: pipeline.id, afterId: '' }); }} />
      </AnchoredPopover>
    </>
  );
}

/**
 * "Replace with…" on a part step: the same list as "+"; the step picked takes
 * the place, id and arrows of this one (`replaceStep`), and what it could not
 * keep is said under the step until the next edit (`replace-notice.ts`).
 * Opened from the step's menu on the canvas and from the inspector.
 */
export function ReplaceStepList({ editor, pipeline, step, kindLabel, open, onDone }: {
  editor: PipelineEditorValue;
  pipeline: KanbanPipelineView;
  step: PipelineStepView;
  kindLabel: (kind: PipelineStepKind) => string;
  open: boolean;
  onDone: () => void;
}): ReactElement {
  const pick = (choice: StepChoice) => {
    // Built against the other steps: its own id never shadows another's.
    const built = choice(pipeline.steps.filter((s) => s.id !== step.id));
    if (!built) return;
    const next = replaceStep(pipeline.steps, step.id, built);
    editor.edit({ name: pipeline.name, steps: next.steps });
    editor.selectStep(step.id);
    setReplaceNotice(pipeline.id, step.id, next.steps, next.removed);
    onDone();
  };
  return (
    <StepChoices open={open} title={t('kanbanPipelines.replace.title', { step: step.id })} kinds={replaceableKinds(pipeline.steps, step.id)}
      kindLabel={kindLabel} onPick={pick}
      onCreateType={() => { onDone(); startNewStepType({ pipelineId: pipeline.id, afterId: step.id, replace: true }); }} />
  );
}

/** Can this step be replaced? A part step the daemon chains, of a pipeline that can be changed. */
export function canReplaceStep(editor: Pick<PipelineEditorValue, 'readOnly'>, step: Pick<PipelineStepView, 'scope' | 'createdBy'>): boolean {
  return !editor.readOnly && step.scope === 'part' && step.createdBy === 'daemon';
}

/** One line on an arrow a replacement took away, in plain words. */
export function replaceRemovalText(removal: ReplaceRemoval, editedId: string): string {
  return removal.step === editedId
    ? t(`kanbanPipelines.replace.removed.${removal.event}`, { step: removal.to })
    : t(`kanbanPipelines.replace.removed.${removal.event}From`, { from: removal.step, step: removal.to });
}

// ─── Agent ───────────────────────────────────────────────────────────────

/** The trigger of a step's model picker: what the step runs on, or "from the agent". */
function modelTrigger(
  props: ModelPickerTriggerProps,
  { label, value, inherit, issue }: { label: string; value: string | null; inherit: string; issue: boolean },
): ReactElement {
  return (
    <button type="button" {...props} title={label}
      className={cn(INSPECTOR_FIELD, 'flex flex-1 items-center gap-1.5 pl-2 pr-2.5 text-left hover:bg-muted disabled:opacity-60',
        issue && 'ring-1 ring-destructive')}>
      <span className={cn('min-w-0 flex-1 truncate', !value && 'text-muted-foreground')}>{value ?? inherit}</span>
      <ChevronDown className="size-3.5 flex-none text-muted-foreground" aria-hidden />
    </button>
  );
}

/**
 * A setting of the inspector: its label on a line of its own, the control
 * below it at full width, and what the control resolves to (the agent it
 * names, "from the agent") as a muted line under it. Grouped by spacing only.
 */
export function Labelled({ label, children, aside }: { label: string; children: ReactNode; aside?: ReactNode }): ReactElement {
  return (
    <label data-labelled className="flex flex-col gap-1 text-[12px]">
      <span className="font-medium">{label}</span>
      <span className="flex w-full min-w-0 [&>*]:w-full [&>*]:min-w-0 [&>*]:flex-1">{children}</span>
      {aside != null && aside !== '' && <span data-labelled-aside className="text-[11.5px] text-muted-foreground">{aside}</span>}
    </label>
  );
}

// ─── Who runs the step, its repository and how it passes ─────────────────

export type AgentRole = { id: string; label: string };

let rolesRead: Promise<AgentRole[]> | null = null;

/** The agent roles of the instance (`roles.json`, custom ones included),
 *  read once for the page; a failed read is tried again next time. */
function readAgentRoles(): Promise<AgentRole[]> {
  if (rolesRead) return rolesRead;
  const read = fetch('/api/ui/agent-roles', { cache: 'no-store' })
    .then((res) => (res.ok ? res.json() as Promise<{ roles?: unknown }> : { roles: undefined }))
    .then((body) => (Array.isArray(body.roles) ? body.roles : []).flatMap((r: unknown): AgentRole[] => {
      const role = r as { id?: unknown; label?: unknown };
      // The orchestrator steers a series: it runs no step.
      if (typeof role.id !== 'string' || role.id === 'orchestrator') return [];
      return [{ id: role.id, label: typeof role.label === 'string' && role.label ? role.label : role.id }];
    }))
    .catch(() => [] as AgentRole[]);
  rolesRead = read;
  void read.then((list) => { if (!list.length && rolesRead === read) rolesRead = null; });
  return read;
}

/** The agent types a step may name; the built-in ones until the roles are read. */
export function useAgentRoles(): AgentRole[] {
  const [roles, setRoles] = useState<AgentRole[] | null>(null);
  useEffect(() => {
    let live = true;
    void readAgentRoles().then((list) => { if (live) setRoles(list); });
    return () => { live = false; };
  }, []);
  return roles?.length ? roles : BUILTIN_AGENT_TYPES.map((id) => ({ id, label: id }));
}

/** An agent type in words: a built-in one translated, a custom one by the label its author gave it. */
export function agentTypeLabel(id: string, roles: readonly AgentRole[] = []): string {
  const key = `kanbanPipelines.agentType.role.${id}`;
  if (BUILTIN_AGENT_TYPES.includes(id) && hasKey(key)) return t(key);
  return roles.find((r) => r.id === id)?.label ?? id;
}

/** The value of the runner picker that stands for a person. */
export const PERSON = ':person';

/**
 * Who runs the step: an agent type (an agent role; the least busy agent of
 * that type in the task's project) or, where the step allows it, a person.
 * Roles are created in the roles page, linked under the picker, never here.
 * `legacy` is said under it: a step stored with a post or a named agent.
 */
export function RunnerField({ value, allowPerson, onChange, issues = [], legacy }: {
  /** An agent type, `PERSON`, or null when the type cannot be told yet. */
  value: string | null;
  allowPerson: boolean;
  onChange: (next: string) => void;
  issues?: readonly PipelineIssue[];
  legacy?: ReactNode;
}): ReactElement {
  const roles = useAgentRoles();
  const known = value === null || value === PERSON || roles.some((r) => r.id === value);
  const aside = value === PERSON ? t('kanbanPipelines.agentType.personHint')
    : value ? t('kanbanPipelines.agentType.hint', { type: agentTypeLabel(value, roles) }) : null;
  return (
    <div data-edit-runner className="flex flex-col gap-1">
      <Labelled label={t('kanbanPipelines.agentType.label')} aside={aside}>
        <InspectorSelect data-edit-agent-type value={value ?? ''} className={cn(issues.length && 'ring-1 ring-destructive')}
          onChange={(e) => { if (e.target.value) onChange(e.target.value); }}>
          {value === null && <option value="">{t('kanbanPipelines.agentType.choose')}</option>}
          {!known && <option value={value!}>{value}</option>}
          {roles.map((r) => <option key={r.id} value={r.id}>{agentTypeLabel(r.id, roles)}</option>)}
          {allowPerson && <option value={PERSON}>{t('kanbanPipelines.agentType.person')}</option>}
        </InspectorSelect>
      </Labelled>
      <a href="/agents" data-agent-types-link className="self-start text-[11.5px] font-medium text-primary hover:underline">
        {t('kanbanPipelines.agentType.manage')}
      </a>
      {legacy}
      <IssueLines issues={issues} />
    </div>
  );
}

/** A step stored with a post or a named agent: what it was, and the way to its agent type. */
export function LegacyRunner({ step, agentType, onConvert }: {
  step: Pick<PipelineStepView, 'kind' | 'role' | 'agent'>;
  agentType: string | null;
  onConvert?: () => void;
}): ReactElement {
  const roles = useAgentRoles();
  const said = step.agent
    ? t('kanbanPipelines.agentType.legacyAgent', { agent: step.agent })
    : t('kanbanPipelines.agentType.legacyPost', { role: step.role ?? step.kind });
  return (
    <div data-legacy-runner={step.agent ? 'agent' : 'post'} className="flex flex-col gap-1 rounded-md bg-muted/50 px-2.5 py-2 text-[11.5px] text-muted-foreground">
      <span>{said}</span>
      {onConvert && agentType && (
        <Button type="button" size="sm" variant="ghost" data-legacy-convert className="self-start" onClick={onConvert}>
          {t('kanbanPipelines.agentType.convert', { type: agentTypeLabel(agentType, roles) })}
        </Button>
      )}
    </div>
  );
}

/** What the step does to the chain's Git work, one line under it on what that means. */
export function RepositoryField({ value, onChange, issues = [] }: {
  value: StepRepository; onChange: (next: StepRepository) => void; issues?: readonly PipelineIssue[];
}): ReactElement {
  return (
    <div data-edit-repository-field className="flex flex-col gap-1">
      <Labelled label={t('kanbanPipelines.repository.label')} aside={t(`kanbanPipelines.repository.help.${value}`)}>
        <InspectorSelect data-edit-repository value={value} className={cn(issues.length && 'ring-1 ring-destructive')}
          onChange={(e) => onChange(e.target.value as StepRepository)}>
          {STEP_REPOSITORY.map((r) => <option key={r} value={r}>{t(`kanbanPipelines.repository.option.${r}`)}</option>)}
        </InspectorSelect>
      </Labelled>
      <IssueLines issues={issues} />
    </div>
  );
}

/**
 * How the step passes: once its contract holds, on a decision (an enum field
 * of its contract taking a passing value), or once a person approves it. A
 * decision needs a choice field: offered disabled, with why, until there is one.
 */
export function PassWhenField({ step, onChange, issues = [] }: {
  step: Pick<PipelineStepView, 'output' | 'proof' | 'passWhen'>;
  onChange: (next: PassWhen) => void;
  issues?: readonly PipelineIssue[];
}): ReactElement {
  const pass = passWhenOf(step);
  const enums = decisionFields(step);
  const values = pass.rule === 'decision' ? (step.output[pass.field]?.type === 'enum' ? (step.output[pass.field] as { values: string[] }).values : []) : [];
  const pick = (rule: string) => {
    if (rule === 'contract') onChange({ rule: 'contract' });
    else if (rule === 'approved_by_human') onChange({ rule: 'approved_by_human' });
    else if (enums[0]) {
      const next = decisionOn(step, enums[0]);
      if (next) onChange(next);
    }
  };
  return (
    <div data-edit-pass-when-field className="flex flex-col gap-2">
      <Labelled label={t('kanbanPipelines.passWhen.label')} aside={t(`kanbanPipelines.passWhen.help.${pass.rule}`)}>
        <InspectorSelect data-edit-pass-when value={pass.rule} className={cn(issues.length && 'ring-1 ring-destructive')}
          onChange={(e) => pick(e.target.value)}>
          <option value="contract">{t('kanbanPipelines.passWhen.option.contract')}</option>
          <option value="decision" disabled={!enums.length && pass.rule !== 'decision'}>
            {t(enums.length || pass.rule === 'decision' ? 'kanbanPipelines.passWhen.option.decision' : 'kanbanPipelines.passWhen.option.decisionNeedsField')}
          </option>
          <option value="approved_by_human">{t('kanbanPipelines.passWhen.option.approved_by_human')}</option>
        </InspectorSelect>
      </Labelled>
      {pass.rule === 'decision' && (
        <>
          <Labelled label={t('kanbanPipelines.passWhen.field')}>
            <InspectorSelect data-edit-pass-field value={pass.field}
              onChange={(e) => { const next = decisionOn(step, e.target.value, pass.passing); if (next) onChange(next); }}>
              {!enums.includes(pass.field) && <option value={pass.field}>{pass.field}</option>}
              {enums.map((name) => <option key={name} value={name}>{name}</option>)}
            </InspectorSelect>
          </Labelled>
          {values.length > 0 && (
            <fieldset data-edit-passing className="m-0 flex flex-col gap-1 border-0 p-0 text-[12px]">
              <legend className="pb-1 font-medium">{t('kanbanPipelines.passWhen.passing')}</legend>
              {values.map((v) => {
                const on = pass.passing.includes(v);
                return (
                  <label key={v} className="flex items-center gap-2">
                    <input type="checkbox" data-edit-passing-value={v} checked={on}
                      // At least one value passes: the last one stays checked.
                      disabled={on && pass.passing.length === 1}
                      onChange={(e) => onChange({
                        rule: 'decision', field: pass.field,
                        passing: e.target.checked ? values.filter((x) => x === v || pass.passing.includes(x)) : pass.passing.filter((x) => x !== v),
                      })} />
                    {v}
                  </label>
                );
              })}
            </fieldset>
          )}
        </>
      )}
      <IssueLines issues={issues} />
    </div>
  );
}

/**
 * Who runs a pipeline step and, for an agent type, what it does to the
 * repository and how it passes. A step whose runner the pipeline fixes
 * otherwise (a doc on the librarian's post, a step given by a template, a
 * job step) says who runs it and has no picker.
 */
export function StepRunnerFields({ editor, pipeline, step, readOnlyText }: {
  editor: PipelineEditorValue;
  pipeline: KanbanPipelineView;
  step: PipelineStepView;
  /** Who runs it, in words, for a step without a picker. */
  readOnlyText: string;
}): ReactElement {
  const patch = useStepPatch(editor, pipeline);
  const agents = useAgents();
  const issuesOf = (...prefixes: string[]) => stepIssues(editor.issues, pipeline.steps, step.id, prefixes);
  const person = step.kind === 'human';
  const free = step.scope === 'part' && step.createdBy === 'daemon' && step.template === undefined;
  if (editor.readOnly || !(canChooseAgentType(step) || (person && free))) {
    return (
      <div data-runner-readonly className="flex flex-col gap-1 text-[12px]">
        <span className="font-medium">{t('kanbanPipelines.agentType.label')}</span>
        <span className="text-muted-foreground">{readOnlyText}</span>
      </div>
    );
  }
  const roleOf = (name: string) => agents.find((a) => a.name.toLowerCase() === name.toLowerCase())?.role ?? undefined;
  const shown = person ? { agentType: PERSON, legacy: null } : shownAgentType(step, roleOf);
  const change = (next: string) => patch(step.id, (s) => {
    if (next === PERSON) return s.kind === 'human' ? s : toPersonStep(s);
    if (s.kind === 'human') return toAgentStep(s, next);
    return setAgentType(s, next);
  });
  return (
    <div data-edit-agent-type-fields className="flex flex-col gap-3">
      <RunnerField value={shown.agentType} allowPerson onChange={change} issues={issuesOf('agentType', 'role', 'agent')}
        legacy={shown.legacy ? (
          <LegacyRunner step={step} agentType={shown.agentType} onConvert={() => shown.agentType && change(shown.agentType)} />
        ) : undefined} />
      {step.agentType !== undefined && (
        <>
          <RepositoryField value={step.repository ?? defaultRepositoryOf(step.agentType)} issues={issuesOf('repository', 'kind')}
            onChange={(r) => patch(step.id, (s) => setRepository(s, r))} />
          <PassWhenField step={step} issues={issuesOf('passWhen')} onChange={(p) => patch(step.id, (s) => setPassWhen(s, p))} />
        </>
      )}
    </div>
  );
}

/** Role, models and instructions of the step, editable. */
export function AgentFields({
  editor, pipeline, step,
}: { editor: PipelineEditorValue; pipeline: KanbanPipelineView; step: PipelineStepView }): ReactElement {
  const patch = useStepPatch(editor, pipeline);
  const instructionsId = useId();
  const issuesOf = (...prefixes: string[]) => stepIssues(editor.issues, pipeline.steps, step.id, prefixes);
  const modelIssues = issuesOf('backend', 'model');
  const fallbackIssues = issuesOf('fallbackBackend', 'fallbackModel');
  const instructionIssues = issuesOf('instructions');
  const model: ModelPick | null = step.backend ? { backend: step.backend as ModelPick['backend'], model: step.model ?? '' } : null;
  const fallback: ModelPick | null = step.fallbackBackend && step.fallbackBackend !== 'none'
    ? { backend: step.fallbackBackend as ModelPick['backend'], model: step.fallbackModel ?? '' }
    : null;
  const never = step.fallbackBackend === 'none';
  // A step linked to a template that sets a model cannot inherit the agent's:
  // saving it gives the template's back. Its reset restores the template's
  // values, said as such; the agent's model needs the step detached.
  const inherited = useInheritedContract(step.template);
  const linked = step.template !== undefined;
  const templateModel = linked && !!inherited?.models.backend;
  const templateFallback = linked && !!inherited?.models.fallbackBackend;
  const neverLocked = fallbackNeverLocked(step, inherited);
  const fromTemplate = t('kanbanPipelines.edit.modelFromTemplate');
  const inherit = t('kanbanPipelines.inspector.modelFromAgent');
  const primaryInherit = templateModel
    ? { label: fromTemplate, hint: t('kanbanPipelines.edit.modelFromTemplateHint') }
    : { label: inherit, hint: t('kanbanPipelines.edit.modelFromAgentHint') };
  const fallbackInherit = templateFallback ? { label: fromTemplate, hint: t('kanbanPipelines.edit.modelFromTemplateHint') } : { label: inherit };
  const modelAside = modelFromTemplate(step, inherited) ? t('kanbanPipelines.edit.modelIsTemplate') : null;
  const fallbackAside = fallbackFromTemplate(step, inherited) ? t('kanbanPipelines.edit.modelIsTemplate') : null;
  return (
    <div data-edit-agent className="flex flex-col gap-3">

      <Labelled label={t('kanbanPipelines.inspector.models')} aside={modelAside}>
        <span data-edit-model className="flex min-w-0 flex-1 justify-end">
          <ModelPickerPopover
            value={model}
            onChange={(pick) => patch(step.id, (s) => (pick ? setStepModel(s, pick) : resetStepModel(s, inherited)))}
            inherit={primaryInherit}
            label={t('kanbanPipelines.inspector.models')}
            allowCustomSlug
            renderTrigger={(props) => modelTrigger(props, {
              label: t('kanbanPipelines.inspector.models'),
              value: model ? [model.backend, model.model].filter(Boolean).join(' · ') : null,
              inherit,
              issue: modelIssues.length > 0,
            })}
          />
        </span>
      </Labelled>
      <IssueLines issues={modelIssues} />

      <Labelled label={t('kanbanPipelines.inspector.fallback')} aside={fallbackAside}>
        <span data-edit-fallback className="flex min-w-0 flex-1 justify-end">
          <ModelPickerPopover
            value={fallback}
            // A template that never switches leaves the picker open: a pick is
            // how such a step switches anyway.
            disabled={never && !neverLocked}
            onChange={(pick) => patch(step.id, (s) => (pick ? setStepFallback(s, pick) : resetStepFallback(s, inherited)))}
            inherit={fallbackInherit}
            label={t('kanbanPipelines.inspector.fallback')}
            allowCustomSlug
            renderTrigger={(props) => modelTrigger(props, {
              label: t('kanbanPipelines.inspector.fallback'),
              value: never ? t('kanbanPipelines.inspector.fallbackNone')
                : fallback ? [fallback.backend, fallback.model].filter(Boolean).join(' · ') : null,
              inherit,
              issue: fallbackIssues.length > 0,
            })}
          />
        </span>
      </Labelled>
      <label className="flex items-center gap-2 text-[11.5px] text-muted-foreground">
        <input type="checkbox" data-edit-fallback-never checked={never} disabled={neverLocked}
          onChange={(e) => patch(step.id, (s) => setStepNeverSwitch(s, e.target.checked, inherited))} />
        {t('kanbanPipelines.edit.fallbackNever')}
      </label>
      {neverLocked && <p data-fallback-never-locked className="m-0 text-[11.5px] text-muted-foreground">{t('kanbanPipelines.edit.fallbackNeverTemplate')}</p>}
      {templateModel && <p data-model-detach-hint className="m-0 text-[11.5px] text-muted-foreground">{t('kanbanPipelines.edit.modelAgentNeedsDetach')}</p>}
      <IssueLines issues={fallbackIssues} />

      <label htmlFor={instructionsId} className="pt-1 text-[12px] font-medium">{t('kanbanPipelines.inspector.instructions')}</label>
      <Textarea
        id={instructionsId}
        data-edit-instructions
        value={step.instructions}
        maxLength={MAX_INSTRUCTIONS_LENGTH}
        rows={5}
        placeholder={t('kanbanPipelines.inspector.noInstructionsHint')}
        onChange={(e) => patch(step.id, (s) => ({ ...s, instructions: e.target.value }))}
        className={cn('text-[12.5px] md:text-[12.5px]', instructionIssues.length && 'ring-1 ring-destructive')}
      />
      <span className="self-end text-[11px] text-muted-foreground">
        {t('kanbanPipelines.edit.instructionsCount', { count: step.instructions.length, max: MAX_INSTRUCTIONS_LENGTH })}
      </span>
      <IssueLines issues={instructionIssues} />
    </div>
  );
}

// ─── A person's step ─────────────────────────────────────────────────────

/** A person the instance knows, as the people directory lists them. */
type Person = { id: string; name: string };

/**
 * The people a step can be assigned to, from the directory a superadmin
 * reads; empty for anyone else, who then names an account by its id (the
 * daemon checks it at save, and never echoes it in a refusal).
 */
let peopleRead: Promise<Person[]> | null = null;

/** Read once for the page; a refusal (anyone but a superadmin) is read again next time. */
function readPeople(): Promise<Person[]> {
  if (peopleRead) return peopleRead;
  const read = fetch('/api/ui/users/directory', { cache: 'no-store' })
    .then((res) => (res.ok ? res.json() as Promise<{ users?: Person[] }> : { users: undefined }))
    .then((body) => (Array.isArray(body.users) ? body.users : []))
    .catch(() => [] as Person[]);
  peopleRead = read;
  void read.then((list) => { if (!list.length && peopleRead === read) peopleRead = null; });
  return read;
}

export function usePeople(): Person[] | null {
  const [people, setPeople] = useState<Person[] | null>(null);
  useEffect(() => {
    let live = true;
    void readPeople().then((list) => { if (live) setPeople(list); });
    return () => { live = false; };
  }, []);
  return people;
}

/** "The chain's owner", or the account the step names (by its name when the directory has it). */
export function assigneeText(assignee: PipelineStepView['assignee'], people?: readonly Person[] | null): string {
  if (assignee === undefined || assignee === 'owner') return t('kanbanPipelines.human.owner');
  const named = people?.find((p) => p.id === assignee.user);
  return t('kanbanPipelines.human.named', { name: named?.name || assignee.user });
}

/** Who a person's step waits for: the chain root's owner (the default) or a named account. */
export function AssigneeField({ editor, pipeline, step }: { editor: PipelineEditorValue; pipeline: KanbanPipelineView; step: PipelineStepView }): ReactElement {
  const patch = useStepPatch(editor, pipeline);
  const people = usePeople();
  const named = step.assignee !== undefined && step.assignee !== 'owner' ? step.assignee.user : null;
  const [typed, setTyped] = useState(named ?? '');
  const issues = stepIssues(editor.issues, pipeline.steps, step.id, ['assignee']);
  const directory = people !== null && people.length > 0;
  return (
    <div data-edit-assignee className="flex flex-col gap-2">
      <Labelled label={t('kanbanPipelines.human.assignee')}
        aside={named === null ? t('kanbanPipelines.human.ownerHint') : t('kanbanPipelines.human.namedHint')}>
        <InspectorSelect data-edit-assignee-choice value={named === null ? 'owner' : 'user'} className={cn(issues.length && 'ring-1 ring-destructive')}
          onChange={(e) => patch(step.id, (s) => (e.target.value === 'owner'
            ? setAssignee(s, 'owner')
            : setAssignee(s, { user: named ?? (directory ? people![0]!.id : typed.trim() || 'account') })))}>
          <option value="owner">{t('kanbanPipelines.human.owner')}</option>
          <option value="user">{t('kanbanPipelines.human.someone')}</option>
        </InspectorSelect>
      </Labelled>
      {named !== null && (directory ? (
        <Labelled label={t('kanbanPipelines.human.person')}>
          <InspectorSelect data-edit-assignee-user value={named}
            onChange={(e) => patch(step.id, (s) => setAssignee(s, { user: e.target.value }))}>
            {!people!.some((p) => p.id === named) && <option value={named}>{named}</option>}
            {people!.map((p) => <option key={p.id} value={p.id}>{p.name || p.id}</option>)}
          </InspectorSelect>
        </Labelled>
      ) : (
        <Labelled label={t('kanbanPipelines.human.accountId')} aside={t('kanbanPipelines.human.accountIdHint')}>
          <Input data-edit-assignee-user value={typed} maxLength={200}
            onChange={(e) => setTyped(e.target.value)}
            onBlur={() => { if (typed.trim()) patch(step.id, (s) => setAssignee(s, { user: typed.trim() })); else setTyped(named); }}
            className="h-8 text-[12.5px] md:text-[12.5px]" />
        </Labelled>
      ))}
      <IssueLines issues={issues} />
    </div>
  );
}

/** A person's step deadline, in hours: past it, the step takes its timeout. Empty: it never expires. */
export function DeadlineField({ editor, pipeline, step }: { editor: PipelineEditorValue; pipeline: KanbanPipelineView; step: PipelineStepView }): ReactElement {
  const issues = stepIssues(editor.issues, pipeline.steps, step.id, ['deadlineHours']);
  return (
    <div data-edit-deadline className="flex flex-col gap-1">
      <Labelled label={t('kanbanPipelines.human.deadline')}
        aside={step.deadlineHours === undefined ? t('kanbanPipelines.human.noDeadline') : t('kanbanPipelines.human.deadlineHint')}>
        <Input type="number" data-edit-deadline-hours min={1} max={MAX_DEADLINE_HOURS} value={step.deadlineHours ?? ''}
          placeholder={t('kanbanPipelines.human.deadlinePlaceholder')}
          onChange={(e) => {
            const raw = e.target.value.trim();
            const n = Number(raw);
            if (raw === '') editor.edit({ name: pipeline.name, steps: setDeadline(pipeline.steps, step.id, undefined) });
            else if (Number.isFinite(n) && n > 0) editor.edit({ name: pipeline.name, steps: setDeadline(pipeline.steps, step.id, n) });
          }}
          className={cn('h-8 text-[12.5px] md:text-[12.5px]', issues.length && 'ring-1 ring-destructive')} />
      </Labelled>
      <IssueLines issues={issues} />
    </div>
  );
}

/** What the person is told: the step's instructions, shown above the form. */
export function HumanInstructionsField({ editor, pipeline, step }: { editor: PipelineEditorValue; pipeline: KanbanPipelineView; step: PipelineStepView }): ReactElement {
  const patch = useStepPatch(editor, pipeline);
  const id = useId();
  const issues = stepIssues(editor.issues, pipeline.steps, step.id, ['instructions']);
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[12px] font-medium">{t('kanbanPipelines.human.instructions')}</label>
      <Textarea id={id} data-edit-instructions value={step.instructions} maxLength={MAX_INSTRUCTIONS_LENGTH} rows={4}
        placeholder={t('kanbanPipelines.human.instructionsHint')}
        onChange={(e) => patch(step.id, (s) => ({ ...s, instructions: e.target.value }))}
        className={cn('text-[12.5px] md:text-[12.5px]', issues.length && 'ring-1 ring-destructive')} />
      <IssueLines issues={issues} />
    </div>
  );
}

// ─── Hands over (the contract) ───────────────────────────────────────────

/** A field the step's template gives: shown as it is, never edited in place. */
function GivenFieldRow({ name, field, template, issues }: {
  name: string; field: PipelineOutputField; template: string; issues: readonly PipelineIssue[];
}): ReactElement {
  const type = t(`kanbanPipelines.fieldType.${field.type === 'enum' ? 'enum' : field.type}`);
  return (
    <div data-output-field={name} data-output-field-given className={cn('flex flex-col gap-0.5 rounded-lg bg-muted/50 px-2.5 py-2', issues.length && 'ring-1 ring-destructive')}>
      <span className="truncate text-[12px] font-medium">{name}</span>
      <span className="text-[11.5px] text-muted-foreground">
        {[type, field.type === 'enum' ? field.values.join(', ') : null, field.required ? t('kanbanPipelines.inspector.required') : null].filter(Boolean).join(' · ')}
      </span>
      <span className="text-[11px] text-muted-foreground">{t('kanbanPipelines.edit.templateGiven', { template })}</span>
      <IssueLines issues={issues} />
    </div>
  );
}

function FieldRow({
  name, field, taken, onChange, onRemove, issues,
}: {
  name: string;
  field: PipelineOutputField;
  /** The step's other field names: a rename onto one of them is refused. */
  taken: readonly string[];
  onChange: (name: string, field: PipelineOutputField) => void;
  onRemove: () => void;
  issues: readonly PipelineIssue[];
}): ReactElement {
  // The name and the enum values are typed freely and applied once they are
  // valid, so a half-typed name never renames the field (nor its proofs).
  const [typedName, setTypedName] = useState(name);
  const [typedValues, setTypedValues] = useState(field.type === 'enum' ? field.values.join(', ') : '');
  const nameTaken = typedName !== name && taken.includes(typedName);
  const nameValid = SLUG.test(typedName) && !nameTaken;
  const values = parseEnumValues(typedValues);
  const valuesValid = values.length > 0 && values.every((v) => ENUM_VALUE.test(v)) && new Set(values).size === values.length;
  return (
    <div data-output-field={name} className={cn('flex flex-col gap-1.5 rounded-lg bg-muted/50 px-2.5 py-2', issues.length && 'ring-1 ring-destructive')}>
      <div className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium">{name}</span>
        <button type="button" data-edit-field-remove aria-label={t('kanbanPipelines.edit.fieldRemove', { field: name })} onClick={onRemove}
          className="grid size-7 flex-none place-items-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive">
          <Trash2 className="size-3.5" aria-hidden />
        </button>
      </div>
      <Labelled label={t('kanbanPipelines.edit.fieldName')}>
        <Input
          data-edit-field-name
          value={typedName}
          aria-invalid={!nameValid}
          onChange={(e) => setTypedName(e.target.value)}
          onBlur={() => { if (nameValid && typedName !== name) onChange(typedName, field); else setTypedName(name); }}
          className={cn('h-8 text-[12.5px] md:text-[12.5px]', !nameValid && 'ring-1 ring-destructive')}
        />
      </Labelled>
      <Labelled label={t('kanbanPipelines.edit.fieldType')}>
        <InspectorSelect data-edit-field-type value={field.type}
          onChange={(e) => {
            const next = fieldOfType(e.target.value as PipelineFieldType, field);
            if (next.type === 'enum') setTypedValues(next.values.join(', '));
            onChange(name, next);
          }}
         >
          {FIELD_TYPES.map((type) => <option key={type} value={type}>{t(`kanbanPipelines.fieldType.${type === 'enum' ? 'enum' : type}`)}</option>)}
        </InspectorSelect>
      </Labelled>
      {nameTaken && (
        <p data-field-name-taken className="m-0 text-[11.5px] text-destructive">
          {t('kanbanPipelines.edit.fieldNameTaken', { field: typedName })}
        </p>
      )}
      {field.type === 'enum' && (
        <Labelled label={t('kanbanPipelines.edit.fieldValues')}>
          <Input
            data-edit-field-values
            placeholder={t('kanbanPipelines.edit.fieldValuesHint')}
            value={typedValues}
            aria-invalid={!valuesValid}
            onChange={(e) => setTypedValues(e.target.value)}
            onBlur={() => { if (valuesValid) onChange(name, { ...field, values }); }}
            className={cn('h-8 text-[12.5px] md:text-[12.5px]', !valuesValid && 'ring-1 ring-destructive')}
          />
        </Labelled>
      )}
      <label className="flex items-center gap-2 text-[11.5px] text-muted-foreground">
        <input type="checkbox" data-edit-field-required checked={field.required}
          onChange={(e) => onChange(name, { ...field, required: e.target.checked })} />
        {t('kanbanPipelines.inspector.required')}
      </label>
      <IssueLines issues={issues} />
    </div>
  );
}

export function ContractFields({
  editor, pipeline, step,
}: { editor: PipelineEditorValue; pipeline: KanbanPipelineView; step: PipelineStepView }): ReactElement {
  const patch = useStepPatch(editor, pipeline);
  const inherited = useInheritedContract(step.template);
  const fields = Object.entries(step.output);
  const all = stepIssues(editor.issues, pipeline.steps, step.id, ['output']);
  // An issue's path names the field only when it is a schema word: the
  // daemon hides any other key, so those stay at the section's foot.
  const ofField = (name: string) => all.filter((i) => i.path[3] === name);
  const loose = all.filter((i) => !fields.some(([name]) => i.path[3] === name));
  return (
    <div data-edit-contract className="flex flex-col gap-1.5">
      {step.template !== undefined && (
        <TemplateLink template={step.template} onDetach={() => patch(step.id, detachedFromTemplate)} />
      )}
      {fields.map(([name, field]) => (step.template !== undefined && isInheritedField(step, name, inherited) ? (
        <GivenFieldRow key={name} name={name} field={field} template={step.template} issues={ofField(name)} />
      ) : (
        <FieldRow key={name} name={name} field={field} issues={ofField(name)}
          taken={fields.map(([other]) => other).filter((other) => other !== name)}
          onChange={(next, value) => patch(step.id, (s) => setOutputField(s, next, value, name, inherited))}
          onRemove={() => patch(step.id, (s) => removeOutputField(s, name, inherited))} />
      )))}
      {!fields.length && <p className="m-0 text-[12px] text-muted-foreground">{t('kanbanPipelines.inspector.handsOverEmpty')}</p>}
      <IssueLines issues={loose} />
      {fields.length < MAX_OUTPUT_FIELDS && (
        <Button type="button" variant="ghost" size="sm" data-edit-field-add className="self-start"
          onClick={() => patch(step.id, (s) => setOutputField(s, uniqueFieldName(s), { type: 'text', required: true }))}>
          <Plus aria-hidden />{t('kanbanPipelines.edit.fieldAdd')}
        </Button>
      )}
    </div>
  );
}

// ─── Leaves when (the proofs) ────────────────────────────────────────────

/**
 * A proof's popover: what it checks, its settings, what happens otherwise,
 * then validate or remove. The settings are a local copy until validated, so
 * the row behind it never changes shape while a person is choosing.
 */
function ProofPopover({
  step, proof, otherwise, anchor, open, onClose, onValidate, onRemove, given, onDetach,
}: {
  step: PipelineStepView;
  proof: PipelineStepProof;
  otherwise: string;
  anchor: React.RefObject<HTMLButtonElement | null>;
  open: boolean;
  onClose: () => void;
  onValidate: (proof: PipelineStepProof) => void;
  onRemove: () => void;
  /** The template that gives this proof: shown, never changed here. */
  given?: string;
  onDetach: () => void;
}): ReactElement {
  const [draft, setDraft] = useState<PipelineStepProof>(proof);
  const enumValues = (field: string) => {
    const f = step.output[field];
    return f?.type === 'enum' ? f.values : [];
  };
  const values = draft.id === 'review_verdict' ? enumValues(draft.field) : [];
  // The approval reads no field: what it checks is a person's decision.
  const approval = draft.id === 'approved_by_human';
  return (
    <AnchoredPopover open={open} onClose={onClose} anchorRef={anchor} align="start" width={300}
      label={t(`kanbanPipelines.proofKind.${draft.id}`)}>
      <div data-proof-popover={draft.id} className="flex flex-col gap-3 p-3 text-[12.5px]">
        <div className="flex flex-col gap-0.5">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t('kanbanPipelines.edit.proofChecks')}</span>
          <span className="font-medium">{t(`kanbanPipelines.proofKind.${draft.id}`)}</span>
          <span className="text-[11.5px] text-muted-foreground">{t(`kanbanPipelines.proofHelp.${draft.id}`)}</span>
        </div>
        {!('field' in draft) ? (
          <div data-proof-approvers className="flex flex-col gap-0.5">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t('kanbanPipelines.edit.approvalWho')}</span>
            <span className="text-[11.5px] text-muted-foreground">{t('kanbanPipelines.edit.approvalWhoText')}</span>
          </div>
        ) : (
          <ProofFieldSelect step={step} draft={draft} enumValues={enumValues} onChange={setDraft} disabled={given !== undefined} />
        )}
        {draft.id === 'review_verdict' && (
          <Labelled label={t('kanbanPipelines.edit.proofEquals')}>
            <InspectorSelect data-proof-equals value={draft.equals} disabled={given !== undefined}
              onChange={(e) => setDraft({ ...draft, equals: e.target.value })}>
              {!values.includes(draft.equals) && <option value={draft.equals}>{draft.equals}</option>}
              {values.map((v) => <option key={v} value={v}>{v}</option>)}
            </InspectorSelect>
          </Labelled>
        )}
        <div className="flex flex-col gap-0.5 rounded-md bg-muted/50 px-2.5 py-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            {t(approval ? 'kanbanPipelines.edit.approvalOtherwise' : 'kanbanPipelines.edit.proofOtherwise')}
          </span>
          <span className="text-[11.5px] text-muted-foreground">{otherwise}</span>
        </div>
        {given !== undefined ? (
          <div data-proof-given className="flex flex-col gap-1.5">
            <span className="text-[11.5px] text-muted-foreground">{t('kanbanPipelines.edit.templateGiven', { template: given })}</span>
            <Button type="button" variant="ghost" size="sm" data-proof-detach className="self-start" onClick={onDetach}>
              {t('kanbanPipelines.edit.templateDetach')}
            </Button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <Button type="button" variant="ghost" size="sm" data-proof-remove onClick={onRemove}
              className="text-destructive hover:bg-destructive/10 hover:text-destructive">
              <Trash2 aria-hidden />{t('kanbanPipelines.edit.proofRemove')}
            </Button>
            <Button type="button" size="sm" data-proof-validate onClick={() => onValidate(draft)}>{t('kanbanPipelines.edit.proofValidate')}</Button>
          </div>
        )}
      </div>
    </AnchoredPopover>
  );
}

/** The contract field a field proof reads; a verdict keeps an expected value of the new field. */
function ProofFieldSelect({
  step, draft, enumValues, onChange, disabled,
}: {
  step: PipelineStepView;
  draft: Extract<PipelineStepProof, { field: string }>;
  enumValues: (field: string) => string[];
  onChange: (proof: PipelineStepProof) => void;
  disabled?: boolean;
}): ReactElement {
  // A plugin's proof is set in the plugin step's own section, never here.
  const fields = draft.id === 'review_verdict' || draft.id === 'merged_sha' ? proofFields(step, draft.id) : [];
  return (
    <Labelled label={t('kanbanPipelines.edit.proofField')}>
      <InspectorSelect data-proof-field value={draft.field} disabled={disabled}
        onChange={(e) => onChange(draft.id === 'review_verdict'
          ? { ...draft, field: e.target.value, equals: enumValues(e.target.value).includes(draft.equals) ? draft.equals : enumValues(e.target.value)[0] ?? '' }
          : { ...draft, field: e.target.value })}>
        {!fields.includes(draft.field) && <option value={draft.field}>{draft.field}</option>}
        {fields.map((f) => <option key={f} value={f}>{f}</option>)}
      </InspectorSelect>
    </Labelled>
  );
}

/** One proof row: a button whose look never changes; its settings open in a popover. */
export function ProofRow({
  editor, pipeline, step, index, children, otherwise, issues,
}: {
  editor: PipelineEditorValue;
  pipeline: KanbanPipelineView;
  step: PipelineStepView;
  index: number;
  children: ReactNode;
  otherwise: string;
  issues: readonly PipelineIssue[];
}): ReactElement {
  const patch = useStepPatch(editor, pipeline);
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const inherited = useInheritedContract(step.template);
  const proof = step.proof[index]!;
  const given = step.template !== undefined && isInheritedProof(step, index, inherited) ? step.template : undefined;
  return (
    <>
      <button ref={anchor} type="button" data-proof-open={proof.id} aria-expanded={open} onClick={() => setOpen((o) => !o)}
        className={cn('flex w-full flex-col gap-0.5 rounded-lg bg-muted/50 px-3 py-2 text-left text-[12px] hover:bg-muted',
          issues.length && 'ring-1 ring-destructive')}>
        {children}
      </button>
      {open && (
        <ProofPopover step={step} proof={proof} otherwise={otherwise} anchor={anchor} open={open} onClose={() => setOpen(false)}
          given={given}
          onDetach={() => patch(step.id, detachedFromTemplate)}
          onValidate={(next) => { patch(step.id, (s) => setProof(s, index, next, inherited)); setOpen(false); }}
          onRemove={() => { patch(step.id, (s) => removeProof(s, index, inherited)); setOpen(false); }} />
      )}
      <IssueLines issues={issues} />
    </>
  );
}

/** "+ Add a proof": the proofs the daemon checks whose field type the step hands over. */
export function AddProof({ editor, pipeline, step }: { editor: PipelineEditorValue; pipeline: KanbanPipelineView; step: PipelineStepView }): ReactElement | null {
  const patch = useStepPatch(editor, pipeline);
  // A person's step proves one verdict at most, on what they hand over, and
  // is never approved by another person: it is that person's decision.
  const human = step.kind === 'human';
  const fieldChoices = (Object.keys(PROOF_FIELD_TYPE) as ProofId[])
    .filter((id) => !human || (id === 'review_verdict' && !step.proof.some((p) => p.id === 'review_verdict')))
    .map((id) => ({ id, proof: newProof(step, id) }))
    .filter((c): c is { id: ProofId; proof: PipelineStepProof } => c.proof !== null);
  // The approval reads no field: any part step may wait for a person, once.
  const choices: { id: PipelineStepProof['id']; proof: PipelineStepProof }[] = canAddApproval(step) && !human
    ? [...fieldChoices, { id: APPROVAL_PROOF, proof: { id: APPROVAL_PROOF } }]
    : fieldChoices;
  if (step.proof.length >= MAX_PROOFS) return null;
  if (human && step.proof.some((p) => p.id === 'review_verdict')) return null;
  const needsField = !fieldChoices.length
    ? <p className="m-0 text-[11.5px] text-muted-foreground">{t('kanbanPipelines.edit.proofNeedsField')}</p>
    : null;
  if (!choices.length) return needsField;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap gap-1.5">
        {choices.map(({ id, proof }) => (
          <Button key={id} type="button" variant="ghost" size="sm" data-proof-add={id}
            onClick={() => patch(step.id, (s) => setProof(s, s.proof.length, proof))}>
            <Plus aria-hidden />{t('kanbanPipelines.edit.proofAdd', { proof: t(`kanbanPipelines.proofKind.${id}`) })}
          </Button>
        ))}
      </div>
      {needsField}
    </div>
  );
}

// ─── Then (the transitions) ──────────────────────────────────────────────

export function TransitionFields({
  editor, pipeline, step, stepName,
}: {
  editor: PipelineEditorValue;
  pipeline: KanbanPipelineView;
  step: PipelineStepView;
  stepName: (step: PipelineStepView) => string;
}): ReactElement | null {
  const patch = useStepPatch(editor, pipeline);
  if (step.scope !== 'part') return null;
  // The free graph: any transition may lead to any other part step, back
  // included, each loop bounded by the round bound and the visit budgets.
  const targets = transitionTargets(pipeline.steps, step.id);
  const line = partLine(pipeline.steps);
  // The step a pass leads to by default: the next one on the line.
  const next = line[line.findIndex((s) => s.id === step.id) + 1];
  const option = (target: PipelineStepView, forward: 'kanbanPipelines.edit.passNext' | 'kanbanPipelines.edit.goTo') => (
    <option key={target.id} value={target.id}>
      {isEarlier(pipeline.steps, step.id, target.id)
        ? t('kanbanPipelines.edit.passBack', { step: stepName(target) })
        : t(forward, { step: stepName(target) })}
    </option>
  );
  // About the step's ways out as a whole (no terminal step reachable from
  // it): no single picker owns it, so it heads the section.
  const onIssues = stepIssues(editor.issues, pipeline.steps, step.id, ['on']).filter((i) => issueField(i) === 'on');
  const passIssues = stepIssues(editor.issues, pipeline.steps, step.id, ['on.pass', 'terminal']);
  const failIssues = stepIssues(editor.issues, pipeline.steps, step.id, ['on.fail']);
  const timeoutIssues = stepIssues(editor.issues, pipeline.steps, step.id, ['on.timeout']);
  const boundIssues = stepIssues(editor.issues, pipeline.steps, step.id, ['maxIterations', 'maxVisits']);
  const events = stepEvents(step);
  // A review fails on its verdict, a step a person approves when they request
  // changes, a person's step on the verdict they hand over.
  const failOptions = failTargets(pipeline.steps, step.id);
  const failElsewhere = step.on.fail !== undefined && !failOptions.some((s) => s.id === step.on.fail)
    ? pipeline.steps.find((s) => s.id === step.on.fail) : undefined;
  const fails = events.includes('fail') && (failOptions.length > 0 || !!failElsewhere);
  // A person's step expires once it has a deadline (set in its own section);
  // a timeout stored on any other step is shown so it can be taken away.
  const times = events.includes('timeout') || step.on.timeout !== undefined;
  const back = (['pass', 'fail', 'timeout'] as const).some((e) => step.on[e] !== undefined && isEarlier(pipeline.steps, step.id, step.on[e]!));
  const visits = visitBudget(step);
  return (
    <div data-edit-transitions className="flex flex-col gap-2">
      <IssueLines issues={onIssues} />
      {targets.length > 0 && (
        <Labelled label={t('kanbanPipelines.edit.passTo')}>
          {/* What the step stores, as it is: no pass ends the chain there. */}
          <InspectorSelect data-edit-pass value={step.on.pass ?? ''}
            className={cn(passIssues.length && 'ring-1 ring-destructive')}
            onChange={(e) => patch(step.id, (s) => setTransition(s, 'pass', e.target.value || undefined))}>
            <option value="">{t('kanbanPipelines.edit.passEnd')}</option>
            {next && option(next, 'kanbanPipelines.edit.passNext')}
            {targets.filter((target) => target.id !== next?.id).map((target) => option(target, 'kanbanPipelines.edit.passNext'))}
          </InspectorSelect>
        </Labelled>
      )}
      <IssueLines issues={passIssues} />
      {fails && (
        <>
          <Labelled label={t(step.kind === 'human' ? 'kanbanPipelines.edit.failToHuman' : 'kanbanPipelines.edit.failTo')}>
            <InspectorSelect data-edit-fail value={step.on.fail ?? ''} className={cn(failIssues.length && 'ring-1 ring-destructive')}
              onChange={(e) => patch(step.id, (s) => setTransition(s, 'fail', e.target.value || undefined))}>
              <option value="">{t('kanbanPipelines.edit.failNone')}</option>
              {/* A fail stored where the picker offers none (a review into a merge) shows as it is, for the save to refuse. */}
              {failElsewhere && <option value={failElsewhere.id}>{stepName(failElsewhere)}</option>}
              {failOptions.map((target) => option(target, 'kanbanPipelines.edit.goTo'))}
            </InspectorSelect>
          </Labelled>
          <IssueLines issues={failIssues} />
        </>
      )}
      {times && (
        <>
          <Labelled label={t('kanbanPipelines.edit.timeoutLabel')}
            aside={events.includes('timeout') ? null : t('kanbanPipelines.edit.timeoutNotRun')}>
            <InspectorSelect data-edit-timeout value={step.on.timeout ?? ''} className={cn(timeoutIssues.length && 'ring-1 ring-destructive')}
              onChange={(e) => patch(step.id, (s) => setTransition(s, 'timeout', e.target.value || undefined))}>
              <option value="">{t('kanbanPipelines.edit.timeoutNone')}</option>
              {targets.map((target) => option(target, 'kanbanPipelines.edit.goTo'))}
            </InspectorSelect>
          </Labelled>
          <IssueLines issues={timeoutIssues} />
        </>
      )}
      {back && (
        <Labelled label={t('kanbanPipelines.edit.maxIterations')} aside={t('kanbanPipelines.edit.maxIterationsHint')}>
          <Input type="number" data-edit-max-iterations min={MAX_ITERATIONS.min} max={MAX_ITERATIONS.max} value={step.maxIterations}
            onChange={(e) => {
              const n = Math.round(Number(e.target.value));
              if (Number.isFinite(n)) patch(step.id, (s) => ({ ...s, maxIterations: Math.min(MAX_ITERATIONS.max, Math.max(MAX_ITERATIONS.min, n)) }));
            }}
            className="h-8 text-[12.5px] md:text-[12.5px]" />
        </Labelled>
      )}
      <Labelled label={t('kanbanPipelines.edit.maxVisits')} aside={t('kanbanPipelines.edit.maxVisitsHint', { max: visits })}>
        <Input type="number" data-edit-max-visits min={1} max={MAX_VISITS} value={step.maxVisits ?? ''}
          placeholder={String(visits)}
          onChange={(e) => {
            const raw = e.target.value.trim();
            const n = Number(raw);
            if (raw === '') patch(step.id, (s) => setMaxVisits(s, undefined));
            else if (Number.isFinite(n)) patch(step.id, (s) => setMaxVisits(s, n));
          }}
          className={cn('h-8 text-[12.5px] md:text-[12.5px]', boundIssues.length && 'ring-1 ring-destructive')} />
      </Labelled>
      <IssueLines issues={boundIssues} />
      <p className="m-0 text-[11.5px] text-muted-foreground/80">{t('kanbanPipelines.edit.lineNote')}</p>
    </div>
  );
}

// ─── GitHub steps ────────────────────────────────────────────────────────

/**
 * The "+" after the part stack: the GitHub steps the job still lacks, in
 * their order (`open_pr` first), and the step kinds plugins provide now, by
 * their label. A pipeline ends its job on one family or the other, so one
 * hides the other once a step of it is there. Absent when none is offered.
 */
export function AddJobStepButton({
  editor, pipeline, kindLabel,
}: {
  editor: PipelineEditorValue;
  pipeline: KanbanPipelineView;
  kindLabel: (kind: PipelineStepKind) => string;
}): ReactElement | null {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const { github, plugins } = insertableJobKinds(pipeline.steps, editor.extensions);
  if (editor.readOnly || (!github.length && !plugins.length)) return null;
  const done = (next: { steps: PipelineStepView[]; id: string }) => {
    editor.edit({ name: pipeline.name, steps: next.steps });
    editor.selectStep(next.id);
    setOpen(false);
  };
  const insertGithub = (kind: GithubStepKind) => done(insertGithubStep(pipeline.steps, kind));
  const insertPlugin = (view: PluginStepKindView) => done(insertPluginStep(pipeline.steps, view));
  return (
    <>
      <button
        ref={anchor}
        type="button"
        data-insert-github
        aria-label={t('kanbanPipelines.edit.addJobStep')}
        title={t('kanbanPipelines.edit.addJobStep')}
        aria-expanded={open}
        disabled={editor.saving}
        onClick={() => setOpen((o) => !o)}
        className="grid size-6 place-items-center rounded-full bg-card text-muted-foreground shadow-sm ring-1 ring-muted-foreground/40 transition-colors hover:bg-primary hover:text-primary-foreground"
      >
        <Plus className="size-3.5" aria-hidden />
      </button>
      <AnchoredPopover open={open} onClose={() => setOpen(false)} anchorRef={anchor} align="start" width={280}
        label={t('kanbanPipelines.edit.addJobStep')}>
        <div className="flex flex-col gap-1 p-2">
          <p className="m-0 px-2 pb-1 text-[11.5px] text-muted-foreground">{t('kanbanPipelines.edit.addJobStepHint')}</p>
          {github.map((kind) => (
            <button key={kind} type="button" data-insert-kind={kind} onClick={() => insertGithub(kind)}
              className="flex flex-col rounded-md px-2 py-1.5 text-left hover:bg-muted">
              <span className="text-[13px]">{kindLabel(kind)}</span>
              <span className="text-[11.5px] text-muted-foreground">{t(`kanbanPipelines.kindHelp.${kind}`)}</span>
            </button>
          ))}
          {plugins.length > 0 && (
            <p className="m-0 px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              {t('kanbanPipelines.plugin.fromPlugins')}
            </p>
          )}
          {plugins.map((view) => (
            <button key={view.kind} type="button" data-insert-kind={view.kind} data-insert-plugin-kind={view.kind}
              onClick={() => insertPlugin(view)} className="flex flex-col rounded-md px-2 py-1.5 text-left hover:bg-muted">
              <span className="text-[13px]">{view.label}</span>
              <span className="text-[11.5px] text-muted-foreground">
                {view.description ?? t('kanbanPipelines.plugin.providedBy', { plugin: view.plugin_id })}
              </span>
            </button>
          ))}
        </div>
      </AnchoredPopover>
    </>
  );
}

/** A list setting in a text area: one item per line. */
function linesOf(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/**
 * One setting of a plugin step, drawn from the closed field vocabulary the
 * plugin declared: never from the plugin's own markup.
 */
function PluginConfigInput({
  name, field, value, onChange,
}: {
  name: string;
  field: PluginFieldView;
  value: PipelineConfigValue | undefined;
  onChange: (value: PipelineConfigValue | undefined) => void;
}): ReactElement {
  const label = field.label ?? name;
  const id = useId();
  switch (field.type) {
    case 'boolean':
      return (
        <label data-plugin-config={name} className="flex items-center gap-2 text-[12px]">
          <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
          <span className="font-medium">{label}</span>
        </label>
      );
    case 'enum':
      return (
        <Labelled label={label}>
          <InspectorSelect data-plugin-config={name} value={typeof value === 'string' ? value : ''}
            onChange={(e) => onChange(e.target.value || undefined)}>
            <option value="">{t(field.required ? 'kanbanPipelines.plugin.choose' : 'kanbanPipelines.plugin.none')}</option>
            {(field.values ?? []).map((v) => <option key={v} value={v}>{v}</option>)}
          </InspectorSelect>
        </Labelled>
      );
    case 'number':
      return (
        <Labelled label={label}>
          <Input data-plugin-config={name} type="number" className="h-8 text-[12.5px]"
            value={typeof value === 'number' ? String(value) : ''}
            onChange={(e) => onChange(e.target.value === '' || !Number.isFinite(Number(e.target.value)) ? undefined : Number(e.target.value))} />
        </Labelled>
      );
    case 'markdown':
    case 'list':
    case 'file_list':
    case 'link_list': {
      const list = field.type !== 'markdown';
      const text = Array.isArray(value) ? value.join('\n') : typeof value === 'string' ? value : '';
      return (
        <div className="flex flex-col gap-1 text-[12px]">
          <label htmlFor={id} className="font-medium">{label}</label>
          <Textarea id={id} data-plugin-config={name} rows={3} className="text-[12.5px]" value={text}
            placeholder={list ? t('kanbanPipelines.plugin.onePerLine') : undefined}
            onChange={(e) => onChange(list ? linesOf(e.target.value) : e.target.value)} />
        </div>
      );
    }
    default:
      return (
        <div className="flex flex-col gap-1 text-[12px]">
          <label htmlFor={id} className="font-medium">{label}</label>
          <Input id={id} data-plugin-config={name} className="h-8 text-[12.5px]" value={typeof value === 'string' ? value : ''}
            onChange={(e) => onChange(e.target.value)} />
        </div>
      );
  }
}

/** The settings of a plugin step, as its kind declares them. */
export function PluginConfigFields({
  editor, pipeline, step, kind,
}: { editor: PipelineEditorValue; pipeline: KanbanPipelineView; step: PipelineStepView; kind: PluginStepKindView }): ReactElement {
  const patch = useStepPatch(editor, pipeline);
  const fields = Object.entries(kind.config_fields);
  if (!fields.length) return <p className="m-0 text-[12px] text-muted-foreground">{t('kanbanPipelines.plugin.noSettings')}</p>;
  return (
    <div className="flex flex-col gap-2">
      {fields.map(([name, field]) => (
        <div key={name} className="flex flex-col gap-1">
          <PluginConfigInput name={name} field={field} value={step.config?.[name]}
            onChange={(value) => patch(step.id, (s) => setStepConfig(s, name, value))} />
          <IssueLines issues={stepIssues(editor.issues, pipeline.steps, step.id, [`config.${name}`])} />
        </div>
      ))}
      <IssueLines issues={stepIssues(editor.issues, pipeline.steps, step.id, ['config']).filter((i) => i.path.length <= 3)} />
    </div>
  );
}

/** The pull request step's approval: a person approves before anything of
 *  the job is pushed. */
export function PublicationApprovalField({
  editor, pipeline, step,
}: { editor: PipelineEditorValue; pipeline: KanbanPipelineView; step: PipelineStepView }): ReactElement {
  const patch = useStepPatch(editor, pipeline);
  const issues = stepIssues(editor.issues, pipeline.steps, step.id, ['proof']);
  return (
    <div data-edit-publication-approval className="flex flex-col gap-1">
      <label className="flex items-center gap-2 text-[12px]">
        <input type="checkbox" checked={hasApproval(step)}
          onChange={(e) => patch(step.id, (s) => setPublicationApproval(s, e.target.checked))} />
        {t('kanbanPipelines.publication.toggle')}
      </label>
      <p className="m-0 text-[11.5px] text-muted-foreground">{t('kanbanPipelines.publication.hint')}</p>
      <IssueLines issues={issues} />
    </div>
  );
}

/** What a wait step does when the forge reports a failure: ask a person
 *  (the default) or repair automatically, within the landing's cap. */
export function OnFailField({
  editor, pipeline, step,
}: { editor: PipelineEditorValue; pipeline: KanbanPipelineView; step: PipelineStepView }): ReactElement {
  const patch = useStepPatch(editor, pipeline);
  const mode = step.onFail ?? 'ask';
  const issues = stepIssues(editor.issues, pipeline.steps, step.id, ['onFail']);
  return (
    <div data-edit-onfail className="flex flex-col gap-1">
      <Labelled label={t('kanbanPipelines.onFail.label')}>
        <InspectorSelect data-onfail value={mode} className={cn(issues.length && 'ring-1 ring-destructive')}
          onChange={(e) => patch(step.id, (s) => setOnFail(s, e.target.value === 'repair' ? 'repair' : 'ask'))}>
          <option value="ask">{t('kanbanPipelines.onFail.ask')}</option>
          <option value="repair">{t('kanbanPipelines.onFail.repair')}</option>
        </InspectorSelect>
      </Labelled>
      <IssueLines issues={issues} />
    </div>
  );
}
