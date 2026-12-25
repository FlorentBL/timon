'use client';

import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import {
  BookOpen, Code2, Copy, Flag, GitMerge, GitPullRequest, ListChecks, Lock, MoreHorizontal, Plus, Puzzle, Replace, SearchCheck, Shapes, Trash2, User, UserCheck,
  type LucideIcon,
} from 'lucide-react';
import { AnchoredPopover } from '@/components/anchored-popover';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { hasKey, t } from '@/lib/i18n';
import { formatDate } from '@/lib/intl';
import { ListPane } from './list-pane';
import { usePipelineEditor, type PipelineEditorValue } from './pipeline-editor-context';
import {
  canRemoveStep, needsRemoteWriteConfirmation, NEW_PIPELINE_ID, pipelineIssues, pluginKindOf, removeStep, stepIssues, writesOnForge,
  type PipelineIssue,
} from './pipeline-edit-model';
import { LANDING_CHOICES, landingChoice, landingOf, landingView, type LandingChoice, type LandingView } from './pipeline-landing';
import {
  AddJobStepButton, AddProof, AgentFields, agentTypeLabel, ContractFields, InsertStepButton, IssueLines, OnFailField, PluginConfigFields, ProofRow, StepRunnerFields,
  PublicationApprovalField, TransitionFields, AssigneeField, assigneeText, DeadlineField, HumanInstructionsField, usePeople,
  canReplaceStep, FirstStepButton, ReplaceStepList, replaceRemovalText,
} from './pipeline-step-editing';
import { currentReplaceNotice, replaceNoticeFor, subscribeReplaceNotice } from './replace-notice';
import { HumanStepForm } from './human-step-form';
import {
  canvasArrows, canvasLayout, chainSummary, approvalOtherwise, failGoesBack, hasOwnInstructions, leavesWhen, orderPipelines, passTarget, proofOtherwise,
  proofText, stepBehaviours, transitionRuns, type CanvasArrow, type CanvasArrowKind, goesBack, stepsInLoops, visitBudget,
} from './pipeline-editor-model';
import {
  isDaemonRunKind, isGithubStepKind, isPluginProofId, isPluginStepKind, type BuiltinStepKind, type ChainStepKind, type HumanStepKind, type KanbanPipelineView,
  type PipelineOutputField, type PipelineStepKind, type PipelineStepView, type PluginFieldView,
} from './pipeline-types';

/** Each kind's picture and colour (theme tokens: the same in light and dark). */
const KIND_LOOK: Record<BuiltinStepKind | HumanStepKind, { icon: LucideIcon; tint: string }> = {
  human: { icon: User, tint: '--warning' },
  code: { icon: Code2, tint: '--primary' },
  review: { icon: SearchCheck, tint: '--primary' },
  merge: { icon: GitMerge, tint: '--success' },
  doc: { icon: BookOpen, tint: '--info' },
  chore: { icon: Shapes, tint: '--primary' },
  open_pr: { icon: GitPullRequest, tint: '--success' },
  wait_checks: { icon: ListChecks, tint: '--warning' },
  wait_remote_review: { icon: UserCheck, tint: '--info' },
  wait_remote_merge: { icon: GitMerge, tint: '--success' },
};
/** Every plugin's kind: the plugin's own label names it, never its picture. */
const PLUGIN_LOOK = { icon: Puzzle, tint: '--info' };

const kindLabel = (kind: PipelineStepKind): string =>
  isPluginStepKind(kind) ? t('kanbanPipelines.kind.plugin') : t(`kanbanPipelines.kind.${kind}`);

/**
 * The name shown for a pipeline. A built-in's name is the daemon's English
 * label, so it is translated by the built-in's id; an account's pipeline keeps
 * the name its author gave it, in whatever language.
 */
export function pipelineName(pipeline: Pick<KanbanPipelineView, 'id' | 'name' | 'builtin'>): string {
  const key = `kanbanPipelines.builtinName.${pipeline.id}`;
  return pipeline.builtin && hasKey(key) ? t(key) : pipeline.name;
}

/** "Code", or "Code · group-merge" when the step's id says more than its kind. */
export function stepTitle(step: PipelineStepView): string {
  return step.id === step.kind ? kindLabel(step.kind) : t('kanbanPipelines.stepTitle', { kind: kindLabel(step.kind), id: step.id });
}

/**
 * Who runs the step, in plain words, never the bare post as if it were the
 * kind: the agent the step names, else the agent of its post in the project
 * in context, else the post itself ("the review agent of the project").
 */
export function runnerText(step: Pick<PipelineStepView, 'role' | 'agent' | 'agentType'>, agents: Readonly<Record<string, string>>): string {
  if (step.agentType) return t('kanbanPipelines.agentType.card', { type: agentTypeLabel(step.agentType) });
  if (step.agent) return t('kanbanPipelines.runBy.card.agent', { agent: step.agent });
  if (step.role === undefined) return t('kanbanPipelines.runnerDaemon');
  const agent = agents[step.role];
  return agent ? t('kanbanPipelines.runBy.card.resolved', { agent, role: step.role }) : t('kanbanPipelines.runBy.card.post', { role: step.role });
}

/** Who runs a plugin step: the plugin by its label, or that none provides it now. */
function pluginRunnerText(step: PipelineStepView, editor: PipelineEditorValue): string {
  const kind = pluginKindOf(step, editor.extensions);
  return kind ? t('kanbanPipelines.plugin.runner', { label: kind.label }) : t('kanbanPipelines.plugin.missingShort');
}

function KindTile({ kind, size = 'sm' }: { kind: PipelineStepKind; size?: 'sm' | 'md' }): ReactElement {
  const { icon: Icon, tint } = isPluginStepKind(kind) ? PLUGIN_LOOK : KIND_LOOK[kind];
  return (
    <span
      aria-hidden
      className={cn('grid flex-none place-items-center rounded-lg', size === 'md' ? 'size-9' : 'size-7')}
      style={{ background: `hsl(var(${tint}) / 0.16)`, color: `hsl(var(${tint}))` }}
    >
      <Icon className={size === 'md' ? 'size-[18px]' : 'size-4'} />
    </span>
  );
}

function Chip({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'accent' }): ReactElement {
  return (
    <span className={cn(
      'inline-flex flex-none items-center rounded-full px-2 py-0.5 text-[11px] font-medium',
      tone === 'accent' ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground',
    )}>
      {children}
    </span>
  );
}

// ─── List ────────────────────────────────────────────────────────────────

function ListItem({ pipeline, active, dirty, onSelect }: { pipeline: KanbanPipelineView; active: boolean; dirty: boolean; onSelect: () => void }): ReactElement {
  const chain = chainSummary(pipeline);
  const words = chain.part.map(kindLabel).join(' → ');
  const job = chain.job.map(kindLabel).join(' → ');
  return (
    <li>
      <button
        type="button"
        data-pipeline-item={pipeline.id}
        aria-current={active ? 'true' : undefined}
        onClick={onSelect}
        className={cn(
          'flex w-full flex-col items-start gap-0.5 rounded-lg px-3 py-2 text-left transition-colors',
          active ? 'bg-primary/10 text-foreground' : 'hover:bg-muted/60',
        )}
      >
        <span className="flex w-full items-center gap-1.5">
          <span className="min-w-0 flex-1 text-[13px] font-semibold [overflow-wrap:anywhere] pane-wide:truncate">{pipelineName(pipeline) || t('kanbanPipelines.edit.untitled')}</span>
          {dirty && (
            <span data-unsaved-dot title={t('kanbanPipelines.edit.unsaved')} className="size-2 flex-none rounded-full bg-warning">
              <span className="sr-only">{t('kanbanPipelines.edit.unsaved')}</span>
            </span>
          )}
        </span>
        <span className="text-[11.5px] text-muted-foreground">
          {job ? t('kanbanPipelines.list.chainWithJob', { part: words, job }) : words}
        </span>
      </button>
    </li>
  );
}

function PipelineList({ editor }: { editor: PipelineEditorValue }): ReactElement {
  const { builtin, mine } = orderPipelines(editor.pipelines);
  const section = (title: string, items: KanbanPipelineView[], empty: string | null, action?: ReactNode) => (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 px-3">
        <h3 className="m-0 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
        {action}
      </div>
      {items.length ? (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {items.map((p) => (
            <ListItem key={p.id} pipeline={p} active={editor.selected?.id === p.id} dirty={editor.dirtyIds.includes(p.id)}
              onSelect={() => editor.select(p.id)} />
          ))}
        </ul>
      ) : empty ? <p className="m-0 px-3 text-[12px] text-muted-foreground">{empty}</p> : null}
    </div>
  );
  const create = editor.canEdit && !editor.pipelines.some((p) => p.id === NEW_PIPELINE_ID) ? (
    <button type="button" data-pipeline-create onClick={() => editor.create(t('kanbanPipelines.edit.newName'))}
      className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] font-medium text-primary hover:bg-primary/10">
      <Plus className="size-3.5" aria-hidden />{t('kanbanPipelines.edit.new')}
    </button>
  ) : undefined;
  return (
    <ListPane label={t('kanbanPipelines.list.label')} dirty={editor.dirtyIds.length > 0}
      current={editor.selected ? pipelineName(editor.selected) || t('kanbanPipelines.edit.untitled') : t('kanbanPipelines.list.label')}>
      {section(t('kanbanPipelines.list.builtin'), builtin, null)}
      {section(t('kanbanPipelines.list.mine'), mine, t('kanbanPipelines.list.mineEmpty'), create)}
    </ListPane>
  );
}

// ─── Canvas ──────────────────────────────────────────────────────────────

/**
 * The "…" menu of a step, on its canvas card and in the inspector's header:
 * "Replace with…", which opens the same list as "+" in place, and removing
 * the step when it can go. The two places differ only by where the button
 * sits and the hooks tests read.
 */
function StepMenu({ step, editor, pipeline, where = 'card' }: {
  step: PipelineStepView; editor: PipelineEditorValue; pipeline: KanbanPipelineView; where?: 'card' | 'inspector';
}): ReactElement | null {
  const [open, setOpen] = useState<false | 'menu' | 'replace'>(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(false);
  const replaceable = canReplaceStep(editor, step);
  const removable = !editor.readOnly && canRemoveStep(pipeline.steps, step.id);
  if (!replaceable && !removable) return null;
  const card = where === 'card';
  const label = t('kanbanPipelines.replace.menu', { step: stepTitle(step) });
  return (
    <>
      <button ref={anchor} type="button" {...(card ? { 'data-step-menu': step.id } : { 'data-step-actions': step.id })}
        aria-haspopup="menu" aria-expanded={!!open} disabled={editor.saving} aria-label={label} title={label}
        onClick={() => setOpen((o) => (o ? false : 'menu'))}
        className={cn('grid place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground',
          card ? 'absolute right-1.5 top-1.5 size-7' : 'size-8 flex-none rounded-lg')}>
        <MoreHorizontal className="size-4" aria-hidden />
      </button>
      <AnchoredPopover open={!!open} onClose={close} anchorRef={anchor} align="end" width={260} label={label}>
        {open === 'replace' ? (
          <ReplaceStepList editor={editor} pipeline={pipeline} step={step} kindLabel={kindLabel} open onDone={close} />
        ) : (
          <div role="menu" className="flex flex-col gap-0.5 p-1.5">
            {replaceable && (
              <button type="button" role="menuitem" {...(card ? { 'data-step-menu-replace': step.id } : { 'data-step-replace': step.id })}
                onClick={() => setOpen('replace')}
                className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-muted">
                <Replace className="size-4 flex-none" aria-hidden />{t('kanbanPipelines.replace.action')}
              </button>
            )}
            {removable && (
              <button type="button" role="menuitem" {...(card ? { 'data-step-menu-remove': step.id } : { 'data-step-remove': step.id })}
                onClick={() => { close(); editor.edit({ name: pipeline.name, steps: removeStep(pipeline.steps, step.id) }); }}
                className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-destructive hover:bg-destructive/10">
                <Trash2 className="size-4 flex-none" aria-hidden />{t('kanbanPipelines.replace.remove')}
              </button>
            )}
          </div>
        )}
      </AnchoredPopover>
    </>
  );
}

/** What the last replacement of this step took away, until the next edit. */
function ReplaceNoticeLines({ step, pipeline }: { step: PipelineStepView; pipeline: KanbanPipelineView }): ReactElement | null {
  const notice = useSyncExternalStore(subscribeReplaceNotice, currentReplaceNotice, () => null);
  const removed = replaceNoticeFor(notice, pipeline.id, step.id, pipeline.steps);
  if (!removed.length) return null;
  return (
    <div data-replace-notice={step.id} role="status" className="mt-1.5 flex w-full flex-col gap-0.5 rounded-md bg-warning/10 px-2.5 py-2 text-[11.5px]">
      <span className="font-medium">{t('kanbanPipelines.replace.removedTitle')}</span>
      {removed.map((r, i) => <span key={i} data-replace-removed={`${r.step}:${r.event}`} className="text-muted-foreground">{replaceRemovalText(r, step.id)}</span>)}
    </div>
  );
}

function StepCard({ step, editor, pipeline, looped = false, adjusted = false }: {
  step: PipelineStepView; editor: PipelineEditorValue; pipeline: KanbanPipelineView;
  /** On a loop: the visit budget the card shows is what stops it, and stands out. */
  looped?: boolean;
  /** A project changed this step for itself (its settings' adjustments screen). */
  adjusted?: boolean;
}): ReactElement {
  const menu = canReplaceStep(editor, step);
  return (
    <div className="relative flex w-full max-w-[22rem] flex-col items-center pane-wide:w-60 pane-wide:max-w-none">
      <StepCardFace step={step} editor={editor} pipeline={pipeline} looped={looped} adjusted={adjusted} menu={menu} />
      {menu && <StepMenu step={step} editor={editor} pipeline={pipeline} />}
      <ReplaceNoticeLines step={step} pipeline={pipeline} />
    </div>
  );
}

function StepCardFace({ step, editor, pipeline, looped, adjusted, menu }: {
  step: PipelineStepView; editor: PipelineEditorValue; pipeline: KanbanPipelineView; looped: boolean; adjusted: boolean;
  /** The step's menu sits in the card's corner: the header leaves it room. */
  menu: boolean;
}): ReactElement {
  const selected = editor.selectedStepId === step.id;
  const behaviour = stepBehaviours(step)[0];
  // The API's refusals land on their step: a ring and a count, the card's layout unchanged.
  const issues = stepIssues(editor.issues, pipeline.steps, step.id).length;
  const exits = leavesWhen(step);
  return (
    <button
      type="button"
      data-step-card={step.id}
      data-step-kind={step.kind}
      data-step-issues={issues || undefined}
      aria-pressed={selected}
      onClick={() => editor.selectStep(step.id)}
      className={cn(
        'relative flex w-full flex-col overflow-hidden rounded-xl bg-card text-left shadow-sm transition-shadow',
        selected ? 'ring-2 ring-primary' : issues ? 'ring-2 ring-destructive' : 'hover:shadow-md',
      )}
    >
      <span className={cn('flex items-center gap-2.5 py-2.5 pl-3', menu ? 'pr-10' : 'pr-3')}>
        <KindTile kind={step.kind} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-[13px] font-semibold [overflow-wrap:anywhere] pane-wide:truncate">{stepTitle(step)}</span>
          <span className="text-[11.5px] text-muted-foreground [overflow-wrap:anywhere] pane-wide:truncate">
            {isPluginStepKind(step.kind) ? pluginRunnerText(step, editor)
              : step.kind === 'human' ? <AssigneeName assignee={step.assignee} card />
                : runnerText(step, editor.agents)}
          </span>
          {issues > 0 && (
            <span className="text-[11.5px] font-medium text-destructive pane-wide:truncate">{t('kanbanPipelines.edit.issueCount', { count: issues })}</span>
          )}
        </span>
        {step.scope === 'job' && <Chip>{t('kanbanPipelines.badge.oncePerJob')}</Chip>}
      </span>
      {adjusted && (
        <span data-step-adjusted className="px-3 pb-2 text-[11px] font-medium text-primary">{t('kanbanPipelines.adjust.adjusted')}</span>
      )}
      {behaviour && (
        <span data-behaviour-line className="px-3 pb-2 text-[11px] text-muted-foreground">
          {t(`kanbanPipelines.behaviour.${behaviour}`)}
        </span>
      )}
      {/* Every part step has a visit budget; on a loop it is what stops it, so it stands out. */}
      {step.scope === 'part' && (
        <span data-visit-budget={visitBudget(step)} data-visit-looped={looped || undefined}
          className={cn('px-3 pb-2 text-[11px]', looped ? 'font-medium text-foreground' : 'text-muted-foreground')}>
          {t('kanbanPipelines.badge.visits', { max: visitBudget(step) })}
        </span>
      )}
      {exits.length > 0 && (
        <span data-leaves-when className="flex flex-col gap-0.5 bg-muted/60 px-3 py-2 text-[11.5px]">
          <span className="text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground">{t('kanbanPipelines.leavesWhen')}</span>
          {exits.map(({ key, vars }, i) => <span key={i} data-leaves-line={key.split('.').pop()}>{t(key, vars)}</span>)}
        </span>
      )}
    </button>
  );
}

const ARROW_TINT: Record<CanvasArrowKind, string> = {
  pass: 'hsl(var(--success))',
  fail: 'hsl(var(--destructive))',
  loop: 'hsl(var(--destructive))',
  timeout: 'hsl(var(--muted-foreground))',
};

/** A short connector between two cards one below the other. */
function Connector({ tint, dashed = false, arrow }: { tint: string; dashed?: boolean; arrow?: CanvasArrow }): ReactElement {
  return (
    <svg
      aria-hidden
      width="14"
      height="30"
      viewBox="0 0 14 30"
      className="flex-none"
      data-arrow={arrow?.kind}
      data-arrow-from={arrow?.from}
      data-arrow-to={arrow?.to}
    >
      <path d="M7 1 L7 23" stroke={tint} strokeWidth="1.6" fill="none" strokeDasharray={dashed ? '3 3' : undefined} />
      <path d="M2.5 22 L7 29 L11.5 22 Z" fill={tint} />
    </svg>
  );
}

type Box = { top: number; bottom: number; left: number; right: number };

/** The word on a forward arc: the outcome it stands for (a pass needs none). */
const ARC_LABEL: Partial<Record<CanvasArrowKind, string>> = { fail: 'kanbanPipelines.arrow.fail', timeout: 'kanbanPipelines.arrow.timeout' };

/** Arrows going back take the left side of the column, the others the right. */
const isBackArc = (arrow: CanvasArrow): boolean => arrow.kind === 'loop' || arrow.back === true;

/** Width of one lane of a narrow canvas: the line and its word turned along it. */
const NARROW_LANE = 14;

/** The room a narrow canvas keeps beside its cards for `lanes` arrows. */
const narrowGutter = (lanes: number, least: number): number => Math.max(least, lanes * NARROW_LANE + 2);

/**
 * A narrow canvas's arrow: out of the card, straight along its lane, back in.
 * A curve would cut into the cards' text, the gutter being a few lanes wide.
 * `side` is -1 on the left, 1 on the right.
 */
function lanePath(ax: number, ay: number, bx: number, by: number, lane: number, side: -1 | 1): string {
  const down = by > ay ? 1 : -1;
  const r = 6;
  return `M${ax} ${ay} H${lane - side * r} Q${lane} ${ay},${lane} ${ay + down * r} V${by - down * r} Q${lane} ${by},${lane - side * r} ${by} H${bx}`;
}

/**
 * The arrows that do not join two neighbours — a loop back, a pass that skips
 * a card, a forward fail, a timeout — drawn as arcs beside the column. Laid over the canvas
 * from the cards' measured boxes; each arc keeps its own lane so two loops do
 * not overlap. The labels are always in the drawing, measured or not. `narrow`:
 * tight lanes with their words turned along them, to stay off the cards.
 */
function Arcs({ arrows, boxes, narrow }: { arrows: CanvasArrow[]; boxes: ReadonlyMap<string, Box>; narrow: boolean }): ReactElement {
  let left = 0;
  let right = 0;
  const lefts = arrows.filter(isBackArc).length;
  const rights = arrows.length - lefts;
  /** Arrows leaving one card side by side in a narrow canvas, not on one line. */
  const spread = (lane: number, lanes: number) => (lane - (lanes + 1) / 2) * 6;
  return (
    <svg aria-hidden className="pointer-events-none absolute inset-0 size-full overflow-visible">
      <defs>
        {(['pass', 'fail', 'loop', 'timeout'] as const).map((kind) => (
          <marker key={kind} id={`kp-arrow-${kind}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0 0L10 5L0 10z" fill={ARROW_TINT[kind]} />
          </marker>
        ))}
      </defs>
      {arrows.map((arrow) => {
        const a = boxes.get(arrow.from);
        const b = boxes.get(arrow.to);
        const ay = a ? (a.top + a.bottom) / 2 : 0;
        const by = b ? (b.top + b.bottom) / 2 : 0;
        // A step has one transition per outcome, and each outcome its own
        // kind: a fail and a timeout to the same step stay two arrows.
        const key = `${arrow.kind}:${arrow.from}:${arrow.to}`;
        // Declared but not run by the daemon: drawn faded, its word says so.
        const declared = arrow.declared === true;
        const notRun = declared ? ` · ${t('kanbanPipelines.arrow.notRun')}` : '';
        const look = { 'data-arrow': arrow.kind, 'data-arrow-from': arrow.from, 'data-arrow-to': arrow.to,
          'data-declared': declared ? 'true' : undefined, opacity: declared ? 0.5 : undefined };
        // Every arrow back, whatever its event, takes the loop side of the
        // column, dashed, with its round bound; its colour says its event.
        if (isBackArc(arrow)) {
          left += 1;
          const ax = a?.left ?? 0;
          const bx = b?.left ?? 0;
          const lx = Math.min(ax, bx) - (narrow ? 10 + (left - 1) * NARROW_LANE : 18 + left * 16);
          const shift = narrow ? spread(left, lefts) : 0;
          const word = arrow.kind === 'timeout' ? `${t('kanbanPipelines.arrow.timeout')} · ` : '';
          const at = narrow
            ? { transform: `translate(${lx - 3} ${(ay + by) / 2 + shift}) rotate(-90)`, fontSize: '10', textAnchor: 'middle' as const }
            : { x: lx - 4, y: (ay + by) / 2 + 4, fontSize: '10.5', textAnchor: 'end' as const };
          return (
            <g key={key} {...look} data-arrow-back={arrow.back ? 'true' : undefined}>
              <path d={narrow ? lanePath(ax, ay + shift, bx - 2, by + shift, lx, -1) : `M${ax} ${ay} C${lx} ${ay},${lx} ${by},${bx - 2} ${by}`}
                stroke={ARROW_TINT[arrow.kind]} strokeWidth="1.4" strokeDasharray="5 3" fill="none" markerEnd={`url(#kp-arrow-${arrow.kind})`} />
              <text {...at} fill={ARROW_TINT[arrow.kind]}>
                {word}{t('kanbanPipelines.arrow.max', { max: arrow.max ?? 0 })}{notRun}
              </text>
            </g>
          );
        }
        right += 1;
        const ax = a?.right ?? 0;
        const bx = b?.right ?? 0;
        const rx = Math.max(ax, bx) + (narrow ? 10 + (right - 1) * NARROW_LANE : 18 + right * 16);
        const shift = narrow ? spread(right, rights) : 0;
        const label = ARC_LABEL[arrow.kind];
        const at = narrow
          ? { transform: `translate(${rx + 11} ${(ay + by) / 2 + shift}) rotate(-90)`, fontSize: '10', textAnchor: 'middle' as const }
          : { x: rx + 4, y: (ay + by) / 2 + 4, fontSize: '10.5' };
        return (
          <g key={key} {...look}>
            <path d={narrow ? lanePath(ax, ay + shift, bx + 2, by + shift, rx, 1) : `M${ax} ${ay} C${rx} ${ay},${rx} ${by},${bx + 2} ${by}`}
              stroke={ARROW_TINT[arrow.kind]} strokeWidth="1.4"
              strokeDasharray={arrow.kind === 'timeout' || declared ? '2 3' : undefined} fill="none" markerEnd={`url(#kp-arrow-${arrow.kind})`} />
            {label && <text {...at} fill={ARROW_TINT[arrow.kind]}>{t(label)}{notRun}</text>}
          </g>
        );
      })}
    </svg>
  );
}

/** The marker's gesture: absent where nothing opens (a proposal card, a project's adjustments). */
type LandingMarkers = { open: boolean; onOpen: () => void };

/** Also drawn read-only on an agent's proposal card (`kanban-proposal-preview.tsx`). */
export function Canvas({ pipeline, editor, adjusted, emptyRefused = false, landing }: {
  pipeline: KanbanPipelineView; editor: PipelineEditorValue;
  /** The steps a project adjusted, marked on their card. */
  adjusted?: ReadonlySet<string>;
  /** A save of this empty pipeline was just tried: say why it was not sent. */
  emptyRefused?: boolean;
  landing?: LandingMarkers;
}): ReactElement {
  if (!pipeline.steps.length) return <EmptyCanvas pipeline={pipeline} editor={editor} refused={emptyRefused} />;
  return <StepsCanvas pipeline={pipeline} editor={editor} adjusted={adjusted} landing={landing} />;
}

/** The whole landing in one sentence, as the marker says it. */
function landingSentence(view: Exclude<LandingView, { kind: 'none' }>): string {
  return t(`kanbanPipelines.landing.sentence.${view.kind === 'pull_request' ? 'pullRequest' : landingChoice(view)}`);
}

/** The issues of a refused save about the landing: no step card shows them. */
function landingIssues(issues: readonly PipelineIssue[]): PipelineIssue[] {
  return issues.filter((issue) => issue.path[0] === 'landing');
}

/**
 * The pipeline's landing on the canvas, below the last step: a pill, not a
 * step card — never moved, replaced or wired. One sentence says the whole
 * landing (where the tasks work and what becomes of the work); it opens the
 * Landing panel.
 */
function LandingMarker({ view, markers, refused }: {
  view: Exclude<LandingView, { kind: 'none' }>; markers?: LandingMarkers; refused: boolean;
}): ReactElement {
  const sentence = landingSentence(view);
  const content = (
    <>
      <Flag aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 [overflow-wrap:anywhere] pane-wide:truncate">{sentence}</span>
    </>
  );
  const look = 'flex max-w-full items-center gap-2 rounded-xl bg-muted/70 px-3.5 py-1.5 text-[12px] pane-wide:max-w-[26rem] pane-wide:rounded-full';
  const label = t('kanbanPipelines.landing.markerLabel', { landing: sentence });
  if (!markers) return <span data-landing-marker title={label} className={look}>{content}</span>;
  const selected = markers.open;
  return (
    <button
      type="button"
      data-landing-marker
      aria-label={label}
      title={label}
      aria-pressed={selected}
      onClick={markers.onOpen}
      className={cn(look, 'text-left transition-shadow',
        selected ? 'ring-2 ring-primary' : refused ? 'ring-2 ring-destructive' : 'hover:bg-muted')}
    >
      {content}
    </button>
  );
}

/** A new pipeline starts with no step: one control picks the first, from the same list as every "+". */
function EmptyCanvas({ pipeline, editor, refused }: { pipeline: KanbanPipelineView; editor: PipelineEditorValue; refused: boolean }): ReactElement {
  return (
    <div data-pipeline-canvas={pipeline.id} data-pipeline-empty className="m-auto flex flex-col items-center gap-3 px-6 py-12 text-center">
      <p className="m-0 max-w-sm text-[13px] text-muted-foreground">{t('kanbanPipelines.edit.emptyHint')}</p>
      <FirstStepButton editor={editor} pipeline={pipeline} kindLabel={kindLabel} />
      {refused && (
        <p role="alert" data-pipeline-no-steps className="m-0 rounded-lg bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">
          {t('kanbanPipelines.edit.noSteps')}
        </p>
      )}
    </div>
  );
}

function StepsCanvas({ pipeline, editor, adjusted, landing }: {
  pipeline: KanbanPipelineView; editor: PipelineEditorValue; adjusted?: ReadonlySet<string>; landing?: LandingMarkers;
}): ReactElement {
  const { stack, job } = canvasLayout(pipeline);
  const landed = landingView(pipeline);
  const landingRefused = landingIssues(editor.issues).length > 0;
  const arrows = canvasArrows(pipeline);
  const arcs = arrows.filter((a) => !a.adjacent);
  const looped = stepsInLoops(pipeline);
  const area = useRef<HTMLDivElement>(null);
  // By step id in a `Map`: a step named `constructor` must not read `Object.prototype`.
  const [boxes, setBoxes] = useState<ReadonlyMap<string, Box>>(() => new Map());
  // Said by the stylesheet (`--kp-lanes`), so the arrows and the cards switch together.
  const [narrow, setNarrow] = useState(false);
  const lefts = arcs.filter(isBackArc).length;
  const gutters = {
    '--kp-left': `${narrowGutter(lefts, 4)}px`,
    // At least the two layers drawn behind the stack.
    '--kp-right': `${narrowGutter(arcs.length - lefts, 16)}px`,
  } as CSSProperties;

  const measure = useCallback(() => {
    const root = area.current;
    if (!root) return;
    const origin = root.getBoundingClientRect();
    const next = new Map<string, Box>();
    root.querySelectorAll<HTMLElement>('[data-step-card]').forEach((el) => {
      const r = el.getBoundingClientRect();
      next.set(el.dataset.stepCard!, { top: r.top - origin.top, bottom: r.bottom - origin.top, left: r.left - origin.left, right: r.right - origin.left });
    });
    setBoxes(next);
    setNarrow(root.ownerDocument.defaultView?.getComputedStyle(root).getPropertyValue('--kp-lanes').trim() === 'narrow');
  }, []);

  useLayoutEffect(() => {
    measure();
    const root = area.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    // The border box: a change of the canvas's padding alone moves every card.
    observer.observe(root, { box: 'border-box' });
    return () => observer.disconnect();
  }, [measure, pipeline]);

  return (
    <div ref={area} data-pipeline-canvas={pipeline.id} style={gutters}
      className="relative mx-auto flex w-full flex-col items-center py-3 pl-[var(--kp-left)] pr-[var(--kp-right)] [--kp-lanes:narrow] pane-wide:w-fit pane-wide:px-24 pane-wide:py-6 pane-wide:[--kp-lanes:wide]">
      <div data-part-stack className="relative w-full">
        {/* Two offset layers behind the stack say "one chain per part" at a glance. */}
        <div aria-hidden className="absolute inset-0 translate-x-3.5 translate-y-3.5 rounded-2xl bg-muted/25" />
        <div aria-hidden className="absolute inset-0 translate-x-[7px] translate-y-[7px] rounded-2xl bg-muted/40" />
        <div className="relative flex flex-col items-center rounded-2xl bg-muted/60 px-2 pb-4 pt-3 pane-wide:px-10 pane-wide:pb-6">
          <div className="mb-3 flex w-full flex-wrap items-center justify-between gap-x-6 gap-y-1 text-[11px] text-muted-foreground">
            <span className="font-semibold uppercase tracking-wide">{t('kanbanPipelines.stack.perPart')}</span>
            <span>{t('kanbanPipelines.stack.parallel')}</span>
          </div>
          {stack.map((step, i) => {
            const next = stack[i + 1];
            const adjacent = next ? arrows.find((a) => a.adjacent && a.from === step.id && a.to === next.id) : undefined;
            // The "+" sits beside the middle of the arrow after the step (or
            // below the last step, where the line can grow).
            const insert = <InsertStepButton editor={editor} pipeline={pipeline} afterId={step.id} kindLabel={kindLabel} />;
            return (
              <div key={step.id} className="flex w-full flex-col items-center">
                <StepCard step={step} editor={editor} pipeline={pipeline} looped={looped.has(step.id)} adjusted={adjusted?.has(step.id)} />
                {next ? (
                  <div className="relative flex flex-col items-center">
                    {adjacent ? <Connector tint={ARROW_TINT.pass} arrow={adjacent} /> : <div aria-hidden className="h-[30px]" />}
                    <span className="absolute left-[calc(50%+12px)] top-1/2 -translate-y-1/2">{insert}</span>
                  </div>
                ) : !editor.readOnly && (
                  <div className="flex h-[34px] items-end">{insert}</div>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {job.map((step) => (
        // Narrow, as wide as the cards of the stack, which has its own margin.
        <div key={step.id} className="flex w-full flex-col items-center px-2 pane-wide:px-0">
          {/* Not a transition: the step waits for every part (a wait step,
              for the pull request), then runs once for the job. */}
          <div className="h-3.5" aria-hidden />
          <Connector tint={ARROW_TINT.timeout} dashed />
          <StepCard step={step} editor={editor} pipeline={pipeline} adjusted={adjusted?.has(step.id)} />
        </div>
      ))}
      {/* After the stack: the GitHub steps the job still lacks, in order, or a plugin's step. */}
      {!editor.readOnly && (
        <div className="flex h-[34px] items-end">
          <AddJobStepButton editor={editor} pipeline={pipeline} kindLabel={kindLabel} />
        </div>
      )}
      {landed.kind !== 'none' && (
        <div className="flex max-w-full flex-col items-center">
          <Connector tint={ARROW_TINT.timeout} dashed />
          <LandingMarker view={landed} markers={landing} refused={landingRefused} />
        </div>
      )}
      <Arcs arrows={arcs} boxes={boxes} narrow={narrow} />
    </div>
  );
}

// ─── Inspector ───────────────────────────────────────────────────────────

/** A group of the inspector; untitled when its one field carries the same label. */
function Section({ title, children }: { title?: string; children: ReactNode }): ReactElement {
  return (
    <section className="flex flex-col gap-1.5">
      {title && <h3 className="m-0 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>}
      {children}
    </section>
  );
}

/** A read-only setting: what it is, then what it resolves to as a muted line under it. */
function Row({ children, aside }: { children: ReactNode; aside?: ReactNode }): ReactElement {
  return (
    <div className="flex flex-col gap-0.5 rounded-lg bg-muted/50 px-3 py-2 text-[12.5px]">
      <span className="min-w-0">{children}</span>
      {aside != null && <span className="text-[11.5px] text-muted-foreground">{aside}</span>}
    </div>
  );
}

function Locked({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <details className="rounded-lg bg-muted/30 px-3 py-2 text-[12px] text-muted-foreground">
      <summary className="flex cursor-pointer items-center gap-1.5">
        <Lock className="size-3.5" aria-hidden />
        <span className="font-medium text-foreground">{title}</span>
        <span>{t('kanbanPipelines.inspector.fromDaemon')}</span>
      </summary>
      <div className="pt-1.5">{children}</div>
    </details>
  );
}

function fieldTypeText(field: PipelineOutputField): string {
  return field.type === 'enum'
    ? t('kanbanPipelines.fieldType.enumOf', { values: field.values.join(' · ') })
    : t(`kanbanPipelines.fieldType.${field.type}`);
}

/** The models of the step: "from the agent" unless the step sets its own. */
export function modelText(step: PipelineStepView): string {
  if (!step.backend && !step.model) return t('kanbanPipelines.inspector.modelFromAgent');
  return [step.backend, step.model].filter(Boolean).join(' · ');
}

function fallbackText(step: PipelineStepView): string | null {
  if (step.fallbackBackend === 'none') return t('kanbanPipelines.inspector.fallbackNone');
  if (!step.fallbackBackend && !step.fallbackModel) return null;
  return [step.fallbackBackend, step.fallbackModel].filter(Boolean).join(' · ');
}

const CONTEXT_LINES: Record<ChainStepKind, number> = { code: 3, review: 4, merge: 2, doc: 1, chore: 1 };

/** Repairs per job the landing allows (`REPAIR_CAP` of the daemon's `landing-repair.ts`). */
const REPAIR_CAP = 3;

/** "Allowed by Ada on 1 Dec 2026", from what the daemon recorded. */
function remoteWritesText(writes: NonNullable<KanbanPipelineView['remoteWrites']>): string {
  const date = formatDate(writes.at);
  return writes.userId === null || !writes.name
    ? t('kanbanPipelines.remoteWrites.byOperator', { date })
    : t('kanbanPipelines.remoteWrites.by', { name: writes.name, date });
}

/** What happens when a GitHub step's exit is not met; `approval`: the line
 *  of a person's approval before the pull request is published. */
function githubOtherwise(step: PipelineStepView, approval = false): string {
  if (approval) return t('kanbanPipelines.publication.otherwise');
  if (step.kind === 'wait_checks' || step.kind === 'wait_remote_review') {
    return step.onFail === 'repair'
      ? t('kanbanPipelines.githubOtherwise.repair', { max: REPAIR_CAP })
      : t('kanbanPipelines.githubOtherwise.ask');
  }
  return t(`kanbanPipelines.githubOtherwise.${step.kind}`);
}

/**
 * What a GitHub step shows in place of an agent and a contract: who runs it
 * (the daemon, or the merge role for the pull request task), who allowed the
 * pipeline to write on the forge, and its exit with what happens otherwise.
 * Nothing else is set on these steps: the daemon refuses it.
 */
function GithubStepSections({ pipeline, editor, step }: {
  pipeline: KanbanPipelineView; editor: PipelineEditorValue; step: PipelineStepView;
}): ReactElement {
  const editing = !editor.readOnly;
  const writes = pipeline.remoteWrites;
  const onFail = step.kind === 'wait_checks' || step.kind === 'wait_remote_review';
  return (
    <>
      <Section title={t('kanbanPipelines.inspector.runs')}>
        {isDaemonRunKind(step.kind) ? (
          <Row>{t('kanbanPipelines.inspector.runByDaemon')}</Row>
        ) : (
          <Row>{runnerText({ role: 'merge' }, editor.agents)}</Row>
        )}
        <p className="m-0 text-[11.5px] text-muted-foreground">{t(`kanbanPipelines.kindHelp.${step.kind}`)}</p>
      </Section>
      {step.kind === 'open_pr' && (
        <Section title={t('kanbanPipelines.remoteWrites.title')}>
          <p data-remote-writes={writes ? 'allowed' : 'pending'} className="m-0 rounded-lg bg-muted/50 px-3 py-2 text-[12px]">
            {writes ? remoteWritesText(writes) : t('kanbanPipelines.remoteWrites.pending')}
          </p>
        </Section>
      )}
      <Section title={t('kanbanPipelines.leavesWhen')}>
        {leavesWhen(step).map(({ key, vars }) => {
          const approval = key === 'kanbanPipelines.proof.approved_by_human';
          return (
            <div key={key} data-proof={key.split('.').pop()} data-otherwise={onFail ? step.onFail ?? 'ask' : undefined}
              className="flex flex-col gap-0.5 rounded-lg bg-muted/50 px-3 py-2 text-[12px]">
              <span className="font-medium">{approval ? t('kanbanPipelines.publication.leaves') : t(key, vars)}</span>
              <span className="text-[11.5px] text-muted-foreground">{githubOtherwise(step, approval)}</span>
            </div>
          );
        })}
        {step.kind === 'open_pr' && editing && <PublicationApprovalField editor={editor} pipeline={pipeline} step={step} />}
        {onFail && (editing
          ? <OnFailField editor={editor} pipeline={pipeline} step={step} />
          : <Row aside={t(`kanbanPipelines.onFail.${step.onFail ?? 'ask'}`)}>{t('kanbanPipelines.onFail.label')}</Row>)}
      </Section>
    </>
  );
}

/** Who a person's step waits for, by name when the people directory has it
 *  (only a named step reads it). `card`: as the step's card words it. */
export function AssigneeName({ assignee, card = false }: { assignee: PipelineStepView['assignee']; card?: boolean }): ReactElement {
  return assignee === undefined || assignee === 'owner'
    ? <>{card ? t('kanbanPipelines.human.card', { who: assigneeText(assignee) }) : assigneeText(assignee)}</>
    : <NamedAssignee assignee={assignee} card={card} />;
}

function NamedAssignee({ assignee, card }: { assignee: { user: string }; card: boolean }): ReactElement {
  const who = assigneeText(assignee, usePeople());
  return <>{card ? t('kanbanPipelines.human.card', { who }) : who}</>;
}

/** The verdict a person's step proves on what they hand over, for its form. */
function humanVerdictOf(step: PipelineStepView): { field: string; passes: string } | null {
  const proof = step.proof.find((p) => p.id === 'review_verdict');
  return proof && proof.id === 'review_verdict' ? { field: proof.field, passes: proof.equals } : null;
}

/**
 * What a person's step shows in place of an agent: who answers it (the chain
 * root's owner, or a named account), the instructions they read above the
 * form, and its deadline, past which it takes its timeout.
 */
function HumanStepSections({ pipeline, editor, step }: {
  pipeline: KanbanPipelineView; editor: PipelineEditorValue; step: PipelineStepView;
}): ReactElement {
  const editing = !editor.readOnly;
  const own = hasOwnInstructions(step);
  return (
    <>
      <Section title={t('kanbanPipelines.human.who')}>
        {editing ? <AssigneeField editor={editor} pipeline={pipeline} step={step} />
          : <Row><span data-human-assignee><AssigneeName assignee={step.assignee} /></span></Row>}
        <p className="m-0 text-[11.5px] text-muted-foreground">{t('kanbanPipelines.human.notified')}</p>
      </Section>
      <Section title={editing ? undefined : t('kanbanPipelines.human.instructions')}>
        {editing ? <HumanInstructionsField editor={editor} pipeline={pipeline} step={step} /> : (
          <p className="m-0 whitespace-pre-wrap rounded-lg bg-muted/50 px-3 py-2 text-[12px] text-muted-foreground">
            {own ? step.instructions : t('kanbanPipelines.human.instructionsHint')}
          </p>
        )}
      </Section>
      <Section title={editing ? undefined : t('kanbanPipelines.human.deadline')}>
        {editing ? <DeadlineField editor={editor} pipeline={pipeline} step={step} /> : (
          <Row>
            <span data-human-deadline={step.deadlineHours ?? 'none'}>
              {step.deadlineHours === undefined
                ? t('kanbanPipelines.human.noDeadline')
                : t('kanbanPipelines.human.deadlineHours', { hours: step.deadlineHours })}
            </span>
          </Row>
        )}
      </Section>
    </>
  );
}

/** "text", "enum: a, b", as a plugin's field reads in the inspector. */
function pluginFieldText(field: PluginFieldView): string {
  return field.type === 'enum' ? `enum: ${(field.values ?? []).join(', ')}` : field.type;
}

/**
 * What a plugin step shows in place of an agent and a contract: the plugin
 * that runs it (or that none provides it now: the job then waits, never on a
 * built-in), its settings drawn from the fields the plugin declares, what it
 * hands over (the kind's, fixed), and its proofs with what happens otherwise.
 */
function PluginStepSections({ pipeline, editor, step }: {
  pipeline: KanbanPipelineView; editor: PipelineEditorValue; step: PipelineStepView;
}): ReactElement {
  const kind = pluginKindOf(step, editor.extensions);
  const editing = !editor.readOnly;
  const recorded = pipeline.plugins?.[step.kind];
  const settings = Object.entries(step.config ?? {});
  const output = Object.entries(step.output);
  const proofLabel = (id: string) => editor.extensions.proofs.find((p) => p.proof === id)?.label ?? id;
  return (
    <>
      <Section title={t('kanbanPipelines.inspector.runs')}>
        {kind ? (
          <>
            <Row aside={t('kanbanPipelines.plugin.version', { version: kind.plugin_version })}>
              <span data-plugin-kind={step.kind}>{t('kanbanPipelines.plugin.runBy', { label: kind.label, plugin: kind.plugin_id })}</span>
            </Row>
            {kind.description && <p className="m-0 text-[11.5px] text-muted-foreground">{kind.description}</p>}
          </>
        ) : (
          <p data-plugin-missing={step.kind} className="m-0 rounded-lg bg-warning/10 px-3 py-2 text-[12px]">
            {t('kanbanPipelines.plugin.missing', { plugin: recorded?.plugin ?? step.kind.slice(0, step.kind.indexOf(':')) })}
          </p>
        )}
      </Section>
      {kind?.writes_remote && (
        <Section title={t('kanbanPipelines.remoteWrites.title')}>
          <p data-remote-writes={pipeline.remoteWrites ? 'allowed' : 'pending'} className="m-0 rounded-lg bg-muted/50 px-3 py-2 text-[12px]">
            {pipeline.remoteWrites ? remoteWritesText(pipeline.remoteWrites) : t('kanbanPipelines.remoteWrites.pendingPlugin')}
          </p>
        </Section>
      )}
      <Section title={t('kanbanPipelines.plugin.settings')}>
        {editing && kind ? <PluginConfigFields editor={editor} pipeline={pipeline} step={step} kind={kind} /> : settings.length ? settings.map(([name, value]) => (
          <Row key={name} aside={Array.isArray(value) ? value.join(', ') : String(value)}>
            <span data-plugin-setting={name}>{kind?.config_fields[name]?.label ?? name}</span>
          </Row>
        )) : <p className="m-0 text-[12px] text-muted-foreground">{t('kanbanPipelines.plugin.noSettings')}</p>}
      </Section>
      <Section title={t('kanbanPipelines.inspector.handsOver')}>
        {output.length ? output.map(([name, field]) => (
          <div key={name} data-output-field={name} className="flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-1.5 text-[12px]">
            <span className="font-medium">{kind?.output_fields[name]?.label ?? name}</span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {kind?.output_fields[name] ? pluginFieldText(kind.output_fields[name]) : fieldTypeText(field)}
            </span>
          </div>
        )) : <p className="m-0 text-[12px] text-muted-foreground">{t('kanbanPipelines.inspector.handsOverEmpty')}</p>}
        <p className="m-0 text-[11.5px] text-muted-foreground/80">{t('kanbanPipelines.plugin.handsOverNote')}</p>
      </Section>
      <Section title={t('kanbanPipelines.leavesWhen')}>
        {step.proof.filter((p) => isPluginProofId(p.id)).map((proof, i) => (
          <div key={`${i}:${proof.id}`} data-proof={proof.id} className="flex flex-col gap-0.5 rounded-lg bg-muted/50 px-3 py-2 text-[12px]">
            <span className="font-medium">
              {t('kanbanPipelines.plugin.proof', { proof: proofLabel(proof.id), field: 'field' in proof ? proof.field : '' })}
            </span>
          </div>
        ))}
        <div data-proof="plugin_outcome" className="flex flex-col gap-0.5 rounded-lg bg-muted/50 px-3 py-2 text-[12px]">
          <span className="font-medium">{t('kanbanPipelines.plugin.passes')}</span>
          <span className="text-[11.5px] text-muted-foreground">{t('kanbanPipelines.plugin.otherwise')}</span>
        </div>
      </Section>
    </>
  );
}

function Inspector({ pipeline, editor }: { pipeline: KanbanPipelineView; editor: PipelineEditorValue }): ReactElement | null {
  const step = pipeline.steps.find((s) => s.id === editor.selectedStepId) ?? pipeline.steps[0];
  if (!step) return null;
  const byId = (id: string | undefined) => (id ? pipeline.steps.find((s) => s.id === id) ?? null : null);
  const behaviours = stepBehaviours(step);
  const fields = Object.entries(step.output);
  const required = fields.filter(([, f]) => f.required).map(([name]) => name);
  const optional = fields.filter(([, f]) => !f.required).map(([name]) => name);
  const own = hasOwnInstructions(step);
  const fallback = fallbackText(step);
  const next = passTarget(pipeline, step);
  const fail = byId(step.on.fail);
  // Only a fail that goes back is a loop, and only a loop has a round limit.
  const loops = !!fail && failGoesBack(pipeline, step);
  const timeout = byId(step.on.timeout);
  const failRuns = transitionRuns(pipeline, step, 'fail');
  const timeoutRuns = transitionRuns(pipeline, step, 'timeout');
  const passBack = goesBack(pipeline, step, 'pass');
  // What the daemon does, not only what the definition declares.
  const unmet = proofOtherwise(pipeline, step);
  const failName = fail ? stepTitle(fail) : '';
  const otherwise = {
    loop: () => t('kanbanPipelines.inspector.otherwiseBack', { step: failName, max: step.maxIterations }),
    forward: () => t('kanbanPipelines.inspector.otherwiseForward', { step: failName }),
    end: () => t('kanbanPipelines.inspector.otherwiseEnd'),
    declared: () => t('kanbanPipelines.inspector.otherwiseDeclared', { step: failName }),
    block: () => t('kanbanPipelines.inspector.otherwiseBlock'),
  }[unmet]();
  // The approval's "otherwise" is a person's request for changes, not a failed field.
  const approvalUnmet = approvalOtherwise(pipeline, step);
  const approvalText = {
    loop: () => t('kanbanPipelines.inspector.approvalBack', { step: failName, max: step.maxIterations }),
    forward: () => t('kanbanPipelines.inspector.approvalForward', { step: failName }),
    waits: () => t('kanbanPipelines.inspector.approvalWaits'),
  }[approvalUnmet]();
  const editing = !editor.readOnly;
  const issuesOf = (...prefixes: string[]) => stepIssues(editor.issues, pipeline.steps, step.id, prefixes);
  // Issues of the step no section shows (its id, kind, scope).
  const headIssues = issuesOf('id', 'kind', 'scope', 'createdBy');

  return (
    <aside data-pipeline-inspector={step.id} aria-label={t('kanbanPipelines.inspector.label')}
      className="timon-island flex w-full flex-none flex-col gap-4 p-3 pane-wide:w-80 pane-wide:overflow-y-auto pane-wide:p-4">
      {/* While a save is in flight its draft stays as it was sent. */}
      <fieldset disabled={editor.saving} className="contents">
        <header className="flex items-center gap-3">
          <KindTile kind={step.kind} size="md" />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[14px] font-semibold">{stepTitle(step)}</span>
            <span className="text-[11.5px] text-muted-foreground">
              {t(step.scope === 'job' ? 'kanbanPipelines.inspector.oncePerJob' : 'kanbanPipelines.inspector.perPart')}
              {!editing && <>{' · '}{t('kanbanPipelines.readOnly')}</>}
            </span>
          </div>
          {editing && <StepMenu step={step} editor={editor} pipeline={pipeline} where="inspector" />}
        </header>
        <IssueLines issues={headIssues} />

        {behaviours.length > 0 && (
          <Section title={t('kanbanPipelines.inspector.builtinBehaviour')}>
            {behaviours.map((b) => (
              <p key={b} data-behaviour-line className="m-0 text-[12px] text-muted-foreground">{t(`kanbanPipelines.behaviour.${b}`)}</p>
            ))}
            <p className="m-0 text-[11.5px] text-muted-foreground/80">{t('kanbanPipelines.inspector.builtinBehaviourNote')}</p>
          </Section>
        )}

        {isGithubStepKind(step.kind) ? <GithubStepSections pipeline={pipeline} editor={editor} step={step} />
          : isPluginStepKind(step.kind) ? <PluginStepSections pipeline={pipeline} editor={editor} step={step} /> : (<>
        <StepRunnerFields editor={editor} pipeline={pipeline} step={step}
          readOnlyText={step.kind === 'human' ? t('kanbanPipelines.agentType.person') : runnerText(step, editor.agents)} />

        {step.kind === 'human' ? <HumanStepSections pipeline={pipeline} editor={editor} step={step} /> : (
        <Section title={t('kanbanPipelines.inspector.agent')}>
          {editing ? <AgentFields editor={editor} pipeline={pipeline} step={step} /> : (
            <>
              <Row aside={modelText(step)}>{t('kanbanPipelines.inspector.models')}</Row>
              {fallback && <Row aside={fallback}>{t('kanbanPipelines.inspector.fallback')}</Row>}
              <span className="pt-1 text-[12px] font-medium">{t('kanbanPipelines.inspector.instructions')}</span>
              <p className="m-0 whitespace-pre-wrap rounded-lg bg-muted/50 px-3 py-2 text-[12px] text-muted-foreground">
                {own ? step.instructions : t('kanbanPipelines.inspector.noInstructionsHint')}
              </p>
            </>
          )}
          <Locked title={t('kanbanPipelines.inspector.generatedContext')}>
            <ul className="m-0 flex list-disc flex-col gap-0.5 pl-4">
              {Array.from({ length: CONTEXT_LINES[step.kind as ChainStepKind] }, (_, i) => (
                <li key={i}>{t(`kanbanPipelines.context.${step.kind}.${i}`)}</li>
              ))}
            </ul>
            <p className="m-0 pt-1">{t('kanbanPipelines.context.asData')}</p>
          </Locked>
          {(step.kind === 'code' || step.kind === 'merge') && (
            <Locked title={t('kanbanPipelines.inspector.workspaceRules')}>
              <p className="m-0">{t(`kanbanPipelines.workspace.${step.kind}`)}</p>
            </Locked>
          )}
          <Locked title={t('kanbanPipelines.inspector.closingRules')}>
            <p className="m-0">
              {required.length
                ? t('kanbanPipelines.closing.required', { fields: required.join(', ') })
                : t('kanbanPipelines.closing.none')}
              {optional.length > 0 && ` ${t('kanbanPipelines.closing.optional', { fields: optional.join(', ') })}`}
            </p>
          </Locked>
        </Section>
        )}

        <Section title={t('kanbanPipelines.inspector.handsOver')}>
          {editing ? <ContractFields editor={editor} pipeline={pipeline} step={step} /> : fields.length ? fields.map(([name, field]) => (
            <div key={name} data-output-field={name} className="flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-1.5 text-[12px]">
              <span className="font-medium">{name}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{fieldTypeText(field)}</span>
              <span className="text-[11px] text-muted-foreground">
                {t(field.required ? 'kanbanPipelines.inspector.required' : 'kanbanPipelines.inspector.optional')}
              </span>
            </div>
          )) : <p className="m-0 text-[12px] text-muted-foreground">{t('kanbanPipelines.inspector.handsOverEmpty')}</p>}
          <p className="m-0 text-[11.5px] text-muted-foreground/80">{t('kanbanPipelines.inspector.handsOverNote')}</p>
        </Section>

        {step.kind === 'human' && (
          <Section title={t('kanbanPipelines.human.formPreview')}>
            {/* The form its assignee will fill in, drawn from the contract as it stands. */}
            <div data-human-preview className="rounded-lg bg-muted/40 p-3">
              <HumanStepForm fields={step.output} verdict={humanVerdictOf(step)} values={{}} preview />
            </div>
          </Section>
        )}

        <Section title={t('kanbanPipelines.leavesWhen')}>
          {step.proof.length ? step.proof.map((proof, i) => {
            const { key, vars } = proofText(proof);
            const approval = proof.id === 'approved_by_human';
            const said = approval ? approvalText : otherwise;
            const state = approval ? approvalUnmet : unmet;
            const body = (
              <>
                <span className="font-medium">{approval ? t('kanbanPipelines.proofKind.approved_by_human') : t(key, vars)}</span>
                <span className="text-[11.5px] text-muted-foreground">{said}</span>
                {/* A verdict that cannot be read is not a failed one: the review's own guard blocks it. */}
                {proof.id === 'review_verdict' && (
                  <span data-unreadable className="text-[11.5px] text-muted-foreground">{t('kanbanPipelines.inspector.unreadableBlocks')}</span>
                )}
              </>
            );
            // A step run by an agent type sets the proof of its pass rule through "Passes when".
            const ruled = step.agentType !== undefined && (proof.id === 'review_verdict' || proof.id === 'approved_by_human');
            return editing && !ruled ? (
              // Keyed by place and kind: a removed proof does not hand its popover to the next one.
              <div key={`${i}:${proof.id}`} data-proof={proof.id} data-otherwise={state} className="flex flex-col gap-1">
                <ProofRow editor={editor} pipeline={pipeline} step={step} index={i} otherwise={said} issues={issuesOf(`proof.${i}`)}>
                  {body}
                </ProofRow>
              </div>
            ) : (
              <div key={i} data-proof={proof.id} data-otherwise={state} className="flex flex-col gap-0.5 rounded-lg bg-muted/50 px-3 py-2 text-[12px]">
                {body}
              </div>
            );
          }) : <p className="m-0 text-[12px] text-muted-foreground">{t('kanbanPipelines.inspector.noProof')}</p>}
          {editing && (
            <>
              {/* A refusal about the proofs as a whole (a review without its verdict proof). */}
              <IssueLines issues={issuesOf('proof').filter((i) => typeof i.path[3] !== 'number')} />
              <AddProof editor={editor} pipeline={pipeline} step={step} />
            </>
          )}
        </Section>

        </>)}

        <Section title={t('kanbanPipelines.inspector.then')}>
          <Row aside={next
            ? passBack ? t('kanbanPipelines.inspector.maxRounds', { max: step.maxIterations }) : null
            : t(step.scope === 'job' ? 'kanbanPipelines.inspector.endOfJob' : 'kanbanPipelines.inspector.endOfChain')}>
            <span data-then="pass" data-then-back={passBack ? 'true' : undefined} className="font-medium text-success">
              {t(passBack ? 'kanbanPipelines.port.passBack' : 'kanbanPipelines.port.pass')}
            </span>
            {' → '}
            {next ? stepTitle(next) : t('kanbanPipelines.inspector.end')}
          </Row>
          {fail && (
            <Row aside={!failRuns
              ? t('kanbanPipelines.inspector.declaredOnly')
              : loops ? t('kanbanPipelines.inspector.maxRounds', { max: step.maxIterations }) : null}>
              <span data-then={loops ? 'loop' : 'fail'} data-declared={failRuns ? undefined : 'true'} className="font-medium text-destructive">
                {t(loops ? 'kanbanPipelines.port.back' : 'kanbanPipelines.port.fail')}
              </span>
              {' → '}
              {stepTitle(fail)}
            </Row>
          )}
          {timeout && (
            <Row aside={!timeoutRuns
              ? t('kanbanPipelines.inspector.declaredOnly')
              : t('kanbanPipelines.inspector.afterHours', { hours: step.deadlineHours ?? 0 })}>
              <span data-then="timeout" data-declared={timeoutRuns ? undefined : 'true'} className="font-medium text-muted-foreground">
                {t('kanbanPipelines.port.timeout')}
              </span>
              {' → '}
              {stepTitle(timeout)}
            </Row>
          )}
          {step.terminal && <p className="m-0 text-[11.5px] text-muted-foreground/80">{t('kanbanPipelines.inspector.terminalNote')}</p>}
          {editing && <TransitionFields editor={editor} pipeline={pipeline} step={step} stepName={stepTitle} />}
        </Section>
      </fieldset>
    </aside>
  );
}

/** The outcomes the canvas draws for this pipeline, each in its own look. */
const LEGEND: ReadonlyArray<{ kind: CanvasArrowKind; key: string; tone: string }> = [
  { kind: 'pass', key: 'kanbanPipelines.legend.pass', tone: 'text-success' },
  { kind: 'fail', key: 'kanbanPipelines.legend.fail', tone: 'text-destructive' },
  { kind: 'loop', key: 'kanbanPipelines.legend.back', tone: 'text-destructive' },
  { kind: 'timeout', key: 'kanbanPipelines.legend.timeout', tone: 'text-muted-foreground' },
];

/**
 * The four landings, one under the other, each with what it does to the work;
 * the chosen one filled. One choice, so that where the tasks work and how the
 * branch ends never read as two settings.
 */
function LandingChoices({ value, onChange }: { value: LandingChoice; onChange: (value: LandingChoice) => void }): ReactElement {
  return (
    <div role="radiogroup" aria-label={t('kanbanPipelines.landing.choiceLabel')} data-landing-choice className="flex flex-col gap-1">
      {LANDING_CHOICES.map((choice) => {
        const checked = choice === value;
        return (
          <button
            key={choice}
            type="button"
            role="radio"
            aria-checked={checked}
            data-value={choice}
            onClick={() => onChange(choice)}
            className={cn('flex flex-col gap-0.5 rounded-lg px-3 py-2 text-left transition-colors',
              checked ? 'bg-primary/15' : 'bg-muted/40 hover:bg-muted')}
          >
            <span className={cn('text-[12.5px]', checked ? 'font-semibold text-primary' : 'font-medium')}>
              {t(`kanbanPipelines.landing.choice.${choice}`)}
            </span>
            <span className="text-[11.5px] text-muted-foreground">{t(`kanbanPipelines.landing.explain.${choice}`)}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * The Landing panel: a setting of the pipeline, not of a step, in the right
 * column in place of the step inspector. Editable on the account's own
 * pipeline; read-only on a built-in, and when an `open_pr` step decides.
 */
function LandingInspector({ pipeline, editor }: { pipeline: KanbanPipelineView; editor: PipelineEditorValue }): ReactElement | null {
  const view = landingView(pipeline);
  if (view.kind === 'none') return null;
  const editing = !editor.readOnly && view.kind === 'set';
  const choice = view.kind === 'set' ? landingChoice(view) : null;
  const set = (next: LandingChoice) =>
    editor.edit({ name: pipeline.name, steps: pipeline.steps, landing: landingOf(next) ?? null });
  const hint = view.kind === 'pull_request' ? t('kanbanPipelines.landing.hint.pullRequest')
    : pipeline.builtin ? t('kanbanPipelines.landing.hint.builtin')
      : view.where === 'job' ? t('kanbanPipelines.landing.hint.job') : null;
  return (
    <aside data-pipeline-inspector="landing" data-landing-panel={choice ?? view.kind}
      aria-label={t('kanbanPipelines.landing.title')}
      className="timon-island flex w-full flex-none flex-col gap-4 p-3 pane-wide:w-80 pane-wide:overflow-y-auto pane-wide:p-4">
      <fieldset disabled={editor.saving} className="contents">
        <header className="flex flex-col">
          <span className="text-[14px] font-semibold">{t('kanbanPipelines.landing.title')}</span>
          <span className="text-[11.5px] text-muted-foreground">
            {t('kanbanPipelines.landing.subtitle')}
            {!editing && <>{' · '}{t('kanbanPipelines.readOnly')}</>}
          </span>
        </header>
        <IssueLines issues={landingIssues(editor.issues)} />
        <Section title={t('kanbanPipelines.landing.choiceLabel')}>
          {choice && editing ? <LandingChoices value={choice} onChange={set} /> : (
            <>
              <Row>{choice ? t(`kanbanPipelines.landing.choice.${choice}`) : t('kanbanPipelines.landing.pullRequest')}</Row>
              {choice && <p className="m-0 text-[11.5px] text-muted-foreground">{t(`kanbanPipelines.landing.explain.${choice}`)}</p>}
            </>
          )}
        </Section>
        {hint && <p data-landing-hint className="m-0 text-[11.5px] text-muted-foreground">{hint}</p>}
      </fieldset>
    </aside>
  );
}

function Legend({ pipeline }: { pipeline: KanbanPipelineView }): ReactElement | null {
  const arrows = canvasArrows(pipeline);
  const drawn = new Set(arrows.map((a) => a.kind));
  const entries = LEGEND.filter((e) => drawn.has(e.kind));
  if (!entries.length) return null;
  return (
    <span data-legend className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-muted-foreground">
      {entries.map((e) => <span key={e.kind} data-legend-kind={e.kind} className={e.tone}>{t(e.key)}</span>)}
      {arrows.some((a) => a.declared) && <span data-legend-kind="declared" className="opacity-60">{t('kanbanPipelines.legend.declared')}</span>}
    </span>
  );
}

// ─── Header and actions ──────────────────────────────────────────────────

function Banner({ tone, children, action }: { tone: 'muted' | 'danger' | 'warning'; children: ReactNode; action?: ReactNode }): ReactElement {
  return (
    <div role={tone === 'muted' ? 'note' : 'alert'} className={cn(
      'flex flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-[12.5px]',
      tone === 'danger' ? 'bg-destructive/10 text-destructive' : tone === 'warning' ? 'bg-warning/10 text-warning' : 'bg-muted/60 text-muted-foreground',
    )}>
      <span className="min-w-0 flex-1">{children}</span>
      {action}
    </div>
  );
}

function PipelineHeader({ pipeline, editor, onEmptySave }: {
  pipeline: KanbanPipelineView; editor: PipelineEditorValue;
  /** Save pressed on a pipeline with no step: the canvas says why nothing is sent. */
  onEmptySave: () => void;
}): ReactElement {
  const editing = !editor.readOnly;
  const isNew = pipeline.id === NEW_PIPELINE_ID;
  const nameIssues = editor.issues.filter((i) => i.path[0] === 'name' || i.path[0] === 'id');
  const wholeIssues = pipelineIssues(editor.issues, pipeline.steps).filter((i) => !nameIssues.includes(i));
  // The projects whose new work starts in it, as stored (the draft never says).
  const defaultFor = editor.pipelines.find((p) => p.id === pipeline.id)?.default_for ?? [];
  const remove = async () => {
    const fallsBack = defaultFor.length ? ` ${t('kanbanPipelines.projectDefault.deleteFallsBack', { count: defaultFor.length, projects: defaultFor.join(', ') })}` : '';
    const yes = await confirmAction({
      title: t('kanbanPipelines.edit.deleteTitle', { name: pipelineName(pipeline) || t('kanbanPipelines.edit.untitled') }),
      description: t(isNew ? 'kanbanPipelines.edit.deleteNewDescription' : 'kanbanPipelines.edit.deleteDescription') + fallsBack,
      confirmLabel: t('kanbanPipelines.edit.delete'),
      destructive: true,
    });
    if (yes) await editor.remove(pipeline.id);
  };
  // A pipeline never saved is cancelled, not deleted: nothing is stored yet.
  // Asked only when it already holds steps, which the person would lose.
  const cancelNew = async () => {
    if (pipeline.steps.length > 0) {
      const yes = await confirmAction({
        title: t('kanbanPipelines.edit.cancelNewTitle'),
        description: t('kanbanPipelines.edit.deleteNewDescription'),
        confirmLabel: t('kanbanPipelines.edit.cancelNewConfirm'),
      });
      if (!yes) return;
    }
    await editor.remove(pipeline.id);
  };
  // A pipeline that writes on a remote is a decision the person takes: asked
  // whenever a remote-writing step is not one the stored decision covers as
  // it is (a new one, a duplicate, one that gains or changes such a step),
  // after which the daemon records who took it.
  // A plugin step that writes remotely says so in its own words: it is not GitHub.
  const forge = pipeline.steps.some((s) => s.kind === 'open_pr');
  const confirmRemoteWrites = (): Promise<boolean> => confirmAction({
    title: t(forge ? 'kanbanPipelines.remoteWrites.confirmTitle' : 'kanbanPipelines.remoteWrites.confirmTitlePlugin'),
    description: t(forge ? 'kanbanPipelines.remoteWrites.confirmDescription' : 'kanbanPipelines.remoteWrites.confirmDescriptionPlugin'),
    confirmLabel: t('kanbanPipelines.remoteWrites.confirm'),
  });
  const save = async () => {
    if (!pipeline.steps.length) { onEmptySave(); return; }
    const stored = editor.pipelines.find((p) => p.id === pipeline.id) ?? null;
    if (needsRemoteWriteConfirmation(stored, pipeline, editor.extensions) && !(await confirmRemoteWrites())) return;
    await editor.save();
  };
  const duplicate = async () => {
    if (writesOnForge(pipeline, editor.extensions) && !(await confirmRemoteWrites())) return;
    await editor.duplicate(pipeline.id);
  };
  // A reload that could not read the list keeps the draft and says why.
  const [reloadFailed, setReloadFailed] = useState(false);
  // While it reads, `saving` holds: Reload and the fields wait, and Save does
  // not claim to be saving.
  const [reloading, setReloading] = useState(false);
  const reloadAfterConflict = async () => {
    setReloading(true);
    try {
      setReloadFailed(!(await editor.resolveConflict()));
    } finally {
      setReloading(false);
    }
  };
  return (
    // One bar over the canvas and the inspector: the name and its badges on
    // the left, the actions on the right, on one line; what the save said below.
    // Narrow, badges and actions wrap, and the list's button above already
    // names a pipeline nobody edits.
    <div data-pipeline-header className="timon-island flex flex-none flex-col gap-2 px-3 py-3 pane-wide:px-4">
      <header className="flex flex-wrap items-center gap-3 pane-wide:flex-nowrap">
        <span className="flex min-w-0 flex-auto flex-wrap items-center gap-2 pane-wide:flex-1 pane-wide:flex-nowrap">
          {editing ? (
            <Input
              data-pipeline-name
              aria-label={t('kanbanPipelines.edit.name')}
              value={pipeline.name}
              maxLength={120}
              placeholder={t('kanbanPipelines.edit.untitled')}
              disabled={editor.saving}
              onChange={(e) => editor.edit({ name: e.target.value, steps: pipeline.steps })}
              className={cn('h-8 w-full min-w-0 max-w-full text-[15px] font-semibold pane-wide:w-64', nameIssues.length && 'ring-1 ring-destructive')}
            />
          ) : (
            <h2 className="sr-only m-0 min-w-0 text-[16px] font-semibold pane-wide:not-sr-only pane-wide:truncate">{pipelineName(pipeline)}</h2>
          )}
          <Chip>{t(pipeline.builtin ? 'kanbanPipelines.badge.builtin' : 'kanbanPipelines.badge.mine')}</Chip>
          {!editing && <Chip>{t('kanbanPipelines.readOnly')}</Chip>}
          {editor.dirty && <Chip tone="accent">{t(isNew ? 'kanbanPipelines.edit.notSavedYet' : 'kanbanPipelines.edit.unsaved')}</Chip>}
        </span>
        <span className="flex flex-wrap items-center gap-1.5 pane-wide:flex-none">
          {editor.canEdit && !isNew && (
            <Button type="button" size="sm" variant={pipeline.builtin ? 'default' : 'ghost'} data-pipeline-duplicate
              disabled={editor.saving} onClick={() => void duplicate()}>
              <Copy aria-hidden />{t(pipeline.builtin ? 'kanbanPipelines.edit.duplicateToEdit' : 'kanbanPipelines.edit.duplicate')}
            </Button>
          )}
          {editing && isNew && (
            <Button type="button" size="sm" variant="ghost" data-pipeline-cancel disabled={editor.saving} onClick={() => void cancelNew()}>
              {t('kanbanPipelines.edit.cancel')}
            </Button>
          )}
          {editing && !isNew && (
            <Button type="button" size="sm" variant="ghost" data-pipeline-delete disabled={editor.saving} onClick={() => void remove()}
              className="text-destructive hover:bg-destructive/10 hover:text-destructive">
              <Trash2 aria-hidden />{t('kanbanPipelines.edit.delete')}
            </Button>
          )}
          {editing && editor.dirty && !isNew && (
            <Button type="button" size="sm" variant="ghost" data-pipeline-discard disabled={editor.saving} onClick={editor.discard}>
              {t('kanbanPipelines.edit.discard')}
            </Button>
          )}
          {editing && (
            <Button type="button" size="sm" data-pipeline-save disabled={!editor.dirty || editor.saving || editor.conflict}
              onClick={() => void save()}>
              {t(editor.saving && !reloading ? 'kanbanPipelines.edit.saving' : 'kanbanPipelines.edit.save')}
            </Button>
          )}
        </span>
      </header>
      {defaultFor.length > 0 && (
        <p data-pipeline-default-for={defaultFor.join(' ')} className="m-0 text-[12px] text-muted-foreground">
          {t('kanbanPipelines.projectDefault.defaultFor', { count: defaultFor.length, projects: defaultFor.join(', ') })}
        </p>
      )}
      {!editor.canEdit && <Banner tone="muted">{t('kanbanPipelines.edit.noRight')}</Banner>}
      {editor.canEdit && pipeline.builtin && <Banner tone="muted">{t('kanbanPipelines.edit.builtinNote')}</Banner>}
      {pipeline.remoteWrites && writesOnForge(pipeline, editor.extensions) && (
        <Banner tone="muted"><span data-pipeline-remote-writes>{t('kanbanPipelines.remoteWrites.banner', { who: remoteWritesText(pipeline.remoteWrites) })}</span></Banner>
      )}
      {editor.conflict ? (
        <Banner tone="warning" action={(
          <Button type="button" size="sm" variant="ghost" data-pipeline-reload disabled={editor.saving}
            onClick={() => void reloadAfterConflict()}>
            {t('kanbanPipelines.edit.reload')}
          </Button>
        )}>
          <span data-pipeline-conflict>{t('kanbanPipelines.edit.conflict')}</span>
          {reloadFailed && editor.writeError && <span data-pipeline-reload-error className="block">{editor.writeError}</span>}
        </Banner>
      ) : editor.issues.length > 0 ? (
        // The issues themselves are on their steps and fields: say only where to look.
        <Banner tone="danger"><span data-pipeline-refused>{t('kanbanPipelines.edit.refused', { count: editor.issues.length })}</span></Banner>
      ) : editor.writeError && (
        <Banner tone="danger"><span data-pipeline-write-error>{editor.writeError}</span></Banner>
      )}
      <IssueLines issues={[...nameIssues, ...wholeIssues]} />
    </div>
  );
}

// ─── Editor ──────────────────────────────────────────────────────────────

/**
 * The product's pipeline editor: the fallback occupant of
 * `kanban.pipeline.editor`. It shows every pipeline the account sees exactly
 * as its definition says, and lets an account holding
 * `kanban-pipelines:manage` change its own (a built-in is duplicated first).
 */
export function ProductPipelineEditor(): ReactElement | null {
  const editor = usePipelineEditor();
  // The pipeline whose save was refused for having no step; said while it still has none.
  const [emptySaved, setEmptySaved] = useState<string | null>(null);
  // The pipeline whose landing marker opened the Landing panel, for that
  // pipeline only: clicking a step, or selecting another pipeline, gives the
  // column back to the step inspector.
  const [landingOpen, setLandingOpen] = useState<string | null>(null);
  const pipelineId = editor?.selected?.id ?? null;
  const shown = !!editor?.selected && landingOpen === pipelineId && landingView(editor.selected).kind !== 'none';
  const canvasEditor = useMemo<PipelineEditorValue | null>(() => editor && {
    ...editor,
    selectedStepId: shown ? null : editor.selectedStepId,
    selectStep: (id: string) => { setLandingOpen(null); editor.selectStep(id); },
  }, [editor, shown]);
  if (!editor || !canvasEditor) return null;
  const pipeline = editor.selected;
  const markers: LandingMarkers | undefined = pipelineId
    ? { open: shown, onOpen: () => setLandingOpen(pipelineId) }
    : undefined;
  return (
    // The container `pane-wide:` measures. Narrower, the three areas no longer
    // fit side by side: they stack (list, canvas, inspector) and the editor
    // scrolls as a whole, its only scroll.
    <div className="flex min-h-0 flex-1 flex-col [container-type:inline-size]">
      <div
        data-pipeline-editor
        className="timon-island-backdrop flex min-h-0 flex-1 flex-col gap-[var(--timon-island-gap)] overflow-y-auto rounded-[var(--timon-island-radius)] p-1 pane-wide:flex-row pane-wide:overflow-hidden pane-wide:p-[var(--timon-island-gap)]"
      >
        {/* The list runs the full height; the header bar spans the canvas and
            the inspector, and the canvas starts directly with the steps. */}
        <PipelineList editor={editor} />
        <div data-pipeline-workspace className="flex min-w-0 flex-none flex-col gap-[var(--timon-island-gap)] pane-wide:min-h-0 pane-wide:flex-1">
          {pipeline && !editor.error && <PipelineHeader pipeline={pipeline} editor={editor} onEmptySave={() => setEmptySaved(pipeline.id)} />}
          <div className="flex min-w-0 flex-none flex-col gap-[var(--timon-island-gap)] pane-wide:min-h-0 pane-wide:flex-1 pane-wide:flex-row">
            <section aria-label={t('kanbanPipelines.canvas.label')} className="timon-island flex min-w-0 flex-none flex-col overflow-x-auto pane-wide:flex-1 pane-wide:overflow-auto">
              {editor.error ? (
                <p role="alert" className="m-auto p-6 text-[13px] text-destructive">{editor.error}</p>
              ) : !pipeline ? (
                <p className="m-auto p-6 text-[13px] text-muted-foreground">
                  {t(editor.loading ? 'kanbanPipelines.loading' : 'kanbanPipelines.empty')}
                </p>
              ) : (
                <>
                  <Canvas pipeline={pipeline} editor={canvasEditor} emptyRefused={emptySaved === pipeline.id} landing={markers} />
                  <div className="flex px-3 pb-3 pane-wide:px-5 pane-wide:pb-4"><Legend pipeline={pipeline} /></div>
                </>
              )}
            </section>
            {pipeline && !editor.error && (shown
              ? <LandingInspector pipeline={pipeline} editor={editor} />
              : <Inspector pipeline={pipeline} editor={canvasEditor} />)}
          </div>
        </div>
      </div>
    </div>
  );
}
