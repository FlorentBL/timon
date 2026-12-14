/**
 * What a project asks of a person, read from the problems its state lines
 * report (`project.signal`: git, the containers, a plugin's CI…) plus the one
 * no line reports, the commands its agents wait on. Pure, so the card, the
 * "To do" band and the project's panel sort the same problems in the same
 * order. The page itself knows nothing of git or Docker: a line does.
 */

import { compareProblems, toProjectProblem, type ProjectProblem, type ProjectSignalProblem } from '@/components/project-signal/problems';
import { t } from '@/lib/i18n';

export type { ProjectProblem };

/** Beyond this without activity, a project is asleep. */
export const SLEEP_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/** The source of the problems the page raises itself, beside the lines' plugins. */
export const HOST_SOURCE = 'timon';

/** The commands waiting are decided in one place, whatever their project. */
export const COMMAND_QUEUE_HREF = '/notifications';

export type ProjectHealth = 'ok' | 'warn' | 'alert';

/** Asleep: an activity is known and it is older than `SLEEP_AFTER_MS`. */
export function isAsleep(lastActivity: number | null, now: number): boolean {
  return !!lastActivity && now - lastActivity > SLEEP_AFTER_MS;
}

/**
 * The commands a project's agents asked the user to decide, still waiting:
 * the only problem no line reports. Its `action` is the surface's own (the
 * orchestrator's conversation, the project's panel); the band opens the
 * queue for all of them.
 */
export function commandsProblem(pending: number, extra: Pick<ProjectSignalProblem, 'action' | 'icon'> = {}): ProjectProblem | null {
  if (pending <= 0) return null;
  return toProjectProblem(HOST_SOURCE, {
    kind: 'commands', tone: 'attention', count: pending, order: 30, ...extra,
    label: t('agentsGrid.card.problem.commands', { count: pending }),
    bulk: { label: () => t('agentsGrid.band.bulk.openQueue'), href: COMMAND_QUEUE_HREF },
    groupLabel: (projects) => t('agentsGrid.band.box.commandsProjects', { count: projects }),
  });
}

/** The lines' problems and the page's own, in the order of the main action. */
export function projectProblems(reported: readonly ProjectProblem[], own: readonly (ProjectProblem | null)[] = []): ProjectProblem[] {
  return [...reported, ...own.filter((p): p is ProjectProblem => p !== null)].sort(compareProblems);
}

/** The colour of the project's health dot: the worst of its problems. */
export function projectHealth(problems: readonly ProjectProblem[]): ProjectHealth {
  if (problems.some((p) => p.tone === 'broken')) return 'alert';
  return problems.length ? 'warn' : 'ok';
}

/** A project's state as its card reads it at a glance. */
export type ProjectReading = {
  problems: ProjectProblem[];
  /** The dot: `idle` on a project asleep with nothing to do. */
  health: ProjectHealth | 'idle';
  /** The first problem that offers a gesture: the card's one main action. */
  primary: ProjectProblem | null;
  asleep: boolean;
};

/**
 * The card's main action: the first problem no state line shows, the
 * commands its agents wait on. A line's problem has its gesture at the end of
 * its own line; repeating it at the top of the card made two buttons for one
 * gesture (the maintainer, 03/12/2026). Hidden lines (`signals: 'hidden'`) hide their
 * gestures too: the card then keeps no action at all, only its dot.
 */
export function cardPrimary(reading: Pick<ProjectReading, 'problems'>): ProjectProblem | null {
  return reading.problems.find((p) => p.source === HOST_SOURCE && p.action && (p.action.run || p.action.href)) ?? null;
}

/** Problems, main action and dot in one reading: the card, the band and the panel agree. */
export function readProject({ reported, own = [], lastActivity, now }: {
  reported: readonly ProjectProblem[];
  own?: readonly (ProjectProblem | null)[];
  lastActivity: number | null;
  now: number;
}): ProjectReading {
  const problems = projectProblems(reported, own);
  const asleep = isAsleep(lastActivity, now);
  const health = projectHealth(problems);
  return {
    problems,
    health: asleep && health === 'ok' ? 'idle' : health,
    primary: problems.find((p) => p.action && (p.action.run || p.action.href)) ?? null,
    asleep,
  };
}
