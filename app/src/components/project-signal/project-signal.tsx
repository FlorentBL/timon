'use client';

/**
 * `project.signal` (client API 24): the state lines of a project, one per
 * occupant (git, the containers, a code index, a plugin's CI), on the
 * project's card and in its panel.
 *
 * An occupant is registered once and painted for every project: it reads the
 * project, where it is painted and whether the project is asleep from
 * `useProjectSignal()`, never from props. It paints ONE line
 * (`ProjectSignalLine`), or nothing when it has nothing to say about the
 * project, and reports the problems it sees with `report()`. Those problems
 * make the project's health, its main action and the Projects view's "To do"
 * band (`problems.ts`): the host itself knows nothing of git or Docker.
 *
 * The Projects view also mounts every line of every project it lists, hidden
 * (`ProjectSignalReporters`), so that a project filtered out, folded away or
 * scrolled past still counts in the band.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactElement } from 'react';
import { PluginBoundary } from '@/lib/plugin-host/plugin-boundary';
import { useSlotEntries } from '@/lib/plugin-host/render';
import { PROJECT_SIGNAL_SLOT, type SlotEntry } from '@/lib/plugin-host/slots';
import { cn } from '@/lib/utils';
import { releaseProblems, reportProblems, type ProjectSignalProblem } from './problems';

/** Where a line is painted: a project's card, or its panel. */
export type ProjectSignalMode = 'card' | 'panel';

/** What a `project.signal` occupant reads. Mirrors `ProjectSignalValue` of the SDK's `ui.d.ts`. */
export type ProjectSignalValue = {
  /** Slug of the project. */
  project: string;
  mode: ProjectSignalMode;
  /** No activity on the project for 30 days (`SLEEP_AFTER_MS`). */
  asleep: boolean;
  /** Replaces the problems this line reports for the project; `[]` clears them. */
  report(problems: readonly ProjectSignalProblem[]): void;
};

const ProjectSignalContext = createContext<ProjectSignalValue | null>(null);

/** The project a `project.signal` line is painted for; `null` outside the slot. */
export function useProjectSignal(): ProjectSignalValue | null {
  return useContext(ProjectSignalContext);
}

/** One line, for one project: its own context, so that what it reports is filed under it. */
function SignalEntry({ entry, project, mode, asleep }: { entry: SlotEntry; project: string; mode: ProjectSignalMode; asleep: boolean }): ReactElement {
  const holder = useRef(Symbol(entry.id)).current;
  const report = useCallback((problems: readonly ProjectSignalProblem[]) => {
    reportProblems(project, entry.id, entry.pluginId, holder, problems);
  }, [project, entry.id, entry.pluginId, holder]);
  // The line's report leaves with this mount, and when the mount moves to another project.
  useEffect(() => () => releaseProblems(project, entry.id, holder), [project, entry.id, holder]);
  const value = useMemo(() => ({ project, mode, asleep, report }), [project, mode, asleep, report]);
  const Component = entry.Component;
  return (
    <ProjectSignalContext.Provider value={value}>
      <PluginBoundary pluginId={entry.pluginId}><Component /></PluginBoundary>
    </ProjectSignalContext.Provider>
  );
}

function SignalEntries({ entries, project, mode, asleep }: { entries: readonly SlotEntry[]; project: string; mode: ProjectSignalMode; asleep: boolean }) {
  return <>{entries.map((entry) => <SignalEntry key={entry.id} entry={entry} project={project} mode={mode} asleep={asleep} />)}</>;
}

/**
 * The lines of one project, in their order. Nothing while no line is
 * registered; the frame hides itself while every line it holds paints
 * nothing (a folder that is not a repository and runs no container).
 *
 * `only` keeps some of the lines: the project's panel spreads them over its
 * tabs (git on one, the rest on another) without knowing what each one says.
 */
export function ProjectSignalSlot({ project, mode, asleep = false, only, className }: {
  project: string;
  mode: ProjectSignalMode;
  asleep?: boolean;
  only?: (entry: SlotEntry) => boolean;
  className?: string;
}): ReactElement | null {
  const all = useSlotEntries(PROJECT_SIGNAL_SLOT);
  const entries = only ? all.filter(only) : all;
  if (entries.length === 0) return null;
  return (
    <div
      data-project-signals={mode}
      className={cn('flex min-w-0 flex-col gap-0.5 empty:hidden', className)}
    >
      <SignalEntries entries={entries} project={project} mode={mode} asleep={asleep} />
    </div>
  );
}

/**
 * Every line of every project given, mounted hidden: what they report is
 * what the "To do" band and the urgency sort read, whether the project's
 * card is on screen or not.
 */
export function ProjectSignalReporters({ projects }: { projects: readonly { slug: string; asleep: boolean }[] }): ReactElement | null {
  const entries = useSlotEntries(PROJECT_SIGNAL_SLOT);
  if (entries.length === 0 || projects.length === 0) return null;
  return (
    <div hidden aria-hidden data-project-signal-reporters="">
      {projects.map(({ slug, asleep }) => (
        <SignalEntries key={slug} entries={entries} project={slug} mode="card" asleep={asleep} />
      ))}
    </div>
  );
}

export { PROJECT_SIGNAL_SLOT };
export type { ProjectSignalProblem };
