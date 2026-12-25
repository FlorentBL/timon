/**
 * What a Kanban card reads off a task, as pure functions: the page stays a
 * wiring layer and the counts, the model mark and the priority tone are tested
 * without a DOM.
 */
import type { BackendCatalog, CatalogBackend } from '@/lib/backends';
import { t } from '@/lib/i18n';
import { formatDate, formatDateTime, formatNumber, formatTime } from '@/lib/intl';

type StatusLookup = ReadonlyMap<string, { status: string }>;

/**
 * Dependencies still to finish. The board only windows DONE tasks: every
 * unfinished task is in the list, so a dependency missing from it is done (or
 * gone) and holds nothing back.
 */
export function waitingOnCount(deps: readonly string[], byId: StatusLookup): number {
  return deps.filter((id) => {
    const task = byId.get(id);
    return task !== undefined && task.status !== 'DONE';
  }).length;
}

/** Unfinished tasks this one releases: explicit dependents and its verification chain. */
export function unblocksCount(dependents: readonly { id: string }[] | undefined, byId: StatusLookup): number {
  return (dependents ?? []).filter((link) => {
    const task = byId.get(link.id);
    return task !== undefined && task.status !== 'DONE';
  }).length;
}

/** The deps column holds a JSON array; a malformed row reads as no dependency. */
export function parseDeps(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** What a task's mission waits on (TODO #1094): the daemon sends the tool and
 *  the clock only, never the command, which stays on the card in the chat. */
export type PendingPermission = {
  kind: 'permission' | 'question';
  tool_name: string;
  since: number;
  expires_at: number | null;
  remaining_ms: number | null;
  count: number;
};

/** A duration on a card: "< 1 min", "26 min", "1 h 05". */
export function formatWait(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return t('kanbanPage.card.underMinute');
  if (minutes < 60) return t('kanbanPage.card.runningMinutes', { minutes });
  const hours = Math.floor(minutes / 60);
  return t('kanbanPage.card.runningHours', { hours, minutes: String(minutes % 60).padStart(2, '0') });
}

/**
 * The card's "waiting on you" line: what it waits for and since when, then
 * the time before the automatic refusal (absent on a mission nobody times out),
 * and a tooltip that also counts the other cards.
 */
export function pendingPermissionLine(p: PendingPermission, now: number): { label: string; deadline: string | null; title: string } {
  // A duration never breaks across lines ("3 / min") in a narrow column.
  const keep = (text: string) => text.replace(/ /g, '\u00a0');
  const age = keep(formatWait(now - p.since));
  const label = p.kind === 'question'
    ? t('kanbanPage.card.pendingQuestion', { age })
    : t('kanbanPage.card.pendingPermission', { tool: p.tool_name, age });
  const deadline = p.expires_at === null ? null : t('kanbanPage.card.pendingDeadline', { left: keep(formatWait(p.expires_at - now)) });
  const others = p.count > 1 ? t('kanbanPage.card.pendingOthers', { count: p.count - 1 }) : null;
  return { label, deadline, title: [label, deadline, others].filter(Boolean).join(' · ') };
}

/** Why the dispatcher holds a ready task, as the daemon sends it (#195). */
export type DispatchWait = {
  code: 'load' | 'global_cap' | 'max_parallel' | 'disk' | 'project_budget_reached' | (string & {});
  /** English sentence of the daemon journal: a fallback, never shown as is. */
  reason: string;
  load1?: number;
  threshold?: number;
  current?: number;
  max?: number;
  since: number;
  checked_at: number;
};

/**
 * The card's "waiting to start" line of a ready PENDING task the dispatcher
 * holds: the machine's reason with its figures, and since when.
 */
export function dispatchWaitLine(w: DispatchWait, now: number): { label: string; since: string; title: string } {
  const figure = (n: number | undefined) => formatNumber(n ?? 0, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const count = (n: number | undefined) => String(n ?? 0);
  const label = w.code === 'load'
    ? t('kanbanPage.card.holdLoad', { load: figure(w.load1), threshold: figure(w.threshold) })
    : w.code === 'global_cap'
      ? t('kanbanPage.card.holdGlobalCap', { current: count(w.current), max: count(w.max) })
      : w.code === 'max_parallel'
        ? t('kanbanPage.card.holdMaxParallel', { current: count(w.current), max: count(w.max) })
        : w.code === 'disk'
          ? t('kanbanPage.card.holdDisk')
          : w.code === 'project_budget_reached'
            ? t('kanbanPage.card.holdBudget', { current: formatNumber(w.current ?? 0), max: formatNumber(w.max ?? 0) })
            : t('kanbanPage.card.holdOther');
  const since = t('kanbanPage.card.holdSince', { age: formatWait(now - w.since).replace(/ /g, '\u00a0') });
  return { label, since, title: `${label} · ${since}` };
}

/** How long a running task has been at it: "26 min", "1 h 05". */
export function formatRunningFor(startedAt: number, now: number): string {
  if (Math.floor((now - startedAt) / 60_000) < 1) return t('kanbanPage.card.runningJustNow');
  return formatSpan(now - startedAt);
}

/**
 * A duration with no space between the number and its unit, the two largest
 * units only: "42m", "3h", "1h 5m", "1d 4h", "7d 1h". A clock skew never shows a
 * negative time. The unit letters are messages: a language writes its own.
 */
export function formatSpan(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return t('kanbanPage.card.spanUnderMinute');
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  const d = t('kanbanPage.card.spanDays', { n: days });
  const h = t('kanbanPage.card.spanHours', { n: days > 0 ? hours : Math.floor(minutes / 60) });
  if (days > 0) return hours > 0 ? `${d} ${h}` : d;
  if (hours > 0) return rest > 0 ? `${h} ${t('kanbanPage.card.spanMinutes', { n: rest })}` : h;
  return t('kanbanPage.card.spanMinutes', { n: rest });
}

/** A moment, always as a date and a time: "18 Dec 2026, 07:40". */
export function formatStamp(ms: number, locale?: string): string {
  return formatDateTime(ms, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }, locale);
}

/** The task's time in its current status. A row from before the daemon recorded it falls back to its last edit. */
export function statusSince(task: { status_changed_at?: number | null; updated_at?: number | null }): number | null {
  return task.status_changed_at ?? task.updated_at ?? null;
}

/**
 * The line a BLOCKED card gets: how long it has been stuck. Any other status
 * has none, the board reads the same as before for them.
 */
export function blockedForLine(task: { status: string; status_changed_at?: number | null; updated_at?: number | null }, now: number): string | null {
  if (task.status !== 'BLOCKED') return null;
  const since = statusSince(task);
  return since === null ? null : t('kanbanPage.card.blockedFor', { span: formatSpan(now - since) });
}

/** The "Scheduled" line: short weekday, day and month, then the time. */
export function formatScheduled(ms: number, locale?: string): { date: string; time: string } {
  const d = new Date(ms);
  return {
    date: formatDate(d, { weekday: 'short', day: 'numeric', month: 'short' }, locale),
    time: formatTime(d, { hour: '2-digit', minute: '2-digit' }, locale),
  };
}

export type PriorityTone = 'low' | 'normal' | 'high' | 'urgent';

/** P4 stands out, P5 alarms; below P3 the label fades. */
export function priorityTone(priority: number): PriorityTone {
  if (priority >= 5) return 'urgent';
  if (priority >= 4) return 'high';
  if (priority <= 2) return 'low';
  return 'normal';
}

type TaskLlm = {
  backend_override?: string | null;
  model_override?: string | null;
  effective_backend?: string | null;
  effective_model?: string | null;
};

/** The props `BrandMark` takes, plus what the chip writes beside it. */
export type TaskModelMark = {
  /** Nothing to draw: the server returned neither backend nor model. */
  empty: boolean;
  /** No override on the task: the project role or the agent decides. */
  inherited: boolean;
  icon?: string;
  brand?: string;
  slug?: string;
  fallbackIcon?: string;
  fallbackBrand?: string;
};

function backendOf(catalog: BackendCatalog, id: string): { entry?: CatalogBackend; base?: CatalogBackend } {
  const entry = catalog.backends.find((b) => b.id === id);
  // An account instance (`claude@<id>`) inherits its provider's logo.
  const baseId = entry?.instanceOf ?? id.split('@')[0];
  const base = catalog.backends.find((b) => b.id === baseId);
  return { entry, base };
}

/**
 * The logo of the model a task ACTUALLY runs on: the model's own mark, else its
 * backend's. `BrandMark` resolves the precedence; this only gathers its inputs.
 */
export function taskModelMark(catalog: BackendCatalog, task: TaskLlm): TaskModelMark {
  const inherited = !task.backend_override && !task.model_override;
  const backendId = task.effective_backend ?? task.backend_override ?? '';
  const slug = task.effective_model ?? task.model_override ?? undefined;
  if (!backendId && !slug) return { empty: true, inherited };
  const { entry, base } = backendId ? backendOf(catalog, backendId) : {};
  const model = slug ? entry?.models.find((m) => m.slug === slug) ?? base?.models.find((m) => m.slug === slug) : undefined;
  return {
    empty: false,
    inherited,
    icon: model?.icon,
    brand: model?.brand,
    slug,
    fallbackIcon: entry?.icon ?? base?.icon,
    fallbackBrand: entry?.brand ?? base?.brand,
  };
}

/** A model name short enough for a card's chip (claude-opus-4-7 → opus, gpt-5.5 → gpt-5.5). */
export function shortModelName(model: string): string {
  return model.replace(/^claude-/, '').replace(/-\d+-\d+$/, '');
}

/** The title of every card of the board, task or TO DO idea: one size, one weight. */
export const BOARD_CARD_TITLE_CLASS = 'text-[12.5px] leading-tight';
