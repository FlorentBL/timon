'use client';

/**
 * A project's disc: its picture, emoji or initials on a soft disc of its
 * colour, as the Projects view's cards show it. Shared so every surface that
 * lists projects draws them the same way.
 */
import type { ReactNode } from 'react';
import { accentVars } from '@/lib/accent-color';
import { isIconUrl } from '@/lib/project-visual';
import { cn } from '@/lib/utils';
import type { Project } from './types';

function ProjectAvatar({ project, small = false }: { project: Project; small?: boolean }) {
  if (isIconUrl(project.icon)) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={project.icon as string} alt="" className="size-full rounded-full object-cover" />
    );
  }
  if (project.icon) return <span className={cn('leading-none', small ? 'text-[16px]' : 'text-[20px]')}>{project.icon}</span>;
  return (
    <span className={cn('font-semibold uppercase text-[var(--accent)] dark:text-[var(--accent-dark)]', small ? 'text-[11px]' : 'text-[13px]')}>
      {(project.name || project.slug).slice(0, 2)}
    </span>
  );
}

/** `small`: 32 px, else 40 px. `children` stand over the disc (the card's ring). */
export function ProjectDisc({ project, color, small = false, children }: {
  project: Project;
  /** The project's colour, or the one it is given when it has none (`autoColor`). */
  color: string;
  small?: boolean;
  children?: ReactNode;
}) {
  return (
    <span
      className={cn(
        'relative grid shrink-0 place-items-center overflow-visible rounded-full bg-[var(--accent-soft)] shadow-[0_0_0_1.5px_var(--accent-border)] dark:bg-[var(--accent-soft-dark)] dark:shadow-[0_0_0_1.5px_var(--accent-border-dark)]',
        small ? 'size-8' : 'size-10',
      )}
      style={accentVars(color)}
      aria-hidden
    >
      <span className="grid size-full place-items-center overflow-hidden rounded-full">
        <ProjectAvatar project={project} small={small} />
      </span>
      {children}
    </span>
  );
}
