'use client';

/**
 * A workspace's card, as the canvas's drawer shows it on a phone: its name
 * and colour, its counts, a link to the canvas filtered on it and its menu,
 * then its projects as tiles, the most recently active first. The header
 * stays put; the tiles scroll under it. A tile opens the project's window.
 */
import { useId, useState, type SyntheticEvent } from 'react';
import Link from 'next/link';
import { Archive, ArrowUpRight, ImagePlus, Layers, MoreHorizontal, Palette, Pencil, Trash2 } from 'lucide-react';
import { ProjectEditDialog } from '@/components/project-edit-dialog';
import { Button } from '@/components/ui/button';
import { WorkspaceLogo } from '@/components/workspace-logo';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { announceAgentsChanged } from '@/lib/agents-changed';
import { t } from '@/lib/i18n';
import { autoColor } from '@/lib/project-visual';
import { projectLastActivity, type ProjectsActivity } from '@/lib/projects-activity';
import { cn } from '@/lib/utils';
import { ProjectDisc } from '../agents-grid/project-disc';
import { lastSeenLabel, type Agent, type Project } from '../agents-grid/types';
import type { PoleRecord } from './agents-client';
import { NO_WORKSPACE, workspaceCanvasHref } from './workspace-selection';

export type WorkspaceData = { workspaces: PoleRecord[]; projects: Project[]; agents: Agent[] };
export type WorkspaceMembers = { projects: Project[]; agents: Agent[] };
export type WorkspaceDialog =
  | { mode: 'create-workspace'; pole?: undefined }
  | { mode: 'rename-workspace' | 'color-workspace' | 'logo-workspace'; pole: PoleRecord };

type DatedProject = { project: Project; at: number | null };

/**
 * The projects, the most recently active first, as the Projects view sorts
 * them; those never active last, by name. Pure: a test can pin it.
 */
export function projectsByActivity(projects: readonly Project[], activity: ProjectsActivity | null): DatedProject[] {
  const name = (project: Project) => (project.name || project.slug).toLowerCase();
  return projects
    .map((project) => ({ project, at: projectLastActivity(activity, project) }))
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0) || name(a.project).localeCompare(name(b.project)));
}

/**
 * The project's window is portalled out of the drawer, but React still
 * bubbles its presses through the card: a drag or a scroll there must not
 * pull the drawer or turn the carousel.
 */
const keepInside = (event: SyntheticEvent) => event.stopPropagation();

export function WorkspaceCard({ workspace, members, activity, onEdit, onDelete, deleting, onOpen, fill = false }: {
  workspace?: PoleRecord;
  members: WorkspaceMembers;
  /** The projects' activity (`useProjectsActivity`), read once by the carousel for every card; `null` until it answers. */
  activity: ProjectsActivity | null;
  onEdit?: (dialog: WorkspaceDialog) => void;
  onDelete?: (workspace: PoleRecord) => void;
  deleting: boolean;
  /** Opens the workspace in place of following the link (the canvas's drawer chooses it and closes). */
  onOpen?: (key: string) => void;
  /** The card takes the height it is given, its content scrolling within it (a carousel's page). */
  fill?: boolean;
}) {
  const titleId = useId();
  const name = workspace?.name ?? t('agentsViews.unassigned');
  const color = workspace?.color;
  const href = workspaceCanvasHref(workspace?.slug ?? NO_WORKSPACE);
  const [opened, setOpened] = useState<string | null>(null);
  const projects = projectsByActivity(members.projects, activity);
  // Read at each render: the activity's poll renders the card again, and "active … ago" follows.
  const now = Date.now();

  return (
    <article className={cn('group relative flex min-w-0 flex-col rounded-xl bg-card text-card-foreground', fill && 'h-full shadow-elev-2')}>
      <Link
        href={href}
        prefetch={false}
        onNavigate={(event) => {
          event.preventDefault();
          if (onOpen) onOpen(workspace?.slug ?? NO_WORKSPACE);
          else window.history.pushState(null, '', href);
        }}
        aria-labelledby={titleId}
        className="group/head flex shrink-0 flex-col gap-3 rounded-xl p-4 outline-none transition-colors hover:bg-foreground/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <div className={cn('flex items-start gap-2.5 pr-7', onEdit && 'pr-14')}>
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-foreground/[0.06] text-muted-foreground" aria-hidden>
            {workspace?.logo ? <WorkspaceLogo src={workspace.logo} className="size-8" />
              : color ? <span className="size-3.5 rounded-full ring-1 ring-foreground/20" style={{ backgroundColor: color }} />
              : workspace ? <Layers className="size-4" /> : <Archive className="size-4" />}
          </span>
          <h2 id={titleId} className="min-w-0 self-center text-base font-semibold leading-tight [overflow-wrap:anywhere]">{name}</h2>
        </div>
        <ArrowUpRight aria-hidden className={cn('absolute right-5 top-6 size-4 text-muted-foreground group-hover/head:text-foreground', onEdit && 'right-14')} />

        <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm tabular-nums text-muted-foreground">
          <span>{t('agentsPage.poleProjects', { count: members.projects.length })}</span>
          <span>{t('agentsViews.agentCount', { count: members.agents.length })}</span>
        </div>
      </Link>

      {projects.length > 0 && (
        <ul
          data-card-scroll={fill ? '' : undefined}
          aria-label={t('agentsViews.projects')}
          className={cn('flex flex-col gap-2 px-3 pb-3', fill && 'min-h-0 flex-1 overflow-y-auto overscroll-y-contain scrollbar-thin')}
        >
          {projects.map(({ project, at }) => {
            const projectName = project.name || project.slug;
            return (
              <li key={project.slug}>
                {/* One step above the card, one more on hover (`--timon-step-*`), as the Projects view's cards. */}
                <button
                  type="button"
                  data-workspace-project={project.slug}
                  onClick={() => setOpened(project.slug)}
                  aria-label={t('agentsGrid.card.open', { name: projectName })}
                  className="flex w-full min-w-0 items-center gap-3 rounded-lg bg-[var(--timon-step-2)] px-3 py-2.5 text-left outline-none transition-colors hover:bg-[var(--timon-step-3)] focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
                >
                  <ProjectDisc project={project} color={project.color || autoColor(projectName)} small />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-[15px] font-semibold leading-tight">{projectName}</span>
                    <span className="truncate text-[12.5px] tabular-nums text-muted-foreground">{lastSeenLabel(at, now)}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {workspace && onEdit && onDelete && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title={t('agentsViews.workspaceActions', { name })}
              aria-label={t('agentsViews.workspaceActions', { name })}
              disabled={deleting}
              className="absolute right-3 top-3 size-10 text-muted-foreground"
            >
              <MoreHorizontal aria-hidden className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onEdit({ mode: 'rename-workspace', pole: workspace })}>
              <Pencil aria-hidden />{t('agentsViews.rename')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onEdit({ mode: 'color-workspace', pole: workspace })}>
              <Palette aria-hidden />{t('agentsViews.changeColor')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onEdit({ mode: 'logo-workspace', pole: workspace })}>
              <ImagePlus aria-hidden />{t('agentsViews.changeLogo')}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={() => onDelete(workspace)}>
              <Trash2 aria-hidden />{t('confirmDialog.delete')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {opened && (
        <div
          className="contents"
          onPointerDown={keepInside}
          onPointerMove={keepInside}
          onPointerUp={keepInside}
          onPointerCancel={keepInside}
          onClick={keepInside}
          onKeyDown={keepInside}
        >
          <ProjectEditDialog slug={opened} onSaved={announceAgentsChanged} onClose={() => setOpened(null)} />
        </div>
      )}
    </article>
  );
}
