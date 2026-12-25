/**
 * How plugins, MCP connectors and skills stand in one list: what kind of thing
 * each is (the type chips) and what it is for (the domains of the column). Both
 * are read from the data, nothing declares them: a skill says no domain, so it
 * is in none.
 */
import type { AppCardCategory } from '@/components/app-card/app-card-context';
import type { PluginCategory } from './plugin-categories';

export const BROWSE_TYPES = ['app', 'mcp', 'skill', 'ai', 'look'] as const;
export type BrowseType = (typeof BROWSE_TYPES)[number];
export type PluginType = Exclude<BrowseType, 'mcp' | 'skill'>;

export const BROWSE_DOMAINS = [
  'communication', 'development', 'publishing', 'agents', 'voice', 'monitoring',
  'productivity', 'data', 'design', 'payments', 'other',
] as const;
export type BrowseDomain = (typeof BROWSE_DOMAINS)[number];

export function isBrowseType(value: string): value is BrowseType {
  return (BROWSE_TYPES as readonly string[]).includes(value);
}

export function isBrowseDomain(value: string): value is BrowseDomain {
  return (BROWSE_DOMAINS as readonly string[]).includes(value);
}

/** The slots that change how Timon looks: the theme and the mascot's pieces. */
const LOOK_SLOTS = new Set(['theme', 'agent.mascot', 'mascot.parts', 'agent.lookstyler']);

/**
 * A widget is not a type, it is a place (the plugin's page says where it
 * appears). The catalog only gives categories; an installed plugin also gives
 * its kinds and slots.
 */
export function pluginType(plugin: {
  category: PluginCategory;
  installed: { kind: readonly string[]; slots?: readonly string[] } | null;
}): PluginType {
  const kinds = plugin.installed?.kind ?? [];
  if (kinds.includes('provider') || plugin.category === 'ai') return 'ai';
  if (kinds.includes('theme') || plugin.category === 'appearance'
    || plugin.installed?.slots?.some((slot) => LOOK_SLOTS.has(slot))) return 'look';
  return 'app';
}

/** `null`: the category is a type of its own, not a domain. */
export const PLUGIN_DOMAINS: Readonly<Record<PluginCategory, BrowseDomain | null>> = {
  ai: null,
  appearance: null,
  communication: 'communication',
  development: 'development',
  publishing: 'publishing',
  agents: 'agents',
  voice: 'voice',
  monitoring: 'monitoring',
  other: 'other',
};

export const CONNECTOR_DOMAINS: Readonly<Record<AppCardCategory, BrowseDomain>> = {
  code: 'development',
  data: 'data',
  design: 'design',
  productivity: 'productivity',
  business: 'payments',
};

/** A connector's category is worded as the domain of the column it sits in. */
export function connectorDomainKey(category: AppCardCategory): string {
  return `pluginsArea.categories.${CONNECTOR_DOMAINS[category]}.name`;
}

/** The connectors' categories as the column orders their domains. */
export function connectorCategoriesInOrder(): AppCardCategory[] {
  return BROWSE_DOMAINS.flatMap((domain) => connectorCategoryOf(domain) ?? []);
}

/** The connector category behind a domain; `null` when no connector can be in it. */
export function connectorCategoryOf(domain: BrowseDomain): AppCardCategory | null {
  const found = (Object.keys(CONNECTOR_DOMAINS) as AppCardCategory[]).find((category) => CONNECTOR_DOMAINS[category] === domain);
  return found ?? null;
}

type Classed = { type: BrowseType; domain: BrowseDomain | null };

export function inScope(entry: Classed, scope: { type: BrowseType | null; domain: BrowseDomain | null }): boolean {
  return (!scope.type || entry.type === scope.type) && (!scope.domain || entry.domain === scope.domain);
}

export function typeCounts(entries: readonly Classed[]): Record<BrowseType, number> {
  const counts: Record<BrowseType, number> = { app: 0, mcp: 0, skill: 0, ai: 0, look: 0 };
  for (const entry of entries) counts[entry.type] += 1;
  return counts;
}

/** The domains that hold something, in the table's order. */
export function domainCounts(entries: readonly Classed[]): Array<{ domain: BrowseDomain; count: number }> {
  return BROWSE_DOMAINS
    .map((domain) => ({ domain, count: entries.filter((entry) => entry.domain === domain).length }))
    .filter(({ count }) => count > 0);
}
