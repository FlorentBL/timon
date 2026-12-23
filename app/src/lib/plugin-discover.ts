/**
 * What Discover shows, and by which rule. The plugins put forward are the ones
 * the catalog designates, else the selection shipped with Timon; every other
 * card and section is a plain rule over what is here and what the catalog says,
 * and an empty one is not shown.
 */
import { SHIPPED_FEATURES, type ShippedFeature } from './discover-featured';
import { catalogMediaProxyUrl, type CatalogEntry } from './marketplace';
import type { PluginCategory } from './plugin-categories';
import { directoryViews, sortViews, type PluginView } from './plugin-view';

/** The large card and the one beside it. */
const FEATURED = 2;
const SUBSCRIPTIONS = 10;
const POPULAR = 6;
const COMMUNITY = 4;
const CATEGORY_CARDS = 4;

/** The order categories are offered in; AI and voice have cards of their own. */
const CATEGORY_ORDER: readonly PluginCategory[] = [
  'communication', 'development', 'agents', 'appearance', 'publishing', 'monitoring', 'other',
];

/** A plugin of the catalog that can be had, or already is, on this machine. */
function offered(view: PluginView): boolean {
  return view.entry !== null && view.state !== 'refused' && view.state !== 'blocked';
}

/** A screenshot the daemon serves, from the catalog's page or from the installed package. */
export function screenshotOf(view: PluginView): string | null {
  return catalogMediaProxyUrl(view.entry?.screenshots?.[0] ?? null) ?? view.card.screenshots[0] ?? view.card.coverUrl ?? null;
}

/**
 * The catalog's own selection: `featured` is `true` or a rank, the lowest first.
 * It comes from the network: any other shape, or none, designates nothing.
 */
function featuredRank(entry: CatalogEntry | null): number | null {
  const featured: unknown = entry?.featured;
  if (featured === true) return Number.MAX_SAFE_INTEGER;
  return typeof featured === 'number' && Number.isFinite(featured) ? featured : null;
}

export type FeatureStatus = 'installed' | 'available' | 'soon';

export type Feature = {
  id: string;
  /** `null` for a plugin neither installed nor listed. */
  view: PluginView | null;
  /** What Timon ships about it: its words and its picture. */
  shipped: ShippedFeature | null;
  /** `null` until the catalog is read: not being listed yet says nothing. */
  status: FeatureStatus | null;
};

/** `known`: the catalog has been read, so what it does not list is not there yet. */
function statusOf(view: PluginView | null, known: boolean): FeatureStatus | null {
  if (view?.installed) return 'installed';
  if (view?.entry) return 'available';
  return known ? 'soon' : null;
}

export function featuredPlugins(views: readonly PluginView[], known = true): Feature[] {
  const directory = directoryViews(views);
  const shipped = new Map(SHIPPED_FEATURES.map((feature) => [feature.id, feature]));
  const designated = sortViews(directory.filter((view) => offered(view) && featuredRank(view.entry) !== null), 'name')
    .sort((a, b) => featuredRank(a.entry)! - featuredRank(b.entry)!)
    .map((view) => view.id);
  const ids = designated.length > 0 ? designated : SHIPPED_FEATURES.map((feature) => feature.id);
  return ids.slice(0, FEATURED).map((id) => {
    const view = directory.find((candidate) => candidate.id === id) ?? null;
    return { id, view, shipped: shipped.get(id) ?? null, status: statusOf(view, known) };
  });
}

/** The AI providers: what is here first, then the most installed. */
export function subscriptionViews(views: readonly PluginView[]): PluginView[] {
  const here = (view: PluginView): number => (view.installed ? 1 : 0);
  return sortViews(directoryViews(views).filter((view) => view.category === 'ai'), 'installs')
    .sort((a, b) => here(b) - here(a))
    .slice(0, SUBSCRIPTIONS);
}

/** Not installed yet, by installs; a plugin whose count is unknown cannot be ranked. */
export function popularViews(views: readonly PluginView[], above: ReadonlySet<string>): PluginView[] {
  return sortViews(directoryViews(views).filter((view) =>
    offered(view) && view.state === 'available' && view.category !== 'ai' && view.installs !== null && !above.has(view.id)), 'installs')
    .slice(0, POPULAR);
}

export function communityViews(views: readonly PluginView[], above: ReadonlySet<string>): PluginView[] {
  return sortViews(directoryViews(views).filter((view) => offered(view) && view.trust === 'community' && !above.has(view.id)), 'installs')
    .slice(0, COMMUNITY);
}

/** The categories that hold something, with how many. */
export function categoryCards(views: readonly PluginView[]): Array<{ category: PluginCategory; count: number }> {
  const directory = directoryViews(views);
  return CATEGORY_ORDER
    .map((category) => ({ category, count: directory.filter((view) => view.category === category).length }))
    .filter(({ count }) => count > 0)
    .slice(0, CATEGORY_CARDS);
}

/** `featured` cards come first, the large one before the others; a `trio` card shares a row of three. */
export type BentoGroup = 'featured' | 'connectors' | 'trio' | 'category';

export type BentoSpan = {
  /** Of twelve, on a wide screen. */
  columns: number;
  /** Of twelve, on a medium one; a narrow screen gives every card the row. */
  mediumColumns: number;
  rows: 1 | 2;
};

const span = (columns: number, mediumColumns = columns, rows: 1 | 2 = 1): BentoSpan => ({ columns, mediumColumns, rows });

/** A row shared by `count` cards; on a medium screen, two by two, an odd last one alone. */
function shared(index: number, count: number): BentoSpan {
  const medium = count === 1 || (count % 2 === 1 && index === count - 1) ? 12 : 6;
  return span(12 / count, medium);
}

/**
 * Where each card stands, so that the grid closes without a hole whatever is
 * missing: a card that is not there leaves its room to its neighbours.
 */
export function bentoSpans(groups: readonly BentoGroup[]): BentoSpan[] {
  const total = (group: BentoGroup): number => groups.filter((candidate) => candidate === group).length;
  const featured = total('featured');
  const connectors = total('connectors') > 0;
  return groups.map((group, position) => {
    const index = groups.slice(0, position).filter((candidate) => candidate === group).length;
    if (group === 'trio' || group === 'category') return shared(index, total(group));
    // The large card, then what stands beside it.
    if (group === 'featured' && index === 0) {
      if (featured === 1) return connectors ? span(7, 12) : span(12);
      return span(7, 12, 2);
    }
    if (featured === 1) return span(5, 12);
    return connectors ? span(5, 6) : span(5, 12, 2);
  });
}
