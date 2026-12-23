'use client';

/**
 * The list half of the Triggers page: the filters (a column on a wide screen,
 * a menu on a phone) and one line per automation, read as a sentence.
 */

import { Bell, Bot, CircleAlert, Clock, Layers, Lightbulb, Send, Terminal, Webhook, Workflow, Zap } from 'lucide-react';
import { t } from '@/lib/i18n';
import { formatRelativeTime } from '@/lib/intl';
import { cn } from '@/lib/utils';
import { attentionTag, thenText, whenText } from './automation-text';
import { ACTION_FILTERS, countBy, filterToSearch, filterFromSearch, sameFilter, SOURCE_ORDER, type Automation, type ViewFilter, type Group } from './automations';
import type { TriggerAction, TriggerSource } from './model';

export const SOURCE_ICON: Record<TriggerSource, React.ComponentType<{ className?: string }>> = {
  schedule: Clock,
  webhook: Webhook,
  event: Zap,
};

export const ACTION_ICON: Record<TriggerAction['type'], React.ComponentType<{ className?: string }>> = {
  task: Bot,
  notify: Bell,
  todo: Lightbulb,
  workflow: Workflow,
  webhook: Send,
  script: Terminal,
};

/** The source's tile: one tint per source, the same in the list, the sheet and the agenda. */
export const SOURCE_TINT: Record<TriggerSource, string> = {
  schedule: 'bg-sky-500/15 text-sky-600 dark:text-sky-300',
  webhook: 'bg-violet-500/15 text-violet-600 dark:text-violet-300',
  event: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
};

export function SourceTile({ source, attention = false }: { source: TriggerSource; attention?: boolean }): React.ReactElement {
  const Icon = attention ? CircleAlert : SOURCE_ICON[source];
  return (
    <span
      aria-hidden
      className={cn('grid h-8 w-8 shrink-0 place-items-center rounded-lg', attention ? 'bg-destructive/15 text-destructive' : SOURCE_TINT[source])}
    >
      <Icon className="h-4 w-4" />
    </span>
  );
}

type Counts = ReturnType<typeof countBy>;

function filterLabel(filter: ViewFilter): string {
  switch (filter.kind) {
    case 'all': return t('triggersView.filters.all');
    case 'attention': return t('triggersView.filters.attention');
    case 'source': return t(`triggersView.filters.source.${filter.source}`);
    case 'action': return t(`triggersView.filters.action.${filter.action}`);
  }
}

function countOf(counts: Counts, filter: ViewFilter): number {
  switch (filter.kind) {
    case 'all': return counts.all;
    case 'attention': return counts.attention;
    case 'source': return counts.source[filter.source];
    case 'action': return counts.action[filter.action] ?? 0;
  }
}

/** The filters worth offering: every source, and the actions some automation uses. */
function offered(counts: Counts): { top: ViewFilter[]; sources: ViewFilter[]; actions: ViewFilter[] } {
  return {
    top: [{ kind: 'all' }, ...(counts.attention ? [{ kind: 'attention' } as const] : [])],
    sources: SOURCE_ORDER.map((source) => ({ kind: 'source', source }) as const),
    actions: ACTION_FILTERS.filter((action) => counts.action[action]).map((action) => ({ kind: 'action', action }) as const),
  };
}

function FilterIcon({ filter }: { filter: ViewFilter }): React.ReactElement {
  const Icon = filter.kind === 'all' ? Layers
    : filter.kind === 'attention' ? CircleAlert
      : filter.kind === 'source' ? SOURCE_ICON[filter.source] : ACTION_ICON[filter.action];
  return <Icon className="h-3.5 w-3.5" />;
}

export function FilterNav({ items, filter, onFilter }: { items: readonly Automation[]; filter: ViewFilter; onFilter: (f: ViewFilter) => void }): React.ReactElement {
  const counts = countBy(items);
  const { top, sources, actions } = offered(counts);
  const entry = (f: ViewFilter) => {
    const current = sameFilter(f, filter);
    return (
      <button
        key={filterToSearch(f) ?? 'all'}
        type="button"
        onClick={() => onFilter(f)}
        aria-current={current ? 'page' : undefined}
        data-triggers-filter={filterToSearch(f) ?? 'all'}
        className={cn(
          'flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px]',
          current ? 'bg-card font-medium text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
          f.kind === 'attention' && !current && 'text-destructive',
        )}
      >
        <span className="shrink-0"><FilterIcon filter={f} /></span>
        <span className="min-w-0 flex-1 truncate">{filterLabel(f)}</span>
        <span className="text-[12px] tabular-nums text-muted-foreground">{countOf(counts, f)}</span>
      </button>
    );
  };
  return (
    <nav aria-label={t('triggersView.filters.label')} className="flex flex-col gap-0.5">
      {top.map(entry)}
      <div className="mx-2.5 mb-1 mt-5 text-[11.5px] font-medium text-muted-foreground">{t('triggersView.filters.when')}</div>
      {sources.map(entry)}
      {actions.length ? <div className="mx-2.5 mb-1 mt-5 text-[11.5px] font-medium text-muted-foreground">{t('triggersView.filters.then')}</div> : null}
      {actions.map(entry)}
    </nav>
  );
}

/** The same filters as a native menu: a phone, or a column too narrow. */
export function FilterSelect({ items, filter, onFilter }: { items: readonly Automation[]; filter: ViewFilter; onFilter: (f: ViewFilter) => void }): React.ReactElement {
  const counts = countBy(items);
  const { top, sources, actions } = offered(counts);
  const option = (f: ViewFilter) => {
    const value = filterToSearch(f) ?? 'all';
    return <option key={value} value={value}>{`${filterLabel(f)} (${countOf(counts, f)})`}</option>;
  };
  return (
    <select
      aria-label={t('triggersView.filters.label')}
      value={filterToSearch(filter) ?? 'all'}
      onChange={(e) => onFilter(filterFromSearch(`?filter=${encodeURIComponent(e.target.value)}`))}
      data-triggers-filter-select=""
      className="h-9 w-full rounded-lg bg-field px-3 text-[13px] outline-none [@media_(pointer:coarse)]:text-[16px] focus-visible:ring-1 focus-visible:ring-ring"
    >
      {top.map(option)}
      <optgroup label={t('triggersView.filters.when')}>{sources.map(option)}</optgroup>
      {actions.length ? <optgroup label={t('triggersView.filters.then')}>{actions.map(option)}</optgroup> : null}
    </select>
  );
}

function Status({ item, now }: { item: Automation; now: number }): React.ReactElement | null {
  if (item.attention) {
    return <span className="shrink-0 whitespace-nowrap text-[11.5px] text-destructive">{attentionTag(item.attention)}</span>;
  }
  if (!item.enabled) {
    return <span className="shrink-0 whitespace-nowrap rounded-full bg-muted px-2 py-0.5 text-[11.5px] text-muted-foreground">{t('triggersView.paused')}</span>;
  }
  const next = item.source === 'schedule' && item.next_run_at && item.next_run_at > now ? item.next_run_at : null;
  const last = item.last_run_at;
  if (!next && !last) {
    return <span className="shrink-0 whitespace-nowrap text-[11.5px] text-muted-foreground">{t(item.source === 'webhook' ? 'triggersView.neverCalled' : 'triggersView.neverRun')}</span>;
  }
  return (
    <span className="flex shrink-0 flex-col items-end whitespace-nowrap text-[11.5px] leading-tight text-muted-foreground">
      {next ? <span className="text-foreground/80">{t('triggersView.nextIn', { when: formatRelativeTime(next, now) })}</span> : null}
      {last ? <span>{t('triggersView.lastAt', { when: formatRelativeTime(last, now) })}</span> : null}
    </span>
  );
}

export function AutomationRows({ groups, selected, onOpen, agentLabel, now }: {
  groups: readonly Group[];
  selected: string | null;
  onOpen: (item: Automation) => void;
  agentLabel: (name: string) => string;
  now: number;
}): React.ReactElement {
  return (
    <div className="flex flex-col gap-1 px-2 pb-4">
      {groups.map((group) => (
        <section key={group.key} aria-label={t(`triggersView.groups.${group.key}`)} data-triggers-group={group.key}>
          <h2 className={cn('m-0 px-4 pb-1.5 pt-3 text-[11.5px] font-medium', group.key === 'attention' ? 'text-destructive' : 'text-muted-foreground')}>
            {t(`triggersView.groups.${group.key}`)}
          </h2>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {group.items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => onOpen(item)}
                  aria-current={item.id === selected ? 'true' : undefined}
                  data-automation={item.id}
                  data-automation-name={item.name}
                  className={cn('flex w-full items-center gap-3 rounded-xl px-4 py-2.5 text-left', item.id === selected ? 'bg-muted' : 'hover:bg-muted/50')}
                >
                  <SourceTile source={item.source} />
                  <span className={cn('min-w-0 flex-1', !item.enabled && !item.attention && 'opacity-55')}>
                    <span className="block truncate text-[13.5px] font-medium">{item.name}</span>
                    <span className="block truncate text-[12px] text-muted-foreground">
                      {whenText(item)} <span aria-hidden>→</span> {thenText(item.actions, agentLabel)}
                    </span>
                  </span>
                  <Status item={item} now={now} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
