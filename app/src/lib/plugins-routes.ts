/**
 * The addresses of the Plugins area: one per view, shareable, and the ones the
 * area had before it kept working (notifications, settings links, bookmarks).
 *
 * The area holds three spaces. Connectors and Skills live under
 * `/plugins/connectors` and `/plugins/skills`: no plugin page can collide, they
 * are under `/plugins/catalog`, and `plugins` is a route no plugin may claim.
 */
import type { AppCardCategory } from '@/components/app-card/app-card-context';
import type { AreaSpace } from './area-spaces';
import { isPluginCategory, type PluginCategory } from './plugin-categories';

export const PLUGINS_HOME = '/plugins';
export const PLUGINS_INSTALLED = '/plugins/installed';
export const PLUGINS_MODULES = '/plugins/modules';
export const PLUGINS_SEARCH = '/plugins/search';

export const TRUST_FILTERS = ['all', 'official', 'verified', 'community'] as const;
export type TrustFilter = (typeof TRUST_FILTERS)[number];
export const SORTS = ['relevance', 'installs', 'name'] as const;
export type PluginSort = (typeof SORTS)[number];

/** What a list view reads from its address: the search and a category's page. */
export type ListFilters = {
  q: string;
  trust: TrustFilter;
  /** `available`: only what is not installed yet. */
  only: 'all' | 'available';
  sort: PluginSort;
};

export const NO_FILTERS: ListFilters = { q: '', trust: 'all', only: 'all', sort: 'relevance' };

type Params = { get(name: string): string | null };

export function readFilters(params: Params): ListFilters {
  const trust = params.get('trust') as TrustFilter | null;
  const sort = params.get('sort') as PluginSort | null;
  return {
    q: params.get('q') ?? '',
    trust: trust && TRUST_FILTERS.includes(trust) ? trust : 'all',
    only: params.get('only') === 'available' ? 'available' : 'all',
    sort: sort && SORTS.includes(sort) ? sort : 'relevance',
  };
}

function withQuery(path: string, entries: Array<[string, string | null]>): string {
  const params = new URLSearchParams();
  for (const [name, value] of entries) if (value) params.set(name, value);
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}

export function listHref(category: PluginCategory | null, filters: Partial<ListFilters> = {}): string {
  return filtersHref(category ? `/plugins/category/${category}` : PLUGINS_SEARCH, filters);
}

/** A list view's address with its filters; a publisher's page is one too. */
export function filtersHref(path: string, filters: Partial<ListFilters>): string {
  const next = { ...NO_FILTERS, ...filters };
  return withQuery(path, [
    ['q', next.q],
    ['trust', next.trust === 'all' ? null : next.trust],
    ['only', next.only === 'all' ? null : next.only],
    ['sort', next.sort === 'relevance' ? null : next.sort],
  ]);
}

/** Installed and Modules: a filter on their own list, plus the legacy provenance and type. */
export function installedHref(filters: { q?: string; p?: string | null; t?: string | null } = {}): string {
  return withQuery(PLUGINS_INSTALLED, [
    ['q', filters.q ?? null],
    ['p', filters.p && filters.p !== 'all' ? filters.p : null],
    ['t', filters.t && filters.t !== 'all' ? filters.t : null],
  ]);
}

export function modulesHref(q = ''): string {
  return withQuery(PLUGINS_MODULES, [['q', q]]);
}

/**
 * A plugin's page. An installed id may be scoped (`@scope/name`): each segment
 * is encoded on its own, so the path carries a real slash and never `%2F`,
 * which an ingress refuses.
 */
export function pluginHref(id: string): string {
  return `/plugins/catalog/${id.split('/').map((part) => encodeURIComponent(part).replace(/^%40/, '@')).join('/')}`;
}

/** The id of `/plugins/catalog/[...id]`, the old encoded form (`%40scope%2Fname`) included. */
export function pluginIdFromSegments(segments: readonly string[]): string {
  return segments.map((part) => {
    try { return decodeURIComponent(part); } catch { return part; }
  }).join('/');
}

/**
 * Where `/plugins?…` leads now, or `null` when `/plugins` itself is the answer.
 * The old gallery kept its whole state in the query of this one address.
 */
export function legacyTarget(params: Params): string | null {
  const plugin = params.get('plugin');
  const p = params.get('p');
  const t = params.get('t');
  const q = params.get('q');
  // One plugin named by a notification or a mission card: its page, with the
  // sheet open, where an approval is given.
  if (plugin) return `${pluginHref(plugin)}?sheet=1`;
  // `?q=@timon/machines` (Settings): a module of the product, listed with the modules.
  if (q?.startsWith('@timon/') && !t) return modulesHref(q);
  if (p || t || q) return installedHref({ q: q ?? '', p, t });
  return null;
}

export type PluginsLocation =
  | { view: 'home' }
  | { view: 'installed' }
  | { view: 'modules' }
  | { view: 'search' }
  | { view: 'category'; category: PluginCategory }
  | { view: 'publisher'; handle: string }
  | { view: 'plugin'; id: string };

/** Which view a path of the area shows: the sidebar marks it, the back button names it. */
export function pluginsLocation(pathname: string): PluginsLocation {
  const [, , first, ...rest] = pathname.split('/');
  if (first === 'installed') return { view: 'installed' };
  if (first === 'modules') return { view: 'modules' };
  if (first === 'search') return { view: 'search' };
  if (first === 'category' && rest[0] && isPluginCategory(rest[0])) return { view: 'category', category: rest[0] };
  if (first === 'publishers' && rest[0]) return { view: 'publisher', handle: pluginIdFromSegments([rest[0]]) };
  if (first === 'catalog' && rest.length > 0) return { view: 'plugin', id: pluginIdFromSegments(rest) };
  return { view: 'home' };
}

// ── The spaces ──────────────────────────────────────────────────────────────

export const CONNECTORS_HOME = '/plugins/connectors';
export const CONNECTORS_CONNECTED = '/plugins/connectors/connected';
export const SKILLS_HOME = '/plugins/skills';
export const SKILLS_IMPORT = '/plugins/skills/import';

export const SPACE_HOMES: Readonly<Record<AreaSpace, string>> = {
  plugins: PLUGINS_HOME,
  connectors: CONNECTORS_HOME,
  skills: SKILLS_HOME,
};

/** Where a skill comes from, as the Skills space files it. */
export const SKILL_ORIGINS = ['you', 'shipped', 'plugin', 'imported'] as const;
export type SkillOrigin = (typeof SKILL_ORIGINS)[number];

export function isSkillOrigin(value: string): value is SkillOrigin {
  return (SKILL_ORIGINS as readonly string[]).includes(value);
}

export const CONNECTOR_CATEGORIES: readonly AppCardCategory[] = ['code', 'data', 'design', 'productivity', 'business'];

export function isConnectorCategory(value: string): value is AppCardCategory {
  return (CONNECTOR_CATEGORIES as readonly string[]).includes(value);
}

export function spaceOfPath(pathname: string): AreaSpace {
  const second = pathname.split('/')[2];
  return second === 'connectors' || second === 'skills' ? second : 'plugins';
}

export function connectorsCategoryHref(category: AppCardCategory): string {
  return `${CONNECTORS_HOME}/category/${category}`;
}

export function connectorHref(id: string): string {
  return `${CONNECTORS_HOME}/item/${encodeURIComponent(id)}`;
}

export function skillsOriginHref(origin: SkillOrigin): string {
  return `${SKILLS_HOME}/origin/${origin}`;
}

/** `source` and `format` name one entry when several share an id. */
export function skillHref(id: string, source?: string | null, format?: string | null): string {
  return withQuery(`${SKILLS_HOME}/item/${encodeURIComponent(id)}`, [['source', source ?? null], ['format', format ?? null]]);
}

/** The results of `q` in one space: the address the one search field writes. */
export function spaceSearchHref(space: AreaSpace, q: string): string {
  if (space === 'plugins') return listHref(null, { q });
  return withQuery(`${SPACE_HOMES[space]}/search`, [['q', q]]);
}

export type ConnectorsLocation =
  | { view: 'home' }
  | { view: 'connected' }
  | { view: 'search' }
  | { view: 'category'; category: AppCardCategory }
  | { view: 'item'; id: string };

export function connectorsLocation(pathname: string): ConnectorsLocation {
  const [, , , first, second] = pathname.split('/');
  if (first === 'connected') return { view: 'connected' };
  if (first === 'search') return { view: 'search' };
  if (first === 'category' && second && isConnectorCategory(second)) return { view: 'category', category: second };
  if (first === 'item' && second) return { view: 'item', id: pluginIdFromSegments([second]) };
  return { view: 'home' };
}

export type SkillsLocation =
  | { view: 'home' }
  | { view: 'import' }
  | { view: 'search' }
  | { view: 'origin'; origin: SkillOrigin }
  | { view: 'item'; id: string };

export function skillsLocation(pathname: string): SkillsLocation {
  const [, , , first, second] = pathname.split('/');
  if (first === 'import') return { view: 'import' };
  if (first === 'search') return { view: 'search' };
  if (first === 'origin' && second && isSkillOrigin(second)) return { view: 'origin', origin: second };
  if (first === 'item' && second) return { view: 'item', id: pluginIdFromSegments([second]) };
  return { view: 'home' };
}

/**
 * Where an address of the former Capabilities page leads, every parameter kept
 * (an OAuth return comes back with `oauth`, `id` and `error`, and lands on
 * that connector's page). `/mcp` is also the remote MCP endpoint: only a
 * browser's navigation reaches its page.
 */
export function legacyAreaTarget(page: 'capabilities' | 'mcp' | 'skills', params: URLSearchParams): string {
  const rest = new URLSearchParams(params);
  const tab = rest.get('tab');
  rest.delete('tab');
  const space = page === 'skills' ? 'skills'
    : page === 'mcp' || tab === 'mcp' || (!tab && rest.has('oauth')) ? 'connectors'
    : 'skills';
  let path: string = SPACE_HOMES[space];
  // A sign-in lands on the page of the connector it was for.
  const signedIn = space === 'connectors' && rest.has('oauth') ? rest.get('id') : null;
  if (signedIn) {
    path = connectorHref(signedIn);
    rest.delete('id');
  }
  const text = rest.toString();
  return text ? `${path}?${text}` : path;
}
