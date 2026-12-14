'use client';

/**
 * The top of the Projects view: the "To do" band, the bar of the filter a box
 * sets with its grouped action, and the controls of the page's order (a
 * funnel opening a menu), layout and state lines. The counts, the sort and the
 * run come from `todo-band.ts`.
 *
 * Colour stays scarce (the page read as a Christmas tree): a box is a neutral
 * surface, its number and label neutral text; only its picto takes a tint,
 * the one attention tint, or red for what is broken.
 */

import type { CSSProperties, ReactElement, ReactNode } from 'react';
import Link from 'next/link';
import { Activity, Check, CircleAlert, LayoutGrid, List, ListFilter, Loader2, X } from 'lucide-react';
import { external } from '@/components/project-signal/external-href';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { t } from '@/lib/i18n';
import { MENU_FOLLOWS } from '@/lib/menu-colours';
import { cn } from '@/lib/utils';
import {
  bandColumns, boxText, bulkActionOf, LAYOUTS, SORT_MODES,
  type BandBox, type BulkProgress, type Layout, type SignalsMode, type SortMode,
} from './todo-band';

/** The one attention tint: muted enough not to glare on a dark background. */
const ATTENTION_TINT = 'text-amber-700/80 dark:text-amber-300/70';
const BROKEN_TINT = 'text-red-600 dark:text-red-400/90';

export function TodoBand({ boxes, active, onToggle }: {
  boxes: readonly BandBox[];
  active: string | null;
  onToggle: (box: BandBox) => void;
}) {
  if (boxes.length === 0) return null;
  return (
    <section aria-labelledby="todo-band" className="flex flex-col gap-2" data-todo-band>
      <h2 id="todo-band" className="px-1 text-[12px] font-medium text-muted-foreground">{t('agentsGrid.band.title')}</h2>
      {/* The boxes share the whole width, one equal column each on a wide
          screen; narrower, as many 9rem columns as fit, wrapping cleanly. */}
      <div
        style={{ '--band-cols': bandColumns(boxes.length) } as CSSProperties}
        className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,9rem),1fr))] lg:[grid-template-columns:repeat(var(--band-cols),minmax(0,1fr))]"
      >
        {boxes.map((box) => {
          const on = active === box.key;
          const broken = box.problem.tone === 'broken';
          const label = boxText(box);
          return (
            <Tip key={box.key} label={on ? t('agentsGrid.band.showAll') : t('agentsGrid.band.filter', { label })}>
            <button
              type="button"
              data-todo-box={box.key}
              aria-pressed={on}
              onClick={() => onToggle(box)}
              className={cn(
                'flex min-w-0 items-center gap-2 rounded-xl px-2.5 py-2 text-left outline-none transition-colors motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ring',
                // On the page like a section: its first step, the next on hover and pressed.
                on ? 'bg-[var(--timon-step-2)] ring-2 ring-ring/60' : 'bg-[var(--timon-step-1)] hover:bg-[var(--timon-step-2)]',
              )}
            >
              <span
                className={cn(
                  'grid size-7 shrink-0 place-items-center rounded-lg bg-foreground/[0.05] [&_svg]:size-4',
                  broken ? BROKEN_TINT : ATTENTION_TINT,
                )}
              >
                {box.problem.icon ?? <CircleAlert aria-hidden />}
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="text-[18px] font-semibold leading-tight tabular-nums">{box.slugs.length}</span>
                <span className="line-clamp-2 text-[12px] leading-tight text-muted-foreground">{label}</span>
              </span>
            </button>
            </Tip>
          );
        })}
      </div>
    </section>
  );
}

/**
 * The bar of an active filter: what it shows, the box's grouped action with
 * its progress and failures, and the way back to every project.
 */
export function FilterBar({ box, shown, pending, progress, nameOf, onRun, onClear }: {
  /** The box the filter came from; `null` once no project has the problem any more. */
  box: BandBox | null;
  /** Projects the filter shows. */
  shown: number;
  /** Projects that still have the problem: what the grouped action would act on. */
  pending: number;
  progress: BulkProgress | null;
  nameOf: (slug: string) => string;
  onRun: () => void;
  onClear: () => void;
}) {
  const action = box ? bulkActionOf(box, pending) : null;
  const running = progress?.running === true;
  let control: ReactNode = null;
  if (action?.kind === 'run') {
    control = (
      <Button size="sm" className="h-8 gap-1.5" disabled={running || pending === 0} onClick={onRun} data-todo-bulk={box?.key}>
        {running && <Loader2 aria-hidden className="size-3.5 animate-spin" />}
        {running
          ? t('agentsGrid.band.bulk.running', { done: progress?.done ?? 0, total: progress?.total ?? 0 })
          : action.label}
      </Button>
    );
  } else if (action?.kind === 'open') {
    control = (
      <Button asChild size="sm" className="h-8">
        {external(action.href)
          ? <a href={action.href} target="_blank" rel="noreferrer">{action.label}</a>
          : <Link href={action.href} prefetch={false}>{action.label}</Link>}
      </Button>
    );
  }
  const finished = progress && !progress.running ? progress : null;
  const succeeded = finished ? finished.done - finished.failures.length : 0;

  return (
    <div className="flex flex-col gap-1.5 rounded-xl bg-[var(--timon-step-1)] px-3 py-2" data-todo-filter={box?.key ?? ''} role="region" aria-label={t('agentsGrid.band.filterBar')}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-[12.5px]">
          {t('agentsGrid.band.showing', { count: shown })}
        </span>
        {finished && (
          <span role="status" className="text-[12px] tabular-nums text-muted-foreground">
            {finished.failures.length > 0
              ? t('agentsGrid.band.bulk.doneWithFailures', { done: succeeded, failed: finished.failures.length })
              : t('agentsGrid.band.bulk.done', { count: succeeded })}
          </span>
        )}
        {box && action === null && <span className="text-[12px] text-muted-foreground">{t('agentsGrid.band.bulk.oneByOne')}</span>}
        {control}
        <Button variant="ghost" size="sm" className="h-8 gap-1.5 text-muted-foreground" onClick={onClear}>
          <X aria-hidden className="size-3.5" />
          {t('agentsGrid.band.showAll')}
        </Button>
      </div>
      {progress && progress.failures.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-[12px] text-red-600 dark:text-red-400">
          {progress.failures.map((f) => (
            <li key={f.slug} className="truncate" title={f.error}>
              <span className="font-medium">{nameOf(f.slug)}</span> — {f.error}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Two buttons side by side, one pressed: the layout. */
function Segments<K extends string>({ label, options, value, onChange }: {
  label: string;
  options: readonly { key: K; label: string; icon?: ReactElement }[];
  value: K;
  onChange: (key: K) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex items-center gap-0.5 rounded-lg bg-[var(--timon-step-1)] p-0.5">
      {options.map((option) => {
        const on = option.key === value;
        const button = (
          <button
            key={option.key}
            type="button"
            aria-pressed={on}
            aria-label={option.icon ? option.label : undefined}
            onClick={() => onChange(option.key)}
            // The picto has no colour of its own: it takes the button's, at rest, on hover and pressed.
            className={cn(
              'inline-flex h-7 items-center justify-center gap-1 rounded-md text-[11.5px] font-medium outline-none transition-colors motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ring',
              option.icon ? 'w-7' : 'px-2',
              on ? 'bg-foreground/[0.08] text-foreground' : 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground',
            )}
          >
            {option.icon ?? option.label}
          </button>
        );
        // An icon alone says nothing to a pointer: its name comes up in a tooltip.
        return option.icon ? <Tip key={option.key} label={option.label}>{button}</Tip> : button;
      })}
    </div>
  );
}

/** A real tooltip over a button, below it. */
function Tip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

const SORT_LABEL: Record<SortMode, () => string> = {
  activity: () => t('agentsGrid.band.sort.activity'),
  urgency: () => t('agentsGrid.band.sort.urgency'),
  name: () => t('agentsGrid.band.sort.name'),
};

/**
 * The sort: a funnel beside the search, whose tooltip says the order in
 * force, opening a menu of the three orders with a check on the current one.
 * A menu rather than segments: the toolbar keeps to a row of pictos.
 */
export function SortMenu({ value, onChange }: { value: SortMode; onChange: (mode: SortMode) => void }) {
  const current = t('agentsGrid.band.sort.current', { mode: SORT_LABEL[value]() });
  return (
    <div className="flex items-center rounded-lg bg-[var(--timon-step-1)] p-0.5">
      {/* Not modal: it opens nothing, and a modal menu would lock the page's scroll under it. */}
      <DropdownMenu modal={false}>
        <Tip label={current}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={current}
              data-sort-menu={value}
              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors motion-reduce:transition-none hover:bg-foreground/[0.05] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-foreground/[0.08] data-[state=open]:text-foreground"
            >
              <ListFilter aria-hidden className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent align="end" className="min-w-40" aria-label={t('agentsGrid.band.sort.label')}>
          {SORT_MODES.map((mode) => {
            const on = mode === value;
            return (
              <DropdownMenuItem
                key={mode}
                role="menuitemradio"
                aria-checked={on}
                data-sort-mode={mode}
                onSelect={() => onChange(mode)}
              >
                <Check aria-hidden className={cn(MENU_FOLLOWS, !on && 'invisible')} />
                {SORT_LABEL[mode]()}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/**
 * Shows or hides every project's state lines at once (git, the containers, a
 * plugin's CI…): pressed while they show. An icon with a real tooltip, beside
 * the layout's buttons and drawn like them.
 */
export function SignalsToggle({ value, onChange }: { value: SignalsMode; onChange: (mode: SignalsMode) => void }) {
  const shown = value === 'shown';
  const label = shown ? t('agentsGrid.band.signals.hide') : t('agentsGrid.band.signals.show');
  return (
    <div className="flex items-center rounded-lg bg-[var(--timon-step-1)] p-0.5">
      <Tip label={label}>
        <button
          type="button"
          aria-pressed={shown}
          aria-label={t('agentsGrid.band.signals.label')}
          onClick={() => onChange(shown ? 'hidden' : 'shown')}
          data-signals-toggle={value}
          className={cn(
            'inline-flex size-7 items-center justify-center rounded-md outline-none transition-colors motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ring',
            shown ? 'bg-foreground/[0.08] text-foreground' : 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground',
          )}
        >
          <Activity aria-hidden className="size-3.5" />
        </button>
      </Tip>
    </div>
  );
}

const LAYOUT_OPTION: Record<Layout, () => { label: string; icon: ReactElement }> = {
  cards: () => ({ label: t('agentsGrid.band.layout.cards'), icon: <LayoutGrid aria-hidden className="size-3.5" /> }),
  list: () => ({ label: t('agentsGrid.band.layout.list'), icon: <List aria-hidden className="size-3.5" /> }),
};

export function LayoutToggle({ value, onChange }: { value: Layout; onChange: (layout: Layout) => void }) {
  return (
    <Segments
      label={t('agentsGrid.band.layout.label')}
      options={LAYOUTS.map((key) => ({ key, ...LAYOUT_OPTION[key]() }))}
      value={value}
      onChange={onChange}
    />
  );
}
