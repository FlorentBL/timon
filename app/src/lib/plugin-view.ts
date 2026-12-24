/**
 * The "plugin on screen" of the Plugins area: what the catalog says of a plugin
 * and what this machine has of it, in one shape every screen reads. Built on
 * the two card mappings (`toCardData`, `catalogCardData`), so a refusal or a
 * title reads the same here as on a card.
 */
import type { PluginCardData } from '@/components/plugin-card';
import { BRAND_ALIASES, BRAND_KEYS } from '@/components/brand-mark';
import { catalogCardData, type CatalogEntry, type CatalogTrust } from './marketplace';
import { toCardData, type PluginPublic } from './plugin-gallery';
import { categoryOf, PLUGIN_CATEGORIES, type PluginCategory } from './plugin-categories';
import type { PluginSort, TrustFilter } from './plugins-routes';
import { matchFields, searchTerms, type SearchHit } from './plugin-search';
import { isProPlugin } from './plugin-pro';
import { t } from './i18n';
import { compareText } from './intl';

/** `blocked`: installed and refused by the daemon. `refused`: the catalog's entry is not installable. */
export type PluginState = 'available' | 'active' | 'disabled' | 'blocked' | 'refused';

export type PluginView = {
  id: string;
  name: string;
  description: string | null;
  category: PluginCategory;
  publisher: string | null;
  /** The catalog's handle; `null` for a plugin the catalog does not list. */
  publisherHandle: string | null;
  trust: CatalogTrust | null;
  state: PluginState;
  /** Installed version, else the one the catalog offers. */
  version: string | null;
  /** The newer version waiting to be applied. */
  update: string | null;
  /** Why it is not running or not offered, in the reader's language. */
  refusal: string | null;
  revoked: boolean;
  /** A module of the product: listed with the modules, not in the categories. */
  bundled: boolean;
  /** Part of Timon Pro: downloaded with a licence. */
  pro: boolean;
  installs: number | null;
  keywords: string[];
  /** The catalog's or the package's name when `name` is Timon's own: the search finds both. */
  aliases: string[];
  /** Logo key of a provider, drawn instead of the category's picto. */
  brand: string | null;
  iconUrl: string | null;
  installed: PluginPublic | null;
  entry: CatalogEntry | null;
  card: PluginCardData;
};

/** The catalog fields a remote machine on an older daemon does not send. */
type ListedExtras = Partial<Pick<CatalogEntry, 'categories' | 'keywords' | 'installs' | 'publisherName'>>;

/** A provider's logo, read from its id; `null` keeps the category's picto. */
export function brandOf(id: string, kinds: readonly string[]): string | null {
  if (!kinds.includes('provider')) return null;
  const words = id.replace(/^@[^/]+\//, '').split(/[-_.]/).map((word) => BRAND_ALIASES[word] ?? word);
  return words.find((word) => BRAND_KEYS.includes(word)) ?? null;
}

function otherNames(shown: string, names: ReadonlyArray<string | null | undefined>): string[] {
  return [...new Set(names.filter((name): name is string => Boolean(name) && name !== shown))];
}

function installedView(plugin: PluginPublic, entry: CatalogEntry | null): PluginView {
  const card = toCardData(plugin);
  const listed: ListedExtras | null = entry;
  const ours = plugin.source === 'bundled' || plugin.builtin === true || plugin.id.startsWith('@timon/');
  return {
    id: plugin.id,
    name: card.label,
    description: card.description ?? entry?.description ?? null,
    category: categoryOf(plugin.categories ?? listed?.categories, plugin.kind),
    publisher: listed?.publisherName ?? entry?.publisher ?? plugin.author,
    publisherHandle: entry?.publisher ?? null,
    trust: entry?.trust ?? (ours ? 'official' : null),
    state: card.blockedReason !== null ? 'blocked' : card.enabled ? 'active' : 'disabled',
    version: card.version,
    update: plugin.source === 'bundled' ? null : plugin.update?.version ?? null,
    refusal: card.blockedReason,
    revoked: card.revoked === true,
    bundled: plugin.source === 'bundled',
    pro: !ours && isProPlugin(plugin.id, entry),
    installs: listed?.installs ?? null,
    keywords: listed?.keywords ?? [],
    aliases: otherNames(card.label, [entry?.label, plugin.label]),
    brand: brandOf(plugin.id, plugin.kind),
    iconUrl: card.iconUrl ?? null,
    installed: plugin,
    entry,
    card,
  };
}

function availableView(entry: CatalogEntry): PluginView {
  const card = catalogCardData(entry, null, null);
  const listed: ListedExtras = entry;
  return {
    id: entry.id,
    name: card.label,
    description: card.description,
    category: categoryOf(listed.categories),
    publisher: listed.publisherName ?? entry.publisher,
    publisherHandle: entry.publisher,
    trust: entry.trust,
    state: entry.refusal ? 'refused' : 'available',
    version: entry.version,
    update: null,
    refusal: card.blockedReason,
    revoked: card.revoked === true,
    bundled: false,
    pro: isProPlugin(entry.id, entry),
    installs: listed.installs ?? null,
    keywords: listed.keywords ?? [],
    aliases: otherNames(card.label, [entry.label]),
    brand: brandOf(entry.id, []),
    iconUrl: null,
    installed: null,
    entry,
    card,
  };
}

/** Installed plugins and modules, then what the catalog offers that is not here. One entry per id. */
export function pluginViews(installed: readonly PluginPublic[], catalog: readonly CatalogEntry[]): PluginView[] {
  const listed = new Map(catalog.map((entry) => [entry.id, entry]));
  const here = new Set(installed.map((plugin) => plugin.id));
  return [
    ...installed.map((plugin) => installedView(plugin, plugin.source === 'bundled' ? null : listed.get(plugin.id) ?? null)),
    ...catalog.filter((entry) => !here.has(entry.id)).map(availableView),
  ];
}

/** What the categories, the search and Discover show: everything but the product's own modules. */
export function directoryViews(views: readonly PluginView[]): PluginView[] {
  return views.filter((view) => !view.bundled);
}

export function moduleViews(views: readonly PluginView[]): PluginView[] {
  return views.filter((view) => view.bundled);
}

/** The categories that hold something, in the table's order. */
export function categoryCounts(views: readonly PluginView[]): Array<{ category: PluginCategory; count: number }> {
  return PLUGIN_CATEGORIES
    .map((category) => ({ category, count: views.filter((view) => !view.bundled && view.category === category).length }))
    .filter(({ count }) => count > 0);
}

/** How a plugin answers a search; `null` when one of the words is nowhere in it. */
export function searchView(view: PluginView, terms: readonly string[]): SearchHit | null {
  return matchFields(terms, {
    name: [view.name, ...view.aliases],
    description: view.description ? [view.description] : [],
    keyword: [...view.keywords, view.id],
    category: [view.category, t(`pluginsArea.categories.${view.category}.name`)],
    publisher: [view.publisher, view.publisherHandle].filter((text): text is string => Boolean(text)),
  });
}

export function matchesView(view: PluginView, query: string): boolean {
  return searchView(view, searchTerms(query)) !== null;
}

/** The filter of the Installed screen: the name or the id, whatever the accents. */
export function matchesName(view: PluginView, query: string): boolean {
  const needle = fold(query);
  if (!needle) return true;
  return [view.name, ...view.aliases, view.id].some((name) => fold(name).includes(needle));
}

export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
}

export function filterViews(views: readonly PluginView[], filter: { q?: string; trust?: TrustFilter; only?: 'all' | 'available' }): PluginView[] {
  return views.filter((view) =>
    matchesView(view, filter.q ?? '')
    && (!filter.trust || filter.trust === 'all' || view.trust === filter.trust)
    && (filter.only !== 'available' || view.installed === null));
}

/** `relevance`: the best answer to the search first, then the most installed. */
export function sortViews(views: readonly PluginView[], sort: PluginSort, query = ''): PluginView[] {
  const terms = searchTerms(query);
  const byName = (a: PluginView, b: PluginView): number => compareText(a.name, b.name);
  const byInstalls = (a: PluginView, b: PluginView): number => (b.installs ?? 0) - (a.installs ?? 0) || byName(a, b);
  if (sort === 'name') return [...views].sort(byName);
  if (sort === 'installs' || terms.length === 0) return [...views].sort(byInstalls);
  const scores = new Map(views.map((view) => [view, searchView(view, terms)?.score ?? 0]));
  return [...views].sort((a, b) => scores.get(b)! - scores.get(a)! || byInstalls(a, b));
}

export type InstalledGroup = 'attention' | 'updates' | 'active' | 'disabled';

/** A package nobody signed: said discreetly wherever it is listed, never a fault by itself. */
export function isUnsigned(view: PluginView): boolean {
  return view.installed !== null && view.card.signed === false && view.card.builtin !== true;
}

/**
 * The Installed screen's groups: each plugin in one, by what it asks of the
 * reader first. To check is only what does not run although it is wanted:
 * refused by the daemon (not loaded, revoked), or waiting for an approval on
 * this computer. An unsigned plugin that runs is on, or off, like any other.
 */
export function groupInstalled(views: readonly PluginView[]): Array<{ group: InstalledGroup; views: PluginView[] }> {
  const toCheck = (view: PluginView): boolean =>
    view.state === 'blocked' || (view.card.awaitingApproval === true && view.state !== 'disabled');
  const groupOf = (view: PluginView): InstalledGroup =>
    toCheck(view) ? 'attention' : view.update ? 'updates' : view.state === 'disabled' ? 'disabled' : 'active';
  const mine = sortViews(views.filter((view) => view.installed !== null && !view.bundled), 'name');
  return (['attention', 'updates', 'active', 'disabled'] as const)
    .map((group) => ({ group, views: mine.filter((view) => groupOf(view) === group) }))
    .filter((entry) => entry.views.length > 0);
}
