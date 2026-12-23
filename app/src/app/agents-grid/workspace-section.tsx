'use client';

/**
 * A workspace's section in the Projects view of /agents: its header (what the
 * Workspaces view's card used to show), its projects as cards, its sleeping
 * projects folded into chips, and a drop zone that moves a dragged project
 * into it. The caret at the end of the header folds the whole section to its
 * header, and a click anywhere else on the header does the same with the
 * mouse (`sectionFolded` in `project-sections.ts` decides): a resting
 * workspace, all its projects asleep, comes folded and dimmed at the end of
 * the page, and shows its projects as cards once unfolded.
 *
 * In the list layout a section shows every project as a row, the sleeping ones
 * included: a list is read top to bottom, there is nothing to fold.
 *
 * A section is a light block one step above the page, rounded, with no
 * border; its cards and chips stand one step above it, their hover one more:
 * every level goes the same way, lighter in dark, a deeper warm grey in light.
 */
import { useId, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react';
import { Archive, ChevronDown, ChevronUp, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { AgentAvatar, agentIdentity } from '@/components/agent-avatar';
import { defaultLookFor } from '@/components/mascot/agent-look';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { accentVars } from '@/lib/accent-color';
import { agentLabel } from '@/lib/agent-label';
import { t } from '@/lib/i18n';
import { autoColor, isIconUrl } from '@/lib/project-visual';
import { cn } from '@/lib/utils';
import type { PoleRecord } from '@/app/agents/agents-client';
import { WorkspaceMenuSlot } from '@/app/agents/workspace-menu';
import { WorkspaceLogo } from '@/components/workspace-logo';
import type { ProjectSection, SectionMember } from './project-sections';
import type { Agent, Project } from './types';

/** The type a dragged project carries: only this view's sections accept it. */
export const PROJECT_DRAG_TYPE = 'application/x-timon-project';

export type SectionGroup = SectionMember & {
  project: Project;
  main: Agent | null;
  secondaries: Agent[];
};

/** What the header counts, worked out by the view from the live states. */
export type SectionStats = {
  agents: number;
  working: number;
  lead: Agent | null;
  /** Missions started per day over the last seven days, oldest first; empty when the daemon gives none. */
  missionsPerDay: number[];
};

/** Whether a drag carries a project card of this view. */
export function draggedProject(event: DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes(PROJECT_DRAG_TYPE);
}

/** Starts dragging a project: its slug is all a section needs to move it. */
export function startProjectDrag(event: DragEvent, slug: string): void {
  event.dataTransfer.setData(PROJECT_DRAG_TYPE, slug);
  event.dataTransfer.setData('text/plain', slug);
  event.dataTransfer.effectAllowed = 'move';
}

/** The seven days as a small line: enough to see a workspace wake up or go quiet. */
function MissionCurve({ perDay }: { perDay: number[] }) {
  if (perDay.length < 2) return null;
  const total = perDay.reduce((sum, n) => sum + n, 0);
  const max = Math.max(1, ...perDay);
  const w = 56;
  const h = 18;
  const step = w / (perDay.length - 1);
  const y = (n: number) => h - 2 - (n / max) * (h - 4);
  const points = perDay.map((n, i) => `${(i * step).toFixed(1)},${y(n).toFixed(1)}`).join(' ');
  const label = t('projectSections.curve', { count: total });
  return (
    <svg role="img" aria-label={label} width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="shrink-0 overflow-visible text-muted-foreground">
      <title>{label}</title>
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={w} cy={y(perDay[perDay.length - 1] ?? 0)} r={2} fill="currentColor" />
    </svg>
  );
}

/** A project's small round face, for its chip: its logo, else its initials in its colour. */
function MiniProjectFace({ project }: { project: Project }) {
  const color = project.color || autoColor(project.name || project.slug);
  return (
    <span
      aria-hidden
      style={accentVars(color)}
      className="grid size-6 shrink-0 place-items-center overflow-hidden rounded-full bg-[var(--accent-soft)] text-[10px] font-semibold uppercase text-[var(--accent)] dark:bg-[var(--accent-soft-dark)] dark:text-[var(--accent-dark)]"
    >
      {isIconUrl(project.icon)
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={project.icon as string} alt="" className="size-full object-cover" />
        : project.icon
          ? <span className="text-[13px] leading-none">{project.icon}</span>
          : (project.name || project.slug).slice(0, 2)}
    </span>
  );
}

/** The workspace's colour dot; the box of "To sort" for the projects no workspace holds. */
export function WorkspaceDot({ workspace }: { workspace: PoleRecord | null }) {
  if (!workspace) return <Archive aria-hidden className="size-4 shrink-0 text-muted-foreground" />;
  if (workspace.logo) return <WorkspaceLogo src={workspace.logo} className="size-4" />;
  return (
    <span
      aria-hidden
      className="size-3 shrink-0 rounded-full ring-1 ring-foreground/20"
      style={{ backgroundColor: workspace.color || 'hsl(var(--primary))' }}
    />
  );
}

/** Folds or unfolds the whole section; absent while a search or the bar's pick shows it unfolded anyway. */
type FoldControl = { folded: boolean; onToggle: () => void; controls: string };

function FoldCaret({ fold }: { fold: FoldControl }) {
  const label = fold.folded ? t('projectSections.expand') : t('projectSections.collapse');
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={label}
            aria-expanded={!fold.folded}
            aria-controls={fold.folded ? undefined : fold.controls}
            onClick={fold.onToggle}
            className="size-8 text-muted-foreground hover:text-foreground"
          >
            {fold.folded ? <ChevronDown aria-hidden className="size-4" /> : <ChevronUp aria-hidden className="size-4" />}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** What a click on the header leaves alone: a control of its own, or anything a portal paints. */
const HEADER_CONTROLS = 'button, a, input, select, textarea, label, [role="menuitem"], [role="menu"], [role="dialog"]';

/**
 * Whether a click on the header folds the section. React bubbles a portal's
 * events through its owner, so a choice in the "…" menu or in a dialog a
 * plugin's entry opens reaches the header too: only a click that lands in the
 * header's own DOM counts. A drag over the name to copy it is no click either.
 */
export function headerClickFolds(header: Element, target: EventTarget | null, selection: string): boolean {
  if (!(target instanceof Element) || !header.contains(target)) return false;
  if (target.closest(HEADER_CONTROLS)) return false;
  return selection.length === 0;
}

function SectionHeader({ section, stats, projectCount, projectsBySlug, canManage, onEdit, onDelete, fold }: {
  section: ProjectSection<SectionGroup>;
  stats: SectionStats;
  projectCount: number;
  projectsBySlug: ReadonlyMap<string, Project>;
  canManage: boolean;
  onEdit: (workspace: PoleRecord) => void;
  onDelete: (workspace: PoleRecord) => void;
  fold: FoldControl | null;
}) {
  const workspace = section.workspace as PoleRecord | null;
  const name = workspace?.name ?? t('projectSections.unsorted');
  const lead = stats.lead;
  // A mouse shortcut only: the caret stays the control a keyboard and a screen reader use.
  const onClick = fold
    ? (event: MouseEvent<HTMLElement>) => {
      if (headerClickFolds(event.currentTarget, event.target, window.getSelection()?.toString() ?? '')) fold.onToggle();
    }
    : undefined;
  return (
    // The negative margins keep the header where it was; the padding gives its hover room.
    <header
      data-section-header=""
      onClick={onClick}
      className={cn(
        '-mx-1.5 -my-1 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl px-2.5 py-1',
        fold && 'cursor-pointer transition-colors hover:bg-[var(--timon-step-2)] motion-reduce:transition-none',
      )}
    >
      <div className="flex min-w-0 flex-1 basis-full items-center gap-2 sm:basis-auto">
        <WorkspaceDot workspace={workspace} />
        <h2 className="min-w-0 truncate text-[15px] font-semibold leading-tight">{name}</h2>
        <div className="ml-auto flex shrink-0 items-center gap-1 sm:hidden">
          <HeaderActions workspace={workspace} name={name} canManage={canManage} onEdit={onEdit} onDelete={onDelete} />
          {fold && <FoldCaret fold={fold} />}
        </div>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[12px] tabular-nums text-muted-foreground">
        <span>{t('projectSections.counts', { projects: projectCount, agents: stats.agents })}</span>
        {stats.working > 0 && (
          <span className="inline-flex items-center gap-1.5 text-foreground">
            <span aria-hidden className="relative grid size-2 place-items-center">
              {/* Neutral like the rest of the header: the motion says "at work", no colour needed. */}
              <span className="absolute inset-0 animate-ping rounded-full bg-foreground/30 motion-reduce:animate-none" />
              <span className="size-2 rounded-full bg-foreground/60" />
            </span>
            {t('projectSections.working', { count: stats.working })}
          </span>
        )}
        {lead && (
          <span className="inline-flex min-w-0 items-center gap-1.5" title={t('projectSections.lead', { name: agentLabel(lead) })}>
            <AgentAvatar
              identity={agentIdentity(
                { ...lead, look: lead.look ?? defaultLookFor(lead.role ?? '') },
                projectsBySlug.get(lead.project?.toLowerCase() ?? ''),
              )}
              size="sm"
              live={false}
              roleBadge={false}
            />
            <span className="min-w-0 truncate">{agentLabel(lead)}</span>
          </span>
        )}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <MissionCurve perDay={stats.missionsPerDay} />
        <div className="hidden items-center gap-1 sm:flex">
          <HeaderActions workspace={workspace} name={name} canManage={canManage} onEdit={onEdit} onDelete={onDelete} />
          {fold && <FoldCaret fold={fold} />}
        </div>
      </div>
    </header>
  );
}

function HeaderActions({ workspace, name, canManage, onEdit, onDelete }: {
  workspace: PoleRecord | null;
  name: string;
  canManage: boolean;
  onEdit: (workspace: PoleRecord) => void;
  onDelete: (workspace: PoleRecord) => void;
}) {
  if (!workspace || !canManage) return null;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          title={t('agentsViews.workspaceActions', { name })}
          aria-label={t('agentsViews.workspaceActions', { name })}
          className="size-8 text-muted-foreground hover:text-foreground"
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => onEdit(workspace)}>
          <Pencil aria-hidden />{t('projectSections.edit')}
        </DropdownMenuItem>
        <WorkspaceMenuSlot pole={workspace} focused={false} canManage={canManage} />
        <DropdownMenuItem variant="destructive" onSelect={() => onDelete(workspace)}>
          <Trash2 aria-hidden />{t('confirmDialog.delete')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function WorkspaceSection({ section, stats, projectsBySlug, canManage, onEdit, onDelete, onDropProject, renderCard, resting = false, folded = false, onToggleFold, layout = 'cards' }: {
  section: ProjectSection<SectionGroup>;
  /** `list`: one row per project, sleeping ones included. */
  layout?: 'cards' | 'list';
  /** Every project of it sleeps: dimmed while folded, its sleeping projects shown as cards once unfolded. */
  resting?: boolean;
  /** Only the header shows. */
  folded?: boolean;
  /** The caret's gesture; without it the header has no caret (a search, or the workspace shown alone). */
  onToggleFold?: () => void;
  stats: SectionStats;
  projectsBySlug: ReadonlyMap<string, Project>;
  canManage: boolean;
  onEdit: (workspace: PoleRecord) => void;
  onDelete: (workspace: PoleRecord) => void;
  /** A project card was dropped on this section. */
  onDropProject: (slug: string, section: ProjectSection<SectionGroup>) => void;
  /** The project's card, already wrapped to be dragged. */
  renderCard: (group: SectionGroup) => ReactNode;
}) {
  // A resting workspace has nothing awake: once unfolded, its sleepers are its cards.
  const [unfolded, setUnfolded] = useState(resting);
  const [over, setOver] = useState(false);
  const bodyId = useId();
  const projectCount = section.awake.length + section.sleeping.length;
  const name = section.workspace?.name ?? t('projectSections.unsorted');
  const list = layout === 'list';
  const cards = unfolded || list ? [...section.awake, ...section.sleeping] : section.awake;
  const fold = onToggleFold ? { folded, onToggle: onToggleFold, controls: bodyId } : null;

  const accept = (event: DragEvent) => {
    if (!canManage || !draggedProject(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (!over) setOver(true);
  };

  return (
    <section
      aria-label={name}
      data-project-section={section.key}
      onDragEnter={accept}
      onDragOver={accept}
      onDragLeave={(event) => {
        // Leaving for one of its own children is no leave.
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setOver(false);
      }}
      onDrop={(event) => {
        setOver(false);
        if (!canManage || !draggedProject(event)) return;
        event.preventDefault();
        const slug = event.dataTransfer.getData(PROJECT_DRAG_TYPE);
        if (slug) onDropProject(slug, section);
      }}
      // The page's first step, its cards the second (`--timon-step-*`): one
      // way in both themes, each workspace one block, with no border.
      className={cn(
        'flex flex-col gap-3 rounded-2xl bg-[var(--timon-step-1)] p-3 transition-[box-shadow,opacity] motion-reduce:transition-none',
        // Folded at the end of the page, a resting workspace steps back until pointed at.
        resting && folded && 'opacity-70 focus-within:opacity-100 hover:opacity-100',
        over && 'ring-2 ring-primary/50',
      )}
    >
      <SectionHeader
        section={section}
        stats={stats}
        projectCount={projectCount}
        projectsBySlug={projectsBySlug}
        canManage={canManage}
        onEdit={onEdit}
        onDelete={onDelete}
        fold={fold}
      />

      {!folded && (
        <div id={bodyId} className="flex flex-col gap-3">
          {cards.length > 0 && (
            <div className={list ? 'flex flex-col gap-1.5' : 'grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,290px),1fr))]'}>
              {cards.map((g) => renderCard(g))}
            </div>
          )}

          {projectCount === 0 && (
            <p className="rounded-xl bg-[var(--timon-step-2)] px-4 py-5 text-center text-[12.5px] text-muted-foreground">
              {canManage ? t('projectSections.emptyDrop') : t('projectSections.empty')}
            </p>
          )}

          {section.sleeping.length > 0 && !list && (
            <div className="flex flex-wrap items-center gap-1.5 px-1">
              {!unfolded && section.sleeping.map((g) => (
                <button
                  key={g.project.slug}
                  type="button"
                  draggable={canManage}
                  onDragStart={(event) => startProjectDrag(event, g.project.slug)}
                  onClick={() => setUnfolded(true)}
                  title={t('projectSections.asleepSince')}
                  className="inline-flex max-w-[14rem] items-center gap-1.5 rounded-full bg-[var(--timon-step-2)] py-1 pl-1 pr-3 text-[12px] text-muted-foreground transition-colors hover:bg-[var(--timon-step-3)] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <MiniProjectFace project={g.project} />
                  <span className="min-w-0 truncate">{g.project.name || g.project.slug}</span>
                </button>
              ))}
              <button
                type="button"
                aria-expanded={unfolded}
                onClick={() => setUnfolded((v) => !v)}
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ChevronDown aria-hidden className={cn('size-3.5 transition-transform motion-reduce:transition-none', unfolded && 'rotate-180')} />
                {unfolded
                  ? t('projectSections.fold', { count: section.sleeping.length })
                  : t('projectSections.show', { count: section.sleeping.length })}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
