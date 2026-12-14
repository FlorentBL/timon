'use client';

/**
 * The problems the `project.signal` lines report about their projects
 * (client API 24), held for the card, the panel and the "To do" band.
 *
 * A line knows its own state (a branch to push, containers down, a CI in red)
 * and nobody else does: the host never reads git or Docker itself. So each
 * line reports its problems here, from an effect, and the readers sort them.
 *
 * One project's line can be mounted more than once at a time (its card, a
 * hidden reporter of the Projects view, the project's panel): every mount
 * reads the same shared state, so they report the same thing. The registry
 * keeps one list per (project, line), the latest reported, and drops it when
 * the last mount of that line for that project leaves.
 *
 * A report carries closures (the gestures) and React elements (the picto),
 * new at every render. Publishing on each report would re-render the card,
 * which re-renders the line, which reports again: the registry compares what
 * a reader shows (kind, tone, label, count, order, the gestures' labels and
 * refusal) and only publishes when that changed, keeping the newest closures
 * in place otherwise.
 */

import { useMemo, useSyncExternalStore, type ReactNode } from 'react';

/** A problem's weight: `attention` can wait a little, `broken` waits for a gesture now. */
export type ProjectSignalTone = 'attention' | 'broken';

/** The gesture that fixes a problem on its project: a call, or an address. */
export type ProjectSignalProblemAction = {
  label: string;
  run?: () => unknown;
  /** An address of the app, or a web page (`http:` or `https:`) opened in a new tab. */
  href?: string;
  /** Why the gesture is refused here (a missing right, a missing tool); `null` or absent: offered. */
  refusal?: string | null;
};

/** The gesture the band offers for every project that has the problem. */
export type ProjectSignalBulk = {
  label: (projects: number) => string;
  /** Called on this project; the band runs the projects one after the other. */
  run?: () => Promise<unknown>;
  /** One page for all of them instead (the queue of the commands waiting). */
  href?: string;
};

/** What a line reports about its project. Mirrors `ProjectSignalProblem` of the SDK's `ui.d.ts`. */
export type ProjectSignalProblem = {
  /** Unique within the plugin that reports it: the band groups projects on it. */
  kind: string;
  tone: ProjectSignalTone;
  label: string;
  /** What it counts (commits, containers…); 1 when absent. */
  count?: number;
  /** Priority among a project's problems, lower first; `DEFAULT_PROBLEM_ORDER` when absent. */
  order?: number;
  icon?: ReactNode;
  action?: ProjectSignalProblemAction;
  bulk?: ProjectSignalBulk;
  groupLabel?: (projects: number, total: number) => string;
};

/** A reported problem, as the readers get it: with the band's key and who reported it. */
export type ProjectProblem = ProjectSignalProblem & {
  /** `<source>:<kind>`: the band's box, unique across plugins. */
  key: string;
  /** The plugin whose line reported it (`@timon/git`), or `timon` for the host's own. */
  source: string;
  count: number;
  order: number;
};

export const DEFAULT_PROBLEM_ORDER = 100;

/** Normalises a reported problem; `null` for one a reader could not show. */
export function toProjectProblem(source: string, problem: ProjectSignalProblem): ProjectProblem | null {
  if (!problem || typeof problem.kind !== 'string' || !problem.kind || typeof problem.label !== 'string') return null;
  if (problem.tone !== 'attention' && problem.tone !== 'broken') return null;
  const count = typeof problem.count === 'number' && Number.isFinite(problem.count) && problem.count > 0 ? Math.floor(problem.count) : 1;
  const order = typeof problem.order === 'number' && Number.isFinite(problem.order) ? problem.order : DEFAULT_PROBLEM_ORDER;
  return { ...problem, key: `${source}:${problem.kind}`, source, count, order };
}

/** Priority first, then the broken before what can wait, then a stable order. */
export function compareProblems(a: ProjectProblem, b: ProjectProblem): number {
  return a.order - b.order
    || (a.tone === b.tone ? 0 : a.tone === 'broken' ? -1 : 1)
    || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

/** What a reader shows of a list: a change here re-renders them, a new closure does not. */
export function problemsSignature(problems: readonly ProjectProblem[]): string {
  return JSON.stringify(problems.map((p) => [
    p.key, p.tone, p.label, p.count, p.order,
    p.action ? [p.action.label, p.action.href ?? null, p.action.refusal ?? null, !!p.action.run] : null,
    p.bulk ? [p.bulk.href ?? null, !!p.bulk.run] : null,
  ]));
}

/* ── The registry ───────────────────────────────────────────────────────── */

type Line = {
  /** Mounts of this line for this project, each with its latest report. */
  holders: Map<symbol, ProjectProblem[]>;
  /** The list the readers get: the latest report of any holder. */
  problems: ProjectProblem[];
  signature: string;
};

/** project (lower case) → line (`<entry id>`) → its reports. */
const projects = new Map<string, Map<string, Line>>();
const listeners = new Set<() => void>();
let version = 0;
let scheduled = false;

function publish(): void {
  version += 1;
  // Reports land from effects, sometimes several in one commit: one wake-up for all of them.
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    for (const listener of listeners) listener();
  });
}

const projectKey = (slug: string) => slug.toLowerCase();

/**
 * Records what one mount of a line reports for a project. `line` names the
 * slot entry (its registration id), `source` the plugin it belongs to.
 */
export function reportProblems(slug: string, line: string, source: string, holder: symbol, reported: readonly ProjectSignalProblem[]): void {
  const problems = (Array.isArray(reported) ? reported : [])
    .map((p) => toProjectProblem(source, p))
    .filter((p): p is ProjectProblem => p !== null);
  const key = projectKey(slug);
  let lines = projects.get(key);
  if (!lines) projects.set(key, lines = new Map());
  let entry = lines.get(line);
  if (!entry) lines.set(line, entry = { holders: new Map(), problems: [], signature: '[]' });
  entry.holders.set(holder, problems);
  entry.problems = problems;
  const signature = problemsSignature(problems);
  if (signature === entry.signature) return;
  entry.signature = signature;
  publish();
}

/** One mount of a line left: its report goes with it once no other mount holds the line. */
export function releaseProblems(slug: string, line: string, holder: symbol): void {
  const key = projectKey(slug);
  const lines = projects.get(key);
  const entry = lines?.get(line);
  if (!lines || !entry || !entry.holders.delete(holder)) return;
  if (entry.holders.size > 0) {
    const latest = [...entry.holders.values()].at(-1) ?? [];
    entry.problems = latest;
    const signature = problemsSignature(latest);
    if (signature !== entry.signature) {
      entry.signature = signature;
      publish();
    }
    return;
  }
  lines.delete(line);
  if (lines.size === 0) projects.delete(key);
  if (entry.signature !== '[]') publish();
}

/**
 * A problem whose gestures call the line's newest closures: a reader keeps a
 * list between two published changes, and the mount that reported it may
 * have left since (a card scrolled out, replaced by its hidden reporter).
 */
function live(key: string, line: string, problem: ProjectProblem): ProjectProblem {
  const current = () => projects.get(key)?.get(line)?.problems.find((p) => p.kind === problem.kind) ?? problem;
  const { action, bulk } = problem;
  return {
    ...problem,
    action: action && { ...action, run: action.run && (() => current().action?.run?.()) },
    bulk: bulk && { ...bulk, run: bulk.run && (() => current().bulk?.run?.() ?? Promise.resolve()) },
  };
}

/** Every problem the lines report for a project, sorted (`compareProblems`). */
export function readProblems(slug: string): ProjectProblem[] {
  const key = projectKey(slug);
  const lines = projects.get(key);
  if (!lines) return [];
  return [...lines.entries()]
    .flatMap(([line, entry]) => entry.problems.map((problem) => live(key, line, problem)))
    .sort(compareProblems);
}

export function subscribeProblems(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function problemsVersion(): number {
  return version;
}

/** Re-read on every published change, stable in between. */
export function useReportedProblems(slug: string | null): ProjectProblem[] {
  const at = useSyncExternalStore(subscribeProblems, problemsVersion, problemsVersion);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (slug ? readProblems(slug) : []), [slug, at]);
}

/** The problems of many projects at once (the band, the urgency sort), keyed by the slug given. */
export function useReportedProblemsOf(slugs: readonly string[]): ReadonlyMap<string, ProjectProblem[]> {
  const at = useSyncExternalStore(subscribeProblems, problemsVersion, problemsVersion);
  const key = slugs.join('\n');
  return useMemo(() => {
    const out = new Map<string, ProjectProblem[]>();
    for (const slug of key ? key.split('\n') : []) out.set(slug, readProblems(slug));
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, at]);
}

export function resetProblemsForTests(): void {
  projects.clear();
  version = 0;
  scheduled = false;
}
