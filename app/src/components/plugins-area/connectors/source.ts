/**
 * What the Connectors space counts and searches: the official connectors of the
 * catalogue and the MCP servers of this machine, as one list of the common card.
 */
import { appCardApp, type AppView } from '@/plugins-client/mcp-apps/connectors-section';
import type { AppCardCategory } from '@/components/app-card/app-card-context';
import { getLocale, t } from '@/lib/i18n';
import { matchFields, type SearchFields } from '@/lib/plugin-search';
import { connectorHref } from '@/lib/plugins-routes';
import type { AreaItem, ItemLogo } from '../items/context';
import type { SourceRead } from '../use-source';

/** Fired by the screens that add, change or remove a server: the counts follow. */
export const CONNECTORS_CHANGED = 'timon-connectors-changed';

export type ServerSummary = {
  id: string;
  name?: string;
  description?: string;
  last_status?: string;
  oauth_status?: 'none' | 'pending' | 'authorized' | 'expired';
};

export type ConnectorEntry = {
  item: AreaItem;
  href: string;
  /** A connector of the catalogue: its mark and its category. */
  logo: ItemLogo | null;
  category: AppCardCategory | null;
  /** Examples of what to ask, for a connector of the catalogue. */
  examples: readonly string[];
};

function needsSignIn(server: ServerSummary): boolean {
  return server.last_status === 'needs-auth' || server.oauth_status === 'pending' || server.oauth_status === 'expired';
}

/** The catalogue first, then the servers no connector of it stands for. */
export function connectorEntries(apps: readonly AppView[], servers: readonly ServerSummary[], locale: string): ConnectorEntry[] {
  const byId = new Map(servers.map((server) => [server.id, server]));
  const taken = new Set<string>();
  const out: ConnectorEntry[] = [];
  for (const view of apps) {
    // A server of the same id added by hand: it is listed as that server.
    if (view.state.blocked) continue;
    const app = appCardApp(view, locale);
    const server = byId.get(app.mcpId);
    taken.add(app.mcpId);
    const connected = view.state.connected;
    const waiting = connected && (
      (view.auth.type === 'oauth' && view.state.oauth_status !== 'authorized')
      || (server !== undefined && needsSignIn(server))
    );
    out.push({
      item: {
        kind: 'connector',
        id: app.mcpId,
        name: app.name,
        description: app.tagline,
        author: app.publisher,
        state: waiting ? 'attention' : connected ? 'connected' : 'available',
        note: waiting ? t('pluginsArea.connectors.signIn') : null,
        usedBy: [],
      },
      href: connectorHref(app.mcpId),
      logo: { color: app.icon.color, monogram: app.icon.monogram, mark: app.icon.logo ?? null },
      category: app.category,
      examples: app.examples,
    });
  }
  for (const server of servers) {
    if (taken.has(server.id)) continue;
    const waiting = needsSignIn(server);
    out.push({
      item: {
        kind: 'connector',
        id: server.id,
        name: server.name || server.id,
        description: server.description ?? null,
        author: null,
        state: waiting ? 'attention' : 'connected',
        note: waiting ? t('pluginsArea.connectors.signIn') : null,
        usedBy: [],
      },
      href: connectorHref(server.id),
      logo: null,
      category: null,
      examples: [],
    });
  }
  return out;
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
  const [apps, servers] = await Promise.allSettled([
    json<{ apps?: AppView[] }>('/api/ui/mcp-apps', signal),
    json<{ servers?: ServerSummary[] }>('/api/ui/mcp', signal),
  ]);
  if (apps.status === 'rejected' && servers.status === 'rejected') throw servers.reason;
  return {
    items: connectorEntries(
      apps.status === 'fulfilled' ? apps.value?.apps ?? [] : [],
      servers.status === 'fulfilled' ? servers.value?.servers ?? [] : [],
      getLocale(),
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
    category: category ? [t(`apps.category.${category}`)] : [],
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
