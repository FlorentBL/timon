'use client';

/**
 * Project card of the Projects view of `/agents`: a project at a glance, in
 * the language of the redesigned Agents page (a surface one step above its
 * section, rounded, no border, no shadow, a steady height).
 *
 * Top to bottom: the avatar (a ring moves while an agent of the project is in
 * a mission), the name and the last activity, the agents of the project (a
 * click opens one's conversation), then the project's state lines
 * (`project.signal`: git, the containers, a plugin's CI…), each with its own
 * gestures at the end of its row. On the right of the header, the "…" menu,
 * always there, and before it the one problem no line shows (the commands
 * the agents wait on), when there is one.
 *
 * Sober on purpose (the maintainer, 03/12/2026: "a Christmas tree"): text and pictos are
 * neutral, a problem colours its own picto only, one tint for what waits
 * (`--warning`) and red for what is broken, no coloured chip, no summary line,
 * and no health dot beside the activity: the text there stays neutral.
 *
 * A click on the card opens the project's window, through the same component
 * every other surface opens it with.
 *
 * The list layout (`layout="row"`) shows the same reading on one compact line.
 * Same state, same gestures: only the arrangement changes.
 */

import { useState, type MouseEvent, type ReactElement } from 'react';
import { toast } from 'sonner';
import {
  Archive,
  CircleAlert,
  Eye,
  EyeOff,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  SquareTerminal,
} from 'lucide-react';
import { ChatLink } from '@/components/chat/chat-link';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AgentAvatar, agentIdentity, isHttpUrl, showsMascot } from '@/components/agent-avatar';
import { ProjectEditDialog } from '@/components/project-edit-dialog';
import { ProjectSignalSlot } from '@/components/project-signal/project-signal';
import { useReportedProblems, type ProjectProblem } from '@/components/project-signal/problems';
import { ATTENTION_TEXT, BROKEN_TEXT, GestureLink, Tip } from '@/components/project-signal/signal-line';
import { cn } from '@/lib/utils';
import { t } from '@/lib/i18n';
import { chatHref } from '@/lib/chat-island-params';
import { autoColor } from '@/lib/project-visual';
import { STATE_VISUALS, type ActiveState } from '@/lib/agent-state';
import { openTerminalWindow } from '@/lib/terminal-web';
import { agentLabel } from '@/lib/agent-label';
import { resolveRole } from '@/lib/roles';
import { isArchivedProject } from './project-status';
import { lastSeenLabel, type Agent, type Project } from './types';
import { cardPrimary, commandsProblem, HOST_SOURCE, readProject } from './project-health';
import { ProjectDisc } from './project-disc';

/** Whether the card shows the project's state lines; the view's switch flips it for every card. */
export type ProjectCardSignals = 'shown' | 'hidden';

export type ProjectCardProps = {
  project: Project;
  main: Agent | null;
  secondaries: Agent[];
  /** Live state by agent name (thinking / needs_action / done). */
  stateByAgent: Map<string, ActiveState>;
  /** Hidden project, shown only because "show hidden" is on. */
  hidden: boolean;
  onToggleHidden: () => void;
  /** The record was written or deleted: the parent reloads its list. */
  onEdited: () => void;
  /** Commands its agents asked the user to decide, still waiting. */
  pendingCommands?: number;
  /** Agents with a running mission on the project (`/api/projects/activity`). */
  inMission?: readonly string[];
  /** Last known activity, epoch ms; null or absent when none is known. */
  lastActivity?: number | null;
  /** `row`: one compact line of the list layout. */
  layout?: 'card' | 'row';
  /** `hidden`: logo, name, activity, agents and the "…" menu only. */
  signals?: ProjectCardSignals;
};

/** Beyond this many faces, the rest is a "+N". */
export const AGENT_STRIP_MAX = 6;

/**
 * One coloured mark per card: the lines' pictos keep their tint only for the
 * worst of them, the first broken line, else the first waiting one. Every
 * line still says its problem in words.
 */
const ONE_MARK = cn(
  '[&:has(>[data-tone=broken])>[data-tone=attention]_[data-line-picto]]:text-muted-foreground',
  '[&>[data-tone=broken]~[data-tone=broken]_[data-line-picto]]:text-muted-foreground',
  '[&>[data-tone=attention]~[data-tone=attention]_[data-line-picto]]:text-muted-foreground',
);

/**
 * The card's surface, one step above its section, and one more on hover
 * (`--timon-step-*`, globals.css): page, section, card and hovered card go
 * one way in both themes. Opaque, so a hovered or dragged card never lets the
 * section through. A hidden project shown again sits flat on its section:
 * set aside, not faded out.
 */
function cardSurface(hidden: boolean): string {
  return hidden
    ? 'bg-[var(--timon-step-1)] hover:bg-[var(--timon-step-2)]'
    : 'bg-[var(--timon-step-2)] hover:bg-[var(--timon-step-3)]';
}

const ICON_BUTTON = 'inline-flex size-8 shrink-0 items-center justify-center rounded-md outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring';

/**
 * An agent's face in the strip: its own picture, mascot or emoji when it has
 * one; otherwise its role's picto on a neutral disc. Six discs of the
 * project's colour, each with the same letter, said nothing and lit the card.
 */
function AgentFace({ agent, color }: { agent: Agent; color: string }): ReactElement {
  const identity = agentIdentity(agent, { color });
  if (isHttpUrl(identity.iconUrl) || showsMascot(identity) || agent.emoji?.trim()) {
    return <AgentAvatar identity={identity} size="sm" roleBadge={false} live={false} />;
  }
  const Icon = resolveRole(agent.role)?.icon ?? null;
  return (
    <span className="grid size-6 place-items-center rounded-[var(--avatar-radius)] bg-foreground/[0.07] text-[10px] font-semibold text-muted-foreground">
      {Icon ? <Icon aria-hidden className="size-3.5" /> : identity.fallback}
    </span>
  );
}

/**
 * The agents of the project, in the order of their role, the orchestrator
 * first. A face opens the agent's conversation, the same link as every other
 * "open the chat" of the app, and never the project's window.
 */
export function AgentStrip({ agents, color }: { agents: readonly Agent[]; color: string }): ReactElement | null {
  if (agents.length === 0) return null;
  const shown = agents.slice(0, AGENT_STRIP_MAX);
  const rest = agents.slice(AGENT_STRIP_MAX);
  return (
    <ul data-project-agents="" className="flex min-w-0 items-center gap-1">
      {shown.map((agent) => {
        const label = agentLabel(agent);
        const role = agent.role?.trim() || null;
        const tip = role ? t('agentsGrid.card.agentTip', { name: label, role }) : label;
        return (
          <li key={agent.name} className="shrink-0">
            <Tip text={tip}>
              <ChatLink
                href={chatHref(agent.name)}
                aria-label={t('agentsGrid.openAgent', { name: label })}
                data-project-agent={agent.name}
                draggable={false}
                className="block rounded-[var(--avatar-radius)] outline-none transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring"
              >
                <AgentFace agent={agent} color={color} />
              </ChatLink>
            </Tip>
          </li>
        );
      })}
      {rest.length > 0 && (
        <li className="shrink-0">
          <Tip text={rest.map(agentLabel).join(', ')}>
            <span
              tabIndex={0}
              aria-label={t('agentsGrid.card.moreAgents', { count: rest.length })}
              className="grid h-6 min-w-6 place-items-center rounded-[var(--avatar-radius)] bg-foreground/[0.06] px-1 text-[10.5px] font-medium tabular-nums text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              +{rest.length}
            </span>
          </Tip>
        </li>
      )}
    </ul>
  );
}

/**
 * The card's one main action, a problem no line shows. Its picto takes the
 * problem's tint unless `quiet` (a line already holds the card's coloured
 * mark); its button stays neutral. A page outside the app opens in a new tab
 * (`GestureLink`); a refused gesture keeps its tooltip, which says why.
 */
export function CardPrimaryAction({ problem, busy, onRun, quiet = false }: {
  problem: ProjectProblem;
  busy: boolean;
  onRun: (run: () => unknown) => void;
  quiet?: boolean;
}): ReactElement | null {
  const action = problem.action;
  if (!action) return null;
  const refusal = action.refusal ?? null;
  const className = cn(
    ICON_BUTTON,
    '[&_svg]:size-4 hover:bg-foreground/[0.06]',
    quiet ? 'text-foreground/80' : problem.tone === 'broken' ? BROKEN_TEXT : ATTENTION_TEXT,
    (busy || refusal !== null) && 'cursor-not-allowed opacity-40 hover:bg-transparent',
  );
  const picto = busy ? <Loader2 aria-hidden className="animate-spin" /> : problem.icon ?? <CircleAlert aria-hidden />;
  if (action.href && !action.run) {
    return (
      <Tip text={action.label}>
        <GestureLink href={action.href} aria-label={action.label} data-project-primary={problem.key} className={className}>
          {picto}
        </GestureLink>
      </Tip>
    );
  }
  if (!action.run) return null;
  const run = action.run;
  return (
    <Tip text={refusal ?? action.label}>
      <button
        type="button"
        // `aria-disabled` rather than `disabled`: a disabled button gets no pointer events, so its tooltip would never show.
        aria-disabled={busy || refusal !== null || undefined}
        onClick={() => { if (!busy && refusal === null) onRun(run); }}
        aria-label={refusal ? `${action.label} — ${refusal}` : action.label}
        data-project-primary={problem.key}
        className={className}
      >
        {picto}
      </button>
    </Tip>
  );
}

export function ProjectCard({
  project,
  main,
  secondaries,
  stateByAgent,
  hidden,
  onToggleHidden,
  onEdited,
  pendingCommands = 0,
  inMission = [],
  lastActivity = null,
  layout = 'card',
  signals = 'shown',
}: ProjectCardProps) {
  const [busy, setBusy] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const reported = useReportedProblems(project.slug);
  // The card renders again with every poll of its signals: "active … ago" follows.
  const now = Date.now();

  const name = project.name || project.slug;
  const color = project.color || autoColor(name);
  // The commands are decided in the conversation of the agent that asked: the orchestrator's leads there.
  const commands = commandsProblem(pendingCommands, {
    icon: <SquareTerminal aria-hidden />,
    action: main
      ? { label: t('agentsGrid.card.decideCommands', { name: agentLabel(main) }), href: chatHref(main.name) }
      : { label: t('agentsGrid.card.decideCommandsHere'), run: () => setEditOpen(true) },
  });
  const reading = readProject({ reported, own: [commands], lastActivity, now });
  const shown = signals === 'shown';
  const primary = shown ? cardPrimary(reading) : null;
  const agents = main ? [main, ...secondaries] : secondaries;
  // A line in trouble holds the card's one coloured mark; the main action then stays neutral.
  const lineMarked = shown && reading.problems.some((p) => p.source !== HOST_SOURCE);

  // The ring says someone works: a running mission, or a live state on one of its agents.
  const liveStates = agents
    .map((a) => stateByAgent.get(a.name))
    .filter((s): s is ActiveState => s === 'thinking' || s === 'needs_action');
  const ringState: ActiveState | null = liveStates.includes('needs_action')
    ? 'needs_action'
    : liveStates.length > 0 || inMission.length > 0 ? 'thinking' : null;

  function fail(message: string) {
    toast.error(message);
  }

  function openTerminal() {
    if (!project.cwd) return;
    if (!openTerminalWindow({ scope: { kind: 'project', slug: project.slug }, cwd: project.cwd })) {
      fail(t('agentsGrid.card.terminalRefused'));
    }
  }

  /** Runs the main action; its line toasts its own failures, a rejection left over is said here. */
  async function runPrimary(run: () => unknown) {
    setBusy(true);
    try {
      await run();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // A click anywhere on the card opens the project, except on its own controls
  // and in what it portals (menu, dialogs): React bubbles those through here too.
  function onCardClick(event: MouseEvent<HTMLElement>) {
    const target = event.target as HTMLElement;
    if (!event.currentTarget.contains(target)) return;
    if (target.closest('a, button, [role="menuitem"], input, textarea')) return;
    setEditOpen(true);
  }

  const row = layout === 'row';
  const lastSeen = lastSeenLabel(lastActivity, now);

  const avatar = (
    <ProjectDisc project={project} color={color} small={row}>
      {ringState && (
        <span
          data-project-ring={ringState}
          className="pointer-events-none absolute inset-[-4px] animate-[ping_1.7s_ease-out_infinite] rounded-full opacity-70 motion-reduce:animate-none"
          style={{ border: `1.5px solid ${STATE_VISUALS[ringState].colorVar}` }}
        />
      )}
    </ProjectDisc>
  );

  const identity = (
    <div className={cn('flex min-w-0 flex-col gap-0.5', row ? 'flex-1 md:w-56 md:flex-none' : 'flex-1')}>
      <button
        type="button"
        onClick={() => setEditOpen(true)}
        aria-label={t('agentsGrid.card.open', { name })}
        className="flex min-w-0 items-center gap-1.5 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className={cn('truncate font-semibold leading-tight tracking-tight', row ? 'text-[13px]' : 'text-[14px]')}>{name}</span>
        {isArchivedProject(project) && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium leading-none text-muted-foreground" data-project-archived="">
            <Archive aria-hidden className="size-3" />{t('agentsGrid.card.archived')}
          </span>
        )}
        {hidden && <EyeOff aria-label={t('agentsGrid.card.hidden')} className="size-3.5 shrink-0 text-muted-foreground" />}
      </button>
      <span className="truncate text-[11.5px] tabular-nums text-muted-foreground">
        {lastSeen}
        {inMission.length > 0 && <> · {t('agentsGrid.card.atWork', { count: inMission.length })}</>}
      </span>
    </div>
  );

  const actionsLabel = t('agentsGrid.card.actions', { name });
  const actions = (
    <div className={cn('flex shrink-0 items-center', row ? '-mr-1' : '-mr-1 -mt-1')}>
      {primary && <CardPrimaryAction problem={primary} busy={busy} quiet={lineMarked} onRun={(run) => void runPrimary(run)} />}

      {/* Always painted: a menu that appeared on hover pushed the button beside it. */}
      <DropdownMenu modal={false}>
        <Tip text={actionsLabel}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={actionsLabel}
              className={cn(ICON_BUTTON, 'text-muted-foreground/70 hover:bg-foreground/[0.06] hover:text-foreground data-[state=open]:text-foreground')}
            >
              <MoreHorizontal aria-hidden className="size-4" />
            </button>
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent align="end" className="min-w-52">
          {main && (
            <DropdownMenuItem asChild>
              <ChatLink href={chatHref(main.name)}>
                <MessageSquare aria-hidden />{t('agentsGrid.openAgent', { name: agentLabel(main) })}
              </ChatLink>
            </DropdownMenuItem>
          )}
          {project.cwd && (
            <DropdownMenuItem onSelect={openTerminal}>
              <SquareTerminal aria-hidden />{t('agentsGrid.card.openTerminal')}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={onToggleHidden}>
            {hidden ? <Eye aria-hidden /> : <EyeOff aria-hidden />}
            {hidden ? t('agentsGrid.showProject') : t('agentsGrid.hideProject')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setEditOpen(true)}>
            <Pencil aria-hidden />{t('agentsGrid.card.edit')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  // The project's state lines, each with its gestures; nothing while no line has something to say.
  const lines = shown ? (
    <ProjectSignalSlot
      project={project.slug}
      mode="card"
      asleep={reading.asleep}
      className={cn(ONE_MARK, row && 'hidden w-60 shrink-0 sm:flex')}
    />
  ) : null;

  const dialogs = editOpen ? (
    <ProjectEditDialog slug={project.slug} onSaved={onEdited} onClose={() => setEditOpen(false)} />
  ) : null;

  if (row) {
    return (
      <TooltipProvider delayDuration={300} skipDelayDuration={300}>
        <article
          data-agents-context-local
          data-project-card={project.slug}
          data-project-layout="row"
          data-project-signals-shown={signals}
          onClick={onCardClick}
          className={cn(
            'group relative flex min-h-14 min-w-0 cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-card-foreground transition-colors', cardSurface(hidden),
          )}
        >
          {avatar}
          {identity}
          <div className="hidden min-w-0 flex-1 md:flex">
            <AgentStrip agents={agents} color={color} />
          </div>
          {lines}
          {actions}
          {dialogs}
        </article>
      </TooltipProvider>
    );
  }

  return (
    <TooltipProvider delayDuration={300} skipDelayDuration={300}>
      <article
        data-agents-context-local
        data-project-card={project.slug}
        data-project-signals-shown={signals}
        onClick={onCardClick}
        className={cn(
          'group relative flex min-w-0 cursor-pointer flex-col gap-2.5 rounded-xl p-3.5 text-card-foreground transition-colors', cardSurface(hidden),
          shown && 'min-h-[9.5rem]',
        )}
      >
        <div className="flex items-start gap-3">
          {avatar}
          {identity}
          {actions}
        </div>

        <AgentStrip agents={agents} color={color} />

        {lines}

        {dialogs}
      </article>
    </TooltipProvider>
  );
}
