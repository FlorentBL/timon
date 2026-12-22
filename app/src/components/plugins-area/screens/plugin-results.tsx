'use client';

/**
 * The list the search, a category and a publisher share: the trust filters and
 * what is not installed, the order, the rows with the searched words marked,
 * and what to say when nothing is left.
 */
import { useRef, type ReactElement, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { ChevronDown } from 'lucide-react';
import { toast } from 'sonner';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { t } from '@/lib/i18n';
import { searchTerms } from '@/lib/plugin-search';
import { filterViews, searchView, sortViews, type PluginView } from '@/lib/plugin-view';
import { SORTS, TRUST_FILTERS, type ListFilters, type PluginSort } from '@/lib/plugins-routes';
import { cn } from '@/lib/utils';
import { usePluginsArea } from '../area-data';
import { askAgentFor } from '../ask-agent';
import { PluginEmptyState, RowList } from '../pieces';
import { Loading } from '../screen-parts';
import { DirectoryAction, rowMeta, ViewRow } from '../view-row';

function Chip({ on, onClick, children, role }: { on: boolean; onClick: () => void; children: ReactNode; role?: 'radio' }): ReactElement {
  return (
    <button
      type="button"
      role={role}
      aria-checked={role ? on : undefined}
      aria-pressed={role ? undefined : on}
      onClick={onClick}
      className={cn(
        'inline-flex h-[30px] items-center gap-1.5 rounded-full px-3 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        on ? 'bg-foreground font-medium text-background' : 'bg-card text-muted-foreground hover:bg-muted hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}

/** Whether the catalog has answered: until then, « nobody made it » cannot be said. */
export function useCatalogRead(): { pending: boolean; known: boolean } {
  const { installed, catalogOn, catalog } = usePluginsArea();
  const answered = catalog.status !== null || catalog.error !== null;
  return {
    pending: installed === null || (catalogOn && !answered),
    known: catalogOn && !catalog.error && catalog.status !== null && catalog.status.index.seq !== null,
  };
}

/** The empty state's way out: a draft for the main agent, about `wanted`. */
export function useAskAgent(wanted: string): { label: string; run: () => void; primary: true } {
  const router = useRouter();
  const asking = useRef(false);
  const run = (): void => {
    if (asking.current) return;
    asking.current = true;
    const text = wanted ? t('pluginsList.ask.draft', { wanted }) : t('pluginsList.ask.draftAny');
    void askAgentFor(text, router)
      .then((asked) => { if (!asked) toast.error(t('pluginsList.ask.noAgent')); })
      .catch(() => { toast.error(t('pluginsList.ask.noAgent')); })
      .finally(() => { asking.current = false; });
  };
  return { label: t('pluginsList.ask.action'), run, primary: true };
}

export function PluginResults({ found, filters, write, showCategory, wanted, nothing }: {
  /** The screen's plugins that answer the search, before the chips. */
  found: PluginView[];
  filters: ListFilters;
  write: (next: Partial<ListFilters>) => void;
  showCategory: boolean;
  /** What the reader was after, for the agent asked to make it. */
  wanted: string;
  /** Said instead of the invitation to ask an agent. */
  nothing?: string;
}): ReactElement {
  const { catalogOn } = usePluginsArea();
  const { pending, known } = useCatalogRead();
  const ask = useAskAgent(wanted);
  const terms = searchTerms(filters.q);
  const only = catalogOn ? filters.only : 'all';
  const trust = catalogOn ? filters.trust : 'all';
  const narrowed = filterViews(found, { only });
  // « Relevance » means nothing without a search, « most installed » nothing without a count.
  const counted = found.some((view) => view.installs !== null);
  const sorts = SORTS.filter((sort) => (sort !== 'relevance' || terms.length > 0) && (sort !== 'installs' || counted));
  const sort: PluginSort = sorts.includes(filters.sort) ? filters.sort : sorts[0]!;
  const shown = sortViews(filterViews(narrowed, { trust }), sort, filters.q);

  if (found.length === 0) {
    if (pending) return <Loading />;
    if (nothing) return <PluginEmptyState title={nothing} />;
    return (
      <PluginEmptyState
        title={t(known ? 'pluginsList.ask.nobody' : 'pluginsList.ask.none')}
        text={t('pluginsList.ask.text')}
        action={ask}
      />
    );
  }

  return (
    <>
      <div className="mb-3 mt-5 flex flex-wrap items-center gap-1.5">
        {catalogOn && (
          <>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t('pluginsPage.discover.trustLabel')}>
              {TRUST_FILTERS.map((value) => {
                const count = filterViews(narrowed, { trust: value }).length;
                if (count === 0 && value !== 'all' && value !== trust) return null;
                return (
                  <Chip key={value} role="radio" on={trust === value} onClick={() => write({ trust: value })}>
                    {value === 'all' ? t('pluginsPage.typesAll') : t(`pluginsPage.catalog.trust.${value}`)}
                    <span className="tabular-nums opacity-65">{count}</span>
                  </Chip>
                );
              })}
            </div>
            <span className="flex-1" />
            <Chip on={only === 'available'} onClick={() => write({ only: only === 'available' ? 'all' : 'available' })}>
              {t('pluginsList.notInstalled')}
            </Chip>
          </>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger className={cn('inline-flex h-[30px] items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-muted-foreground hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', !catalogOn && 'ml-auto')}>
            {t(`pluginsList.sort.${sort}`)}
            <ChevronDown className="h-3.5 w-3.5" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuRadioGroup value={sort} onValueChange={(value) => write({ sort: value as PluginSort })}>
              {sorts.map((value) => <DropdownMenuRadioItem key={value} value={value}>{t(`pluginsList.sort.${value}`)}</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {shown.length === 0 && (
        <PluginEmptyState
          title={t('pluginsArea.pieces.noMatch')}
          action={{ label: t('pluginsArea.pieces.clearFilters'), run: () => write({ trust: 'all', only: 'all' }) }}
        />
      )}
      <RowList>
        {shown.map((view) => {
          const hidden = terms.length > 0 ? searchView(view, terms)?.hidden ?? [] : [];
          const meta = rowMeta(view, { category: showCategory });
          return (
            <ViewRow
              key={view.id}
              view={view}
              lines={2}
              highlight={terms.length > 0 ? terms : undefined}
              meta={hidden.length > 0 ? [...meta, t('pluginsList.matches', { words: hidden.join(', ') })] : meta}
              action={<DirectoryAction view={view} />}
            />
          );
        })}
      </RowList>
    </>
  );
}
