/**
 * One list for the Triggers page. A routine is a schedule trigger the daemon
 * keeps with its own editor (`/api/routines`: task type, project, MCP
 * servers); every other trigger comes from `/api/triggers`. The page shows
 * them side by side, read the same way: when it runs, what it does, whether
 * something needs a look.
 *
 * Kept free of React and of the translation catalogue: the page words what
 * this file decides.
 */

import { needsScriptApproval, type DeliveryStatus, type ScheduleConfig, type TriggerAction, type TriggerPublic, type TriggerSource } from './model';
import { nextRuns } from './schedule';

/** A row of `/api/routines`: what the routine editor reads and writes. */
export type RoutineRow = {
  id: string;
  name: string;
  agent_name: string;
  prompt: string;
  task_type: string;
  cron_expr: string;
  enabled: number;
  project: string | null;
  /** JSON list of the MCP server ids copied onto every task it opens; null = none. */
  extra_mcp_servers?: string | null;
  /** 1: its tasks run on `agent_name` or not at all. Absent from an older daemon. */
  strict_agent?: number;
  last_run_at: number | null;
  next_run_at: number | null;
  created_at: number;
  updated_at: number;
};

/** What a person should look at first; null when nothing is wrong. */
export type Attention =
  | { kind: 'script'; state: 'unapproved' | 'changed' }
  | { kind: 'unavailable'; code: NonNullable<TriggerPublic['unavailable']> }
  | { kind: 'waiting'; agent: string }
  | { kind: 'failed'; at: number; status: DeliveryStatus; reason: string | null };

/** The last line of a trigger's journal, when the page read it. */
export type LastDelivery = { at: number; status: DeliveryStatus; reason: string | null };

export type Automation = {
  id: string;
  name: string;
  source: TriggerSource;
  enabled: boolean;
  /** Set for a routine: it opens the routine editor. */
  routine: RoutineRow | null;
  /** The trigger row: test, journal, secrets. A routine has one too when the triggers module runs. */
  trigger: TriggerPublic | null;
  cron: string | null;
  tz: string | null;
  actions: TriggerAction[];
  last_run_at: number | null;
  next_run_at: number | null;
  created_at: number;
  attention: Attention | null;
};

/** Statuses that mean a call or a run went wrong. A test, a filtered or merged call is not a failure. */
const FAILED: readonly DeliveryStatus[] = ['error', 'rejected'];

function attentionOf(trigger: TriggerPublic | null, last: LastDelivery | undefined): Attention | null {
  if (trigger && needsScriptApproval(trigger)) return { kind: 'script', state: trigger.script_approval as 'unapproved' | 'changed' };
  if (trigger?.enabled && trigger.unavailable) return { kind: 'unavailable', code: trigger.unavailable };
  // An agent's trigger is saved switched off and waits for its owner: never run, never switched on.
  if (trigger && !trigger.enabled && trigger.creator_agent && trigger.last_run_at === null && trigger.created_at === trigger.updated_at) {
    return { kind: 'waiting', agent: trigger.creator_agent };
  }
  if (last && FAILED.includes(last.status)) return { kind: 'failed', at: last.at, status: last.status, reason: last.reason };
  return null;
}

function fromRoutine(routine: RoutineRow, trigger: TriggerPublic | null, last: LastDelivery | undefined): Automation {
  return {
    id: routine.id,
    name: routine.name,
    source: 'schedule',
    enabled: routine.enabled === 1,
    routine,
    trigger,
    cron: routine.cron_expr,
    tz: trigger?.config && 'cron' in trigger.config ? trigger.config.tz ?? null : null,
    actions: [{ type: 'task', agent: routine.agent_name, prompt: routine.prompt, task_type: routine.task_type, project: routine.project }],
    last_run_at: routine.last_run_at,
    next_run_at: routine.next_run_at,
    created_at: routine.created_at,
    attention: attentionOf(trigger, last),
  };
}

function fromTrigger(trigger: TriggerPublic, last: LastDelivery | undefined): Automation {
  const schedule = trigger.source === 'schedule' ? trigger.config as ScheduleConfig | null : null;
  return {
    id: trigger.id,
    name: trigger.name,
    source: trigger.source,
    enabled: trigger.enabled,
    routine: null,
    trigger,
    cron: schedule?.cron ?? null,
    tz: schedule?.tz ?? null,
    actions: trigger.actions ?? [],
    last_run_at: trigger.last_run_at,
    next_run_at: trigger.next_run_at,
    created_at: trigger.created_at,
    attention: attentionOf(trigger, last),
  };
}

/**
 * Routines (null when their module is off) and triggers (null when theirs is)
 * as one list. A routine is also a trigger row: listed once, as a routine.
 */
export function mergeAutomations(
  routines: readonly RoutineRow[] | null,
  triggers: readonly TriggerPublic[] | null,
  last: ReadonlyMap<string, LastDelivery> = new Map(),
): Automation[] {
  const byId = new Map((triggers ?? []).map((trigger) => [trigger.id, trigger]));
  const routineIds = new Set((routines ?? []).map((routine) => routine.id));
  return [
    ...(routines ?? []).map((routine) => fromRoutine(routine, byId.get(routine.id) ?? null, last.get(routine.id))),
    ...(triggers ?? [])
      .filter((trigger) => !routineIds.has(trigger.id) && !(routines && trigger.created_by === 'routine'))
      .map((trigger) => fromTrigger(trigger, last.get(trigger.id))),
  ];
}

// ── Filters and groups ─────────────────────────────────────────────────

export const ACTION_FILTERS = ['task', 'notify', 'todo', 'workflow', 'webhook', 'script'] as const;
export type ViewFilter =
  | { kind: 'all' }
  | { kind: 'attention' }
  | { kind: 'source'; source: TriggerSource }
  | { kind: 'action'; action: TriggerAction['type'] };

export function matchesFilter(item: Automation, filter: ViewFilter): boolean {
  switch (filter.kind) {
    case 'all': return true;
    case 'attention': return item.attention !== null;
    case 'source': return item.source === filter.source;
    case 'action': return item.actions.some((action) => action.type === filter.action);
  }
}

/** `?filter=` (and the former `?tab=`) to a filter: old links to a tab still land on its source. */
export function filterFromSearch(search: string): ViewFilter {
  const params = new URLSearchParams(search);
  const value = params.get('filter') ?? params.get('tab') ?? '';
  if (value === 'attention') return { kind: 'attention' };
  const source = ({ routines: 'schedule', schedule: 'schedule', webhooks: 'webhook', webhook: 'webhook', events: 'event', event: 'event' } as const)[value];
  if (source) return { kind: 'source', source };
  const action = value.startsWith('action:') ? value.slice('action:'.length) : '';
  if ((ACTION_FILTERS as readonly string[]).includes(action)) return { kind: 'action', action: action as TriggerAction['type'] };
  return { kind: 'all' };
}

export function filterToSearch(filter: ViewFilter): string | null {
  switch (filter.kind) {
    case 'all': return null;
    case 'attention': return 'attention';
    case 'source': return filter.source;
    case 'action': return `action:${filter.action}`;
  }
}

export function sameFilter(a: ViewFilter, b: ViewFilter): boolean {
  return filterToSearch(a) === filterToSearch(b);
}

export const SOURCE_ORDER: readonly TriggerSource[] = ['schedule', 'webhook', 'event'];

export type Group = { key: 'attention' | TriggerSource; items: Automation[] };

/**
 * What needs a look first, then one group per source. Inside a group the
 * active ones come first, then by name; an empty group is left out.
 */
export function groupAutomations(items: readonly Automation[], compare: (a: string, b: string) => number): Group[] {
  const order = (a: Automation, b: Automation) => Number(b.enabled) - Number(a.enabled) || compare(a.name, b.name);
  const attention = items.filter((item) => item.attention).sort(order);
  const groups: Group[] = attention.length ? [{ key: 'attention', items: attention }] : [];
  for (const source of SOURCE_ORDER) {
    const list = items.filter((item) => !item.attention && item.source === source).sort(order);
    if (list.length) groups.push({ key: source, items: list });
  }
  return groups;
}

export function countBy(items: readonly Automation[]): { all: number; attention: number; source: Record<TriggerSource, number>; action: Record<string, number> } {
  const source: Record<TriggerSource, number> = { schedule: 0, webhook: 0, event: 0 };
  const action: Record<string, number> = {};
  for (const item of items) {
    source[item.source] += 1;
    for (const type of new Set(item.actions.map((a) => a.type))) action[type] = (action[type] ?? 0) + 1;
  }
  return { all: items.length, attention: items.filter((item) => item.attention).length, source, action };
}

// ── The agenda ─────────────────────────────────────────────────────────

export type AgendaRun = { at: number; item: Automation };

/**
 * The runs of the schedules over `days` days from `from`, in time order. It
 * does not look at `enabled`: the caller decides what a paused one shows.
 */
export function agendaRuns(items: readonly Automation[], opts: { from: number; days: number; max?: number }): AgendaRun[] {
  const to = opts.from + opts.days * 24 * 3600_000;
  const runs: AgendaRun[] = [];
  for (const item of items) {
    if (item.source !== 'schedule' || !item.cron) continue;
    for (const at of nextRuns(item.cron, { from: opts.from, to, tz: item.tz ?? undefined, max: 60 })) runs.push({ at, item });
  }
  return runs.sort((a, b) => a.at - b.at || a.item.name.localeCompare(b.item.name)).slice(0, opts.max ?? 300);
}

/** Plain-text search over what a row shows: name, agents, prompts, titles, route, event. */
export function matchesQuery(item: Automation, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const config = item.trigger?.config as Record<string, unknown> | null | undefined;
  const words = [
    item.name, item.cron ?? '', item.trigger?.slug ?? '', typeof config?.event === 'string' ? config.event : '',
    ...item.actions.flatMap((action) => Object.values(action).filter((v): v is string => typeof v === 'string')),
  ];
  return words.some((word) => word.toLowerCase().includes(q));
}
