/**
 * The "To do" band of the Projects view, its grouped actions, and the order
 * and layout a person picks for the page. Pure, so the counts, the sort and
 * the run of a grouped action read and test without a screen.
 *
 * The band adds up the problems `project-health.ts` reads on every project,
 * whichever line reported them: one box per kind of problem (`key`), shown
 * only when at least one project has it. A box filters the page on its
 * projects; the problem may then offer one gesture for all of them (`bulk`).
 * Nothing here knows git, Docker or an index: a line that offers no grouped
 * gesture, like a push, is confirmed on each project.
 */

import { compareText } from '@/lib/intl';
import type { ProjectProblem, ProjectReading } from './project-health';

export type BandBox = {
  /** The problem's `key` (`<source>:<kind>`). */
  key: string;
  /** The projects that have the problem, in the order they came in. */
  slugs: string[];
  /** What their problems count together: commits to push, commands waiting, containers down. */
  total: number;
  /** The problem as its first project reported it: picto, tone, labels, grouped gesture. */
  problem: ProjectProblem;
};

/** Broken first, then by the problems' priority. */
function compareBoxes(a: BandBox, b: BandBox): number {
  return (a.problem.tone === b.problem.tone ? 0 : a.problem.tone === 'broken' ? -1 : 1)
    || a.problem.order - b.problem.order
    || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

export function buildTodoBand(entries: readonly { slug: string; problems: readonly ProjectProblem[] }[]): BandBox[] {
  const boxes = new Map<string, BandBox>();
  for (const { slug, problems } of entries) {
    for (const problem of problems) {
      const box = boxes.get(problem.key);
      if (box) {
        box.slugs.push(slug);
        box.total += problem.count;
      } else {
        boxes.set(problem.key, { key: problem.key, slugs: [slug], total: problem.count, problem });
      }
    }
  }
  return [...boxes.values()].sort(compareBoxes);
}

/**
 * Beyond this many boxes, a wide screen wraps them: the band spreads its
 * boxes over the whole width, one equal column each, and seven boxes in one
 * row would squeeze their labels.
 */
export const BAND_MAX_COLUMNS = 6;

/** The columns of the band on a wide screen: one per box shown, up to `BAND_MAX_COLUMNS`. */
export function bandColumns(boxes: number): number {
  return Math.max(1, Math.min(boxes, BAND_MAX_COLUMNS));
}

/** The text of a box: what the problem calls its group, else its own label. */
export function boxText(box: BandBox): string {
  return box.problem.groupLabel?.(box.slugs.length, box.total) ?? box.problem.label;
}

/**
 * What a box offers for all its projects at once: the problem's gesture
 * called project by project, a page to open, or nothing (the box only
 * filters).
 */
export type BulkAction =
  | { kind: 'run'; label: string }
  | { kind: 'open'; href: string; label: string }
  | null;

export function bulkActionOf(box: BandBox, projects: number): BulkAction {
  const bulk = box.problem.bulk;
  if (!bulk) return null;
  if (bulk.run) return { kind: 'run', label: bulk.label(projects) };
  if (bulk.href) return { kind: 'open', href: bulk.href, label: bulk.label(projects) };
  return null;
}

export type BulkFailure = { slug: string; error: string };

export type BulkProgress = {
  /** Projects the action was asked for. */
  total: number;
  /** Projects already answered, successes and failures together. */
  done: number;
  failures: BulkFailure[];
  running: boolean;
};

/**
 * Runs one step per project, one project after the other: a stopped service
 * restarted or a stack started is a process launched on the machine, and
 * launching them all at once would load it for nothing. A failure does not
 * stop the run; it is reported with its project.
 */
export async function runBulk(
  slugs: readonly string[],
  step: (slug: string) => Promise<void>,
  onProgress: (progress: BulkProgress) => void,
): Promise<BulkProgress> {
  const failures: BulkFailure[] = [];
  let done = 0;
  onProgress({ total: slugs.length, done, failures: [], running: true });
  for (const slug of slugs) {
    try {
      await step(slug);
    } catch (e) {
      failures.push({ slug, error: e instanceof Error ? e.message : String(e) });
    }
    done += 1;
    onProgress({ total: slugs.length, done, failures: [...failures], running: done < slugs.length });
  }
  const last = { total: slugs.length, done, failures, running: false };
  onProgress(last);
  return last;
}

/* ── Sort and layout ───────────────────────────────────────────────────── */

export const SORT_MODES = ['activity', 'urgency', 'name'] as const;
export type SortMode = typeof SORT_MODES[number];

export const LAYOUTS = ['cards', 'list'] as const;
export type Layout = typeof LAYOUTS[number];

/** The projects' state lines (git, containers, a plugin's CI…): shown, or all hidden at once. */
export const SIGNALS_MODES = ['shown', 'hidden'] as const;
export type SignalsMode = typeof SIGNALS_MODES[number];

export const SORT_STORAGE_KEY = 'timon.agents-grid.sort';
export const LAYOUT_STORAGE_KEY = 'timon.agents-grid.layout';
export const SIGNALS_STORAGE_KEY = 'timon.agents-grid.signals';

export function parseSortMode(raw: string | null | undefined): SortMode {
  return (SORT_MODES as readonly string[]).includes(raw ?? '') ? raw as SortMode : 'activity';
}

export function parseLayout(raw: string | null | undefined): Layout {
  return (LAYOUTS as readonly string[]).includes(raw ?? '') ? raw as Layout : 'cards';
}

export function parseSignals(raw: string | null | undefined): SignalsMode {
  return (SIGNALS_MODES as readonly string[]).includes(raw ?? '') ? raw as SignalsMode : 'hidden';
}

/** What the sort reads of a project. */
export type Sortable = {
  name: string;
  /** Live state rank of its agents: what waits for a person first. */
  rank: number;
  /** Last activity, epoch ms; 0 when none is known. */
  at: number;
  reading: Pick<ProjectReading, 'health' | 'problems'>;
};

const HEALTH_RANK: Record<ProjectReading['health'], number> = { alert: 3, warn: 2, ok: 1, idle: 0 };

function byActivity(a: Sortable, b: Sortable): number {
  return b.rank - a.rank || b.at - a.at || compareText(a.name, b.name);
}

/**
 * Activity: what an agent waits on, then the most recent work. Urgency: what
 * needs a gesture now, then what has the most problems, then activity. Name:
 * alphabetical, in the reader's language.
 */
export function compareProjects(mode: SortMode, a: Sortable, b: Sortable): number {
  if (mode === 'name') return compareText(a.name, b.name) || byActivity(a, b);
  if (mode === 'urgency') {
    return HEALTH_RANK[b.reading.health] - HEALTH_RANK[a.reading.health]
      || b.reading.problems.length - a.reading.problems.length
      || byActivity(a, b);
  }
  return byActivity(a, b);
}
