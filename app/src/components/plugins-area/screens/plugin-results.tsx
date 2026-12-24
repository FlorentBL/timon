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
import { filterViews, searchView, type PluginView } from '@/lib/plugin-view';
import { SORTS, TRUST_FILTERS, type ListFilters, type PluginSort } from '@/lib/plugins-routes';
import { cn } from '@/lib/utils';
import { usePluginsArea } from '../area-data';
import { askAgentFor } from '../ask-agent';
import { connectorBrowseEntry, pluginEntry, skillBrowseEntry, sortEntries } from '../browse';
import { CARD_COLUMNS } from '../card-shell';
import type { ConnectorEntry } from '../connectors/source';
import { ConnectorEntryRow } from '../items/entry-rows';
import { PluginEmptyState, RowList } from '../pieces';
import { Loading } from '../screen-parts';
import { useSkillGestures } from '../skills/gestures';
import { SkillEntryRow } from '../skills/lists';
import type { SkillEntry } from '../skills/source';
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

const NO_CONNECTORS: readonly ConnectorEntry[] = [];
const NO_SKILLS: readonly SkillEntry[] = [];

type SkillLineProps = { entry: SkillEntry; highlight?: string[]; layout?: 'card' };

/** A skill among the results. Its own gestures: they read the area's skills, which a list without any does not ask for. */
function SkillLine({ entry, highlight, layout }: SkillLineProps): ReactElement {
  const gestures = useSkillGestures();
  return (
    <>
      <SkillEntryRow entry={entry} layout={layout ?? 'row'} highlight={highlight} gestures={gestures} tagged />
      {gestures.dialogs}
    </>
  );
}

function ResultList({ layout, children }: { layout?: 'card'; children: ReactNode }): ReactElement {
  return layout === 'card' ? <ul className={CARD_COLUMNS}>{children}</ul> : <RowList>{children}</RowList>;
}

/** Whether the catalog has answered: until then, "nobody made it" cannot be said. */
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

export function PluginResults({ found, connectors = NO_CONNECTORS, skills = NO_SKILLS, filters, write, showCategory, wanted, nothing, layout, reading = false, noPlugins = false }: {
  /** The screen's plugins that answer the search, before the chips. */
  found: PluginView[];
  /** The MCP connectors and the skills that answer it too, listed with them. */
  connectors?: readonly ConnectorEntry[];
  skills?: readonly SkillEntry[];
  filters: ListFilters;
  write: (next: Partial<ListFilters>) => void;
  showCategory: boolean;
  /** What the reader was after, for the agent asked to make it. */
  wanted: string;
  /** Said instead of the invitation to ask an agent. */
  nothing?: string;
  /** `card`: a grid of cards, each saying its type. A list of lines by default. */
  layout?: 'card';
  /** The connectors or the skills are still being read. */
  reading?: boolean;
  /** This list holds no plugin for this viewer: nothing to wait for there. */
  noPlugins?: boolean;
}): ReactElement {
  const { catalogOn } = usePluginsArea();
  const { pending, known } = useCatalogRead();
  const ask = useAskAgent(wanted);
  const terms = searchTerms(filters.q);
  const only = catalogOn ? filters.only : 'all';
  const trust = catalogOn ? filters.trust : 'all';
  const narrowed = filterViews(found, { only });
  const offered = connectors.filter((entry) => only !== 'available' || entry.health === 'available');
  // "Relevance" means nothing without a search, "most installed" nothing without a count.
  const counted = found.some((view) => view.installs !== null);
  const sorts = SORTS.filter((sort) => (sort !== 'relevance' || terms.length > 0) && (sort !== 'installs' || counted));
  const sort: PluginSort = sorts.includes(filters.sort) ? filters.sort : sorts[0]!;
  // A skill is already there: it is no answer to "not installed".
  const offeredSkills = only === 'available' ? NO_SKILLS : skills;
  // Neither has a publisher signature: the trust filter is about plugins only.
  const unsigned = [...offered.map(connectorBrowseEntry), ...offeredSkills.map(skillBrowseEntry)];
  const shown = sortEntries([
    ...filterViews(narrowed, { trust }).map(pluginEntry),
    ...(trust === 'all' ? unsigned : []),
  ], sort, filters.q);
  const trustShown = catalogOn && found.length > 0;

  if (found.length === 0 && connectors.length === 0 && skills.length === 0) {
    if ((pending && !noPlugins) || reading) return <Loading />;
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
        {trustShown && (
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t('pluginsPage.discover.trustLabel')}>
            {TRUST_FILTERS.map((value) => {
              const count = filterViews(narrowed, { trust: value }).length + (value === 'all' ? unsigned.length : 0);
              if (count === 0 && value !== 'all' && value !== trust) return null;
              return (
                <Chip key={value} role="radio" on={trust === value} onClick={() => write({ trust: value })}>
                  {value === 'all' ? t('pluginsList.anyTrust') : t(`pluginsPage.catalog.trust.${value}`)}
                  <span className="tabular-nums opacity-65">{count}</span>
                </Chip>
              );
            })}
          </div>
        )}
        {catalogOn && (
          <>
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
      <ResultList layout={layout}>
        {shown.map((entry) => {
          const highlight = terms.length > 0 ? terms : undefined;
          if (entry.kind === 'connector') {
            return (
              <li key={entry.key} className="min-w-0">
                <ConnectorEntryRow entry={entry.connector} highlight={highlight} layout={layout} />
              </li>
            );
          }
          if (entry.kind === 'skill') {
            return (
              <li key={entry.key} className="min-w-0">
                <SkillLine entry={entry.skill} highlight={highlight} layout={layout} />
              </li>
            );
          }
          const { view } = entry;
          const hidden = terms.length > 0 ? searchView(view, terms)?.hidden ?? [] : [];
          const meta = rowMeta(view, { category: showCategory });
          return (
            <ViewRow
              key={entry.key}
              view={view}
              lines={2}
              layout={layout}
              highlight={highlight}
              meta={hidden.length > 0 ? [...meta, t('pluginsList.matches', { words: hidden.join(', ') })] : meta}
              action={<DirectoryAction view={view} />}
            />
          );
        })}
      </ResultList>
    </>
  );
}
