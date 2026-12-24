/**
 * The addresses of the Plugins area: one per view, shareable, and the ones the
 * area had before it kept working (notifications, settings links, bookmarks).
 *
 * The area holds three spaces, each with its own rights. Connectors and Skills
 * live under `/plugins/connectors` and `/plugins/skills`: no plugin page can
 * collide, they are under `/plugins/catalog`, and `plugins` is a route no
 * plugin may claim.
 */
import type { AppCardCategory } from '@/components/app-card/app-card-context';
import type { AreaSpace } from './area-spaces';
import {
  CONNECTOR_DOMAINS, connectorCategoryOf, isBrowseDomain, isBrowseType, PLUGIN_DOMAINS,
  type BrowseDomain, type BrowseType,
} from './plugin-browse';
import type { PluginCategory } from './plugin-categories';

export const PLUGINS_HOME = '/plugins';
export const PLUGINS_INSTALLED = '/plugins/installed';
export const PLUGINS_MODULES = '/plugins/modules';
export const PLUGINS_SEARCH = '/plugins/search';
/** The Timon Pro offer. */
export const PLUGINS_PRO = '/plugins/pro';
/** The page of a file being installed. It shows what the tab holds: reloaded, it leads home. */
export const PLUGINS_INSTALL = '/plugins/install';

export const TRUST_FILTERS = ['all', 'official', 'verified', 'community'] as const;
export type TrustFilter = (typeof TRUST_FILTERS)[number];
export const SORTS = ['relevance', 'installs', 'name'] as const;
export type PluginSort = (typeof SORTS)[number];

/** What a list view reads from its address: the search, the type and a domain's page. */
export type ListFilters = {
  q: string;
  /** The type chip; `null` for all of them. The domain is in the path. */
  type: BrowseType | null;
  trust: TrustFilter;
  /** `available`: only what is not installed yet. */
  only: 'all' | 'available';
  sort: PluginSort;
};

export const NO_FILTERS: ListFilters = { q: '', type: null, trust: 'all', only: 'all', sort: 'relevance' };

type Params = { get(name: string): string | null };

export function readFilters(params: Params): ListFilters {
  const trust = params.get('trust') as TrustFilter | null;
  const sort = params.get('sort') as PluginSort | null;
  const type = params.get('type');
  return {
    q: params.get('q') ?? '',
    type: type && isBrowseType(type) ? type : null,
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

export function listHref(domain: BrowseDomain | null, filters: Partial<ListFilters> = {}): string {
  return filtersHref(domain ? `/plugins/category/${domain}` : PLUGINS_SEARCH, filters);
}

/** Where a plugin category leads: its domain, or the type it is (`ai`, `appearance`). */
export function categoryHref(category: PluginCategory, filters: Partial<ListFilters> = {}): string {
  const domain = PLUGIN_DOMAINS[category];
  if (domain) return listHref(domain, filters);
  return listHref(null, { ...filters, type: category === 'ai' ? 'ai' : 'look' });
}

/**
 * `/plugins/category/ai` and `…/appearance` are types now: where those two
 * addresses lead, `null` for any other category.
 */
export function legacyCategoryTarget(category: string, params: Params): string | null {
  if (category !== 'ai' && category !== 'appearance') return null;
  return categoryHref(category, { ...readFilters(params), type: null });
}

/**
 * The address of a type, a domain and words together. MCP connectors and skills
 * keep the addresses their spaces have had; everything else is a list of the
 * area. A domain says nothing of a skill: its address drops it.
 */
export function browseHref({ type, domain, q = '' }: { type: BrowseType | null; domain: BrowseDomain | null; q?: string }): string {
  if (type === 'skill') return q ? spaceSearchHref('skills', q) : SKILLS_HOME;
  if (type === 'mcp') {
    const category = domain ? connectorCategoryOf(domain) : null;
    if (!q && !domain) return CONNECTORS_HOME;
    if (!q && category) return connectorsCategoryHref(category);
    if (q && !domain) return spaceSearchHref('connectors', q);
  }
  if (!q && !domain && !type) return PLUGINS_HOME;
  return listHref(domain, { type, q });
}

/** The type, the domain and the words an address of the area shows. */
export function browseState(pathname: string, params: Params): { type: BrowseType | null; domain: BrowseDomain | null; q: string } {
  const space = spaceOfPath(pathname);
  if (space === 'skills') {
    const { view } = skillsLocation(pathname);
    return { type: 'skill', domain: null, q: view === 'search' || view === 'origin' ? params.get('q') ?? '' : '' };
  }
  if (space === 'connectors') {
    const location = connectorsLocation(pathname);
    return {
      type: 'mcp',
      domain: location.view === 'category' ? CONNECTOR_DOMAINS[location.category] : null,
      q: location.view === 'search' ? params.get('q') ?? '' : '',
    };
  }
  const location = pluginsLocation(pathname);
  const listed = location.view === 'search' || location.view === 'category';
  const filters = readFilters(params);
  return {
    type: listed ? filters.type : null,
    domain: location.view === 'category' ? location.category : null,
    q: listed ? filters.q : '',
  };
}

/** A list view's address with its filters; a publisher's page is one too. */
export function filtersHref(path: string, filters: Partial<ListFilters>): string {
  const next = { ...NO_FILTERS, ...filters };
  return withQuery(path, [
    ['q', next.q],
    ['type', next.type],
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
  | { view: 'pro' }
  | { view: 'install' }
  | { view: 'category'; category: BrowseDomain }
  | { view: 'publisher'; handle: string }
  | { view: 'plugin'; id: string };

/** Which view a path of the area shows: the sidebar marks it, the back button names it. */
export function pluginsLocation(pathname: string): PluginsLocation {
  const [, , first, ...rest] = pathname.split('/');
  if (first === 'installed') return { view: 'installed' };
  if (first === 'modules') return { view: 'modules' };
  if (first === 'search') return { view: 'search' };
  if (first === 'pro') return { view: 'pro' };
  if (first === 'install') return { view: 'install' };
  if (first === 'category' && rest[0] && isBrowseDomain(rest[0])) return { view: 'category', category: rest[0] };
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

/** Where a skill comes from: the filters under the Skills type. */
export const SKILL_ORIGINS = ['timon', 'global', 'project', 'plugin'] as const;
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

export function skillsOriginHref(origin: SkillOrigin, q = ''): string {
  return withQuery(`${SKILLS_HOME}/origin/${origin}`, [['q', q]]);
}

/** Where the origins the addresses had before lead; `null` for any other word. */
export function legacyOriginTarget(origin: string): string | null {
  // "Yours" spanned three of today's origins: the whole list holds them all.
  if (origin === 'you') return SKILLS_HOME;
  return origin === 'shipped' ? skillsOriginHref('timon') : null;
}

export function connectedHref(q = ''): string {
  return withQuery(CONNECTORS_CONNECTED, [['q', q]]);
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
