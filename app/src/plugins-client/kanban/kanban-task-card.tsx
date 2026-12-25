'use client';

import { Clock, GitMerge, Hourglass, Network, Paperclip, ShieldAlert, Square, SquareArrowOutUpRight, UserRound } from 'lucide-react';
import { useContext, type ReactNode } from 'react';
import { ClampedText } from '@/components/clamped-text';
import { formatDateTime } from '@/lib/intl';
import { BoardCard } from '@/components/board-card';
import { ChatLink } from '@/components/chat/chat-link';
import { RoleBadge } from '@/components/role-badge';
import { StatusLabel } from '@/components/task-form/task-form-parts';
import { ActiveAgentAvatar, AgentAvatar, type AgentIdentity } from '@/components/agent-avatar';
import { daemonMessageText } from '@/lib/api-error';
import { chatHref } from '@/lib/chat-island-params';
import { t as i18n } from '@/lib/i18n';
import { interruptionLabel } from '@/lib/interruption-labels';
import {
  blockedForLine,
  dispatchWaitLine,
  formatRunningFor,
  formatScheduled,
  parseDeps,
  pendingPermissionLine,
  priorityTone,
  unblocksCount,
  waitingOnCount,
  type PriorityTone,
} from '@/lib/kanban-card';
import { waitsForPerson } from '@/lib/kanban-columns';
import { canMarkMerged } from '@/lib/mark-merged';
import { approvalPill } from '@/lib/task-approval';
import { effectiveProgress } from '@/lib/project-todo-tags';
import { hasSeriesGraph } from '@/lib/series-graph';
import { taskRunAgent } from '@/lib/task-runner';
import { useAgentLabels } from '@/lib/agent-label';
import { cn } from '@/lib/utils';
import type { CatalogTarget } from '@/components/model-picker';
import { AnswerStepContext, NeedsYouCard } from './needs-you-card';
import { MetaBadge, ProgressBadge, UrgencyBadge } from './project-todo-tag-chips';
import type { ProjectTodo } from './project-todo-types';
import { TaskLinksBadge } from './task-links-badge';
import { TaskParamsBadge } from './task-params-badge';
import { TaskRunnerBadge } from './task-runner-badge';
import type { Task } from './kanban-task';

const PRIORITY_CLASS: Record<PriorityTone, string> = {
  low: 'text-muted-foreground/70',
  normal: 'text-muted-foreground',
  high: 'rounded bg-warning/10 px-1.5 font-semibold text-warning',
  urgent: 'rounded bg-destructive/10 px-1.5 font-semibold text-destructive',
};

const ICON_BUTTON = 'grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** A free text of the card: three lines at most until it is unfolded. */
function CardText({ text, resetKey, className, children }: {
  text: string;
  resetKey?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <ClampedText
      text={text}
      resetKey={resetKey}
      clampClass="line-clamp-3"
      // About three lines of a board column, for when nothing can be measured.
      likelyOverflows={text.split('\n').length > 3 || text.length > 135}
      className={cn('whitespace-pre-wrap break-words', className)}
      expandedClassName="max-h-48 overflow-y-auto"
    >
      {children}
    </ClampedText>
  );
}

/**
 * One task of the board, laid out on `BoardCard` like an idea of the TO DO
 * column (TODO #837): the agent as identity, `P<n>` in the corner, the type,
 * the status, the runner and the linked idea as badges, what asks for attention as context, dates and
 * counts as meta. The page owns the data and the actions; the card lays them out.
 */
export function KanbanTaskCard({
  task: t, byId, now, agent, agentRole, todo, needsAction, dragging, modelTarget,
  onOpen, onStop, onMarkMerged, onOpenGraph, onSaved, onDragStart, onDragEnd,
}: {
  task: Task;
  /** The whole board, unfiltered: a filter must not change what a task waits on. */
  byId: ReadonlyMap<string, Task>;
  now: number;
  agent: AgentIdentity;
  /** The role written on the agent's sheet, as its label; null when it has none. */
  agentRole: string | null;
  todo: ProjectTodo | null;
  needsAction: boolean;
  dragging: boolean;
  modelTarget: CatalogTarget;
  onOpen: () => void;
  /** Stops the running mission; the board asks before it does. */
  onStop: () => void;
  onMarkMerged: () => void;
  onOpenGraph: (focusId: string | null) => void;
  onSaved: () => Promise<void> | void;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const labelOf = useAgentLabels();
  const answerStep = useContext(AnswerStepContext);
  // Stopped until a person answers: the board lists it apart, with its own tile.
  if (waitsForPerson(t)) {
    const person = t.awaiting_person ?? null;
    const approval = t.awaiting_approval ?? null;
    const canAnswer = approval ? approval.can_resolve : !!person?.can_answer;
    return (
      <NeedsYouCard
        data-task-card={t.id}
        data-awaiting-person={person?.id}
        data-awaiting-approval={approval?.id}
        title={(approval?.root_title ?? person?.root_title) || t.title}
        step={approval?.step_id ?? person?.step_id ?? ''}
        who={approval ? approvalPill(approval)
          : i18n(person?.can_answer ? 'kanbanPipelines.boardCard.personYours' : 'kanbanPipelines.boardCard.personOther')}
        deadlineAt={approval ? null : person?.deadline_at ?? null}
        onOpen={onOpen}
        // An approval is decided from the task's window, which opens on it.
        onAnswer={!canAnswer ? null : !approval && person && answerStep ? () => answerStep(person.id) : onOpen}
      />
    );
  }
  const running = t.status === 'IN_PROGRESS';
  const deps = parseDeps(t.deps);
  const waits = waitingOnCount(deps, byId);
  const dependents = t.dependents ?? [];
  const unblocks = unblocksCount(dependents, byId);
  const chain = dependents.filter((l) => l.kind === 'chain').length;
  const attachments = t.attachment_count ?? 0;
  const tone = priorityTone(t.priority);
  const subtitle = [
    agentRole,
    running && t.started_at ? formatRunningFor(t.started_at, now) : null,
  ].filter(Boolean).join(' · ');
  const scheduled = t.scheduled_at ? formatScheduled(t.scheduled_at) : null;
  // The mission is reached from its button; a click anywhere else opens the task.
  const showsMission = !!t.mission_id && (running || t.status === 'DONE' || t.status === 'BLOCKED');

  // The daemon's summary says what the mission waits on and for how long; the
  // agent state alone only knows that it waits.
  const waiting = running && t.pending_permission ? pendingPermissionLine(t.pending_permission, now) : null;
  // A ready task the machine holds says so: a held queue is not a stalled one.
  const held = t.status === 'PENDING' && t.dispatch_wait ? dispatchWaitLine(t.dispatch_wait, now) : null;

  const identity = (
    <>
      {running ? (
        <ActiveAgentAvatar
          identity={agent}
          state={needsAction || waiting ? 'needs_action' : 'thinking'}
          label={i18n('kanbanPage.card.running')}
        />
      ) : (
        <AgentAvatar identity={agent} />
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] font-semibold">{labelOf(taskRunAgent(t))}</span>
        {subtitle && <span className="truncate text-[12px] tabular-nums text-muted-foreground">{subtitle}</span>}
      </span>
      <TaskParamsBadge task={t} onSaved={onSaved} target={modelTarget} />
    </>
  );

  // The status repeats the column on purpose: the tile reads the same once a
  // plugin or a filter shows it elsewhere.
  const badges = (
    <>
      {t.type && <RoleBadge role={t.type} size="sm" uppercase={false} />}
      <span data-task-status={t.status} className="text-[11px] text-muted-foreground">
        <StatusLabel status={t.status} />
      </span>
      {t.run_by && <TaskRunnerBadge named={t.agent_name} runBy={t.run_by} />}
      {todo && (
        <>
          <MetaBadge title={i18n('kanbanPage.card.todoLink')}>#{todo.id}</MetaBadge>
          {todo.urgency && <UrgencyBadge value={todo.urgency} />}
          {effectiveProgress(todo.progress) !== 'todo' && <ProgressBadge value={effectiveProgress(todo.progress)} />}
        </>
      )}
    </>
  );

  const interrupted = t.interrupted_reason ? interruptionLabel(t.interrupted_reason) : null;
  const blocked = t.blocked_reason ? daemonMessageText(t.blocked_reason_code, t.blocked_reason) : null;
  const validation = running && needsAction && !waiting;
  // Only a step that is not queued is left here: a waiting one has its own tile.
  const person = t.awaiting_person ?? null;
  const context = (waiting || held || validation || person || t.interrupted_reason || t.blocked_reason) ? (
    <>
      {person && (
        // A person's step: no agent picks it up; its assignee answers its form
        // from the task, which the card opens.
        <button
          type="button"
          data-awaiting-person={person.id}
          data-can-answer={person.can_answer ? 'true' : undefined}
          onClick={(e) => { e.stopPropagation(); onOpen(); }}
          className={cn(
            'flex min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-left text-[11px] font-semibold',
            person.can_answer ? 'bg-warning/10 text-warning hover:bg-warning/20' : 'bg-muted text-muted-foreground hover:bg-muted/80',
          )}
        >
          <UserRound className="size-3.5 flex-none" aria-hidden />
          <span className="min-w-0 truncate">
            {person.can_answer ? i18n('kanbanPipelines.boardCard.personYours') : i18n('kanbanPipelines.boardCard.personOther')}
            {person.deadline_at !== null && (
              <span className="font-normal">
                {' · '}{i18n('kanbanPipelines.boardCard.personDeadline', { date: formatDateTime(person.deadline_at, { dateStyle: 'short', timeStyle: 'short' }) })}
              </span>
            )}
          </span>
        </button>
      )}
      {held && (
        <div
          data-dispatch-wait={t.dispatch_wait?.code}
          title={held.title}
          className="flex min-w-0 items-start gap-1 rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground"
        >
          <Hourglass className="mt-px size-3.5 flex-none" aria-hidden />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5 tabular-nums">
            <CardText text={held.title} resetKey={t.dispatch_wait?.code}>
              <span className="font-medium text-foreground">{held.label}</span>
              <span className="whitespace-nowrap"> · {held.since}</span>
            </CardText>
          </div>
        </div>
      )}
      {waiting && (
        <div
          data-pending-permission={t.pending_permission?.tool_name}
          title={waiting.title}
          className="flex min-w-0 items-start gap-1 rounded-md bg-warning/10 px-1.5 py-0.5 text-[11px] text-warning"
        >
          <ShieldAlert className="mt-px size-3.5 flex-none animate-pulse" aria-hidden />
          {/* Wraps rather than truncates: in a narrow column the tool name is the point. */}
          <div className="flex min-w-0 flex-1 flex-col gap-0.5 tabular-nums">
            <CardText text={waiting.title} resetKey={t.pending_permission?.tool_name}>
              <span className="font-semibold">{waiting.label}</span>
              {waiting.deadline && <span className="whitespace-nowrap text-muted-foreground"> · {waiting.deadline}</span>}
            </CardText>
          </div>
        </div>
      )}
      {validation && (
        <div className="flex animate-pulse items-center gap-1 rounded-md bg-warning/10 px-1.5 py-0.5 text-[11px] font-semibold text-warning">
          <span aria-hidden>⚠</span>
          <span>{i18n('kanbanPage.validationRequired')}</span>
        </div>
      )}
      {interrupted && (
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-warning">
          <span className="rounded bg-warning/15 px-1.5 py-0.5 text-[10px] uppercase tabular-nums">{t.interrupted_reason}</span>
          {/* Goes under a long code rather than be squeezed beside it, and folded for no reason. */}
          <div className="flex min-w-0 flex-1 basis-40 flex-col gap-0.5">
            <CardText text={interrupted} className="text-muted-foreground" />
          </div>
        </div>
      )}
      {blocked && (
        <div data-blocked-reason="" className="flex flex-col gap-1 rounded bg-destructive/10 px-2 py-1 text-[11.5px] text-destructive">
          {/* The padding stays on the wrapper: a clamped box paints its next line into its own. */}
          <CardText text={blocked} />
        </div>
      )}
    </>
  ) : null;

  // Only a stuck task says how long it has been so: the other columns read as before.
  const blockedFor = blockedForLine(t, now);
  const meta = (blockedFor || scheduled || waits > 0 || unblocks > 0 || attachments > 0) ? (
    <>
      {blockedFor && <span data-blocked-for="" className="whitespace-nowrap tabular-nums">{blockedFor}</span>}
      {scheduled && (
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <Clock className="size-3.5 flex-none text-primary" aria-hidden />
          <span>{i18n('kanbanPage.card.scheduled')}</span>
          <span className="font-medium text-foreground">{scheduled.date} · {scheduled.time}</span>
        </span>
      )}
      {waits > 0 && (
        <TaskLinksBadge
          tone="plain"
          label={i18n('kanbanPage.card.waits', { count: waits })}
          header={i18n('kanbanPage.depsTitle')}
          links={deps.map((id) => ({ id }))}
          byId={byId}
        />
      )}
      {unblocks > 0 && (
        <TaskLinksBadge
          tone={chain > 0 ? 'chain' : 'plain'}
          label={i18n('kanbanPage.card.unblocks', { count: unblocks })}
          header={i18n('kanbanPage.dependentsTitle')}
          links={dependents}
          byId={byId}
        />
      )}
      {attachments > 0 && (
        <span
          className="inline-flex items-center gap-1"
          title={i18n('kanbanPage.card.attachments', { count: attachments })}
          aria-label={i18n('kanbanPage.card.attachments', { count: attachments })}
        >
          <Paperclip className="size-3.5" aria-hidden />
          {attachments}
        </span>
      )}
    </>
  ) : null;

  // No graph on an isolated task: there is nothing to show.
  const graph = !!t.series_id && hasSeriesGraph(t);
  const merge = t.status === 'DONE' && canMarkMerged(t);
  const stoppable = running && !!t.mission_id;
  const actions = (graph || merge || showsMission || stoppable) ? (
    <>
      {graph && (
        <button
          type="button"
          title={i18n('seriesGraph.openGraph')}
          aria-label={i18n('seriesGraph.openGraph')}
          onClick={() => onOpenGraph(t.id)}
          className={ICON_BUTTON}
        >
          <Network className="size-3.5" aria-hidden />
        </button>
      )}
      {merge && (
        <button
          type="button"
          title={i18n('taskForm.markMerged.title')}
          aria-label={i18n('taskForm.markMerged.cardAction')}
          onClick={onMarkMerged}
          className={ICON_BUTTON}
        >
          <GitMerge className="size-3.5" aria-hidden />
        </button>
      )}
      {showsMission && t.mission_id && (
        <ChatLink
          href={chatHref(taskRunAgent(t), t.mission_id)}
          title={i18n('kanbanPage.card.openMission')}
          aria-label={i18n('kanbanPage.card.openMission')}
          className={ICON_BUTTON}
        >
          <SquareArrowOutUpRight className="size-3.5" aria-hidden />
        </ChatLink>
      )}
      {stoppable && (
        <button
          type="button"
          title={i18n('kanbanPage.card.stop')}
          aria-label={i18n('kanbanPage.card.stop')}
          onClick={onStop}
          className={cn(ICON_BUTTON, 'text-destructive hover:bg-destructive/10 hover:text-destructive')}
        >
          <Square className="size-3 fill-current" aria-hidden />
        </button>
      )}
    </>
  ) : null;

  return (
    <BoardCard
      data-task-card={t.id}
      draggable={!running}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onOpen={onOpen}
      tone={running ? 'running' : t.status === 'BLOCKED' ? 'blocked' : 'default'}
      dragging={dragging}
      className={cn((t.status === 'PENDING' || t.status === 'BLOCKED') && 'active:cursor-grabbing')}
      identity={identity}
      corner={(
        <span
          className={cn('text-[11.5px] tabular-nums', PRIORITY_CLASS[tone])}
          title={i18n('kanbanPage.card.priority', { priority: t.priority })}
        >
          P{t.priority}
        </span>
      )}
      title={<span data-card-title="">{t.title}</span>}
      badges={badges}
      context={context}
      meta={meta}
      actions={actions}
    />
  );
}
