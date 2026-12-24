/**
 * What the Connectors space counts, searches and paints: the official
 * connectors of the catalogue and the MCP servers of this machine, as one list
 * of the common card, each with its real state and who uses it.
 */
import { appCardApp, type AppView } from '@/plugins-client/mcp-apps/connectors-section';
import type { AppCardCategory } from '@/components/app-card/app-card-context';
import { agentLabel } from '@/lib/agent-display-name-rule';
import { getLocale, t } from '@/lib/i18n';
import { connectorDomainKey } from '@/lib/plugin-browse';
import { matchFields, type SearchFields } from '@/lib/plugin-search';
import { connectorHref } from '@/lib/plugins-routes';
import { EVERY_AGENT, type AreaItem, type ItemLogo } from '../items/context';
import type { SourceRead } from '../use-source';
import {
  healthOf, holdersOf, needsRepair, originOf, pluginOfServer,
  type AgentRef, type ConnectorHealth, type ConnectorOrigin, type ServerSummary,
} from './model';
import { providedBy } from '../provided-by';

export type { ServerSummary } from './model';

/** Fired by the screens that add, change or remove a server: the counts follow. */
export const CONNECTORS_CHANGED = 'timon-connectors-changed';

export type ConnectorEntry = {
  item: AreaItem;
  href: string;
  /** A connector of the catalogue: its mark and its category. */
  logo: ItemLogo | null;
  category: AppCardCategory | null;
  /** Examples of what to ask, for a connector of the catalogue. */
  examples: readonly string[];
  view: AppView | null;
  server: ServerSummary | null;
  origin: ConnectorOrigin;
  health: ConnectorHealth;
  /** Who uses it; `null` when this account cannot read it, or Claude decides it. */
  holders: AgentRef[] | null;
  /** It takes a key, and the vault that would keep it is switched off. */
  vaultOff: boolean;
  /** The official connector this server's id keeps from being connected. */
  shadows: string | null;
};

/** The sentence under a connector that needs something, or `null`. */
export function healthNote(health: ConnectorHealth, origin: ConnectorOrigin): string | null {
  if (!needsRepair(health)) return null;
  if (health === 'held') return t('mcpPage.heldBack.vaultOffHint');
  if ((origin === 'claude_ai' || origin === 'claude_cli') && health !== 'failed') return t('connectorsSpace.state.claudeSignIn');
  return t(`connectorsSpace.state.${health}Note`);
}

export function originLabel(origin: ConnectorOrigin, server: ServerSummary | null): string {
  if (origin === 'manual' && server?.created_by) return t('connectorsSpace.origin.agent', { agent: server.created_by.agent });
  return t(`connectorsSpace.origin.${origin}`);
}

function entryOf(
  id: string,
  view: AppView | null,
  server: ServerSummary | null,
  agents: readonly AgentRef[] | null,
  locale: string,
  extra: { vaultOff?: boolean; shadows?: string | null } = {},
): ConnectorEntry {
  const app = view ? appCardApp(view, locale) : null;
  const origin = originOf(id, server, view);
  const health = healthOf(server, view);
  // Claude's own connectors are on for its agents unless one opts out: no list says who holds them.
  const holders = origin === 'claude_ai' || origin === 'claude_cli' ? null : holdersOf(agents, id);
  const plugin = pluginOfServer(server);
  // The publisher is not said again under a connector that bears its name.
  const publisher = app && app.publisher !== app.name ? app.publisher : null;
  return {
    item: {
      kind: 'connector',
      id,
      name: app?.name ?? (server?.name || id),
      description: app?.tagline ?? server?.description ?? null,
      author: app ? publisher : originLabel(origin, server),
      ...(plugin ? providedBy(plugin) : {}),
      state: health === 'available' ? 'available' : needsRepair(health) ? 'attention' : 'connected',
      note: healthNote(health, origin),
      // Given to all of Timon, it is said so, not as a list that new agents would outdate.
      usedBy: server?.scope === 'all'
        ? [{ id: EVERY_AGENT, name: t('connectorsSpace.access.all') }]
        : (holders ?? []).map((agent) => ({ id: agent.name, name: agentLabel(agent) })),
    },
    href: connectorHref(id),
    logo: app ? { color: app.icon.color, monogram: app.icon.monogram, mark: app.icon.logo ?? null } : null,
    category: app?.category ?? null,
    examples: app?.examples ?? [],
    view,
    server,
    origin,
    health,
    holders,
    vaultOff: extra.vaultOff === true && view?.auth.type === 'key',
    shadows: extra.shadows ?? null,
  };
}

/** The catalogue first, then the servers no connector of it stands for. */
export function connectorEntries(
  apps: readonly AppView[],
  servers: readonly ServerSummary[],
  locale: string,
  agents: readonly AgentRef[] | null = null,
  vault = true,
): ConnectorEntry[] {
  const byId = new Map(servers.map((server) => [server.id, server]));
  const taken = new Set<string>();
  const shadowed = new Map<string, string>();
  const out: ConnectorEntry[] = [];
  for (const view of apps) {
    const id = view.state.mcp_id;
    // A server of the same id added by hand: it is listed as that server.
    if (view.state.blocked) {
      shadowed.set(id, view.name);
      continue;
    }
    taken.add(id);
    out.push(entryOf(id, view, byId.get(id) ?? null, agents, locale, { vaultOff: !vault }));
  }
  for (const server of servers) {
    // The claude.ai account connectors have no card, count or search hit: one row says them all (`account-row.tsx`).
    if (taken.has(server.id) || server.source === 'claude_ai') continue;
    out.push(entryOf(server.id, null, server, agents, locale, { shadows: shadowed.get(server.id) }));
  }
  return out;
}

/** What is declared on this machine: what needs a repair first, then by name. */
export function declaredFirst(entries: readonly ConnectorEntry[]): ConnectorEntry[] {
  return entries
    .filter((entry) => entry.health !== 'available')
    .sort((a, b) => Number(needsRepair(b.health)) - Number(needsRepair(a.health)) || a.item.name.localeCompare(b.item.name));
}

async function json<T>(url: string, signal: AbortSignal): Promise<T | null> {
  const response = await fetch(url, { cache: 'no-store', signal });
  // The module of the official connectors can be off: there is none then.
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GET ${url} → ${response.status}`);
  return await response.json() as T;
}

/** One of the two reads failing leaves the other's answer, said partial. */
export async function loadConnectors(signal: AbortSignal): Promise<SourceRead<ConnectorEntry>> {
  const [apps, servers, agents] = await Promise.allSettled([
    json<{ apps?: AppView[]; vault?: boolean }>('/api/ui/mcp-apps', signal),
    json<{ servers?: ServerSummary[] }>('/api/ui/mcp', signal),
    // Only says who uses what: refused or unreachable, the list stands without it.
    json<{ agents?: AgentRef[] }>('/api/ui/agents', signal),
  ]);
  if (apps.status === 'rejected' && servers.status === 'rejected') throw servers.reason;
  return {
    items: connectorEntries(
      apps.status === 'fulfilled' ? apps.value?.apps ?? [] : [],
      servers.status === 'fulfilled' ? servers.value?.servers ?? [] : [],
      getLocale(),
      agents.status === 'fulfilled' ? agents.value?.agents ?? null : null,
      apps.status !== 'fulfilled' || apps.value?.vault !== false,
    ),
    partial: apps.status === 'rejected' || servers.status === 'rejected',
  };
}

export function connectorFields(entry: ConnectorEntry): SearchFields {
  const { item, category } = entry;
  return {
    name: [item.name],
    description: item.description ? [item.description] : [],
    keyword: [item.id],
    category: category ? [t(connectorDomainKey(category))] : [],
    publisher: item.author ? [item.author] : [],
  };
}

export function searchConnectors(entries: readonly ConnectorEntry[], terms: readonly string[]): ConnectorEntry[] {
  return entries
    .map((entry) => ({ entry, hit: matchFields(terms, connectorFields(entry)) }))
    .filter((match) => match.hit !== null)
    .sort((a, b) => b.hit!.score - a.hit!.score || a.entry.item.name.localeCompare(b.entry.item.name))
    .map((match) => match.entry);
}
