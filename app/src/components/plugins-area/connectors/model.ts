/**
 * What a connector is worth right now, from the daemon's own data: where it
 * came from, the state it is in and the gesture that repairs it. Pure.
 */
import type { AgentIdentitySource } from '@/components/agent-avatar';
import type { AppView } from '@/plugins-client/mcp-apps/connectors-section';

/** A server as `GET /api/mcp` lists it: no secret, no transport. */
export type ServerSummary = {
  id: string;
  name?: string;
  description?: string;
  transport_type?: 'stdio' | 'http' | 'external' | 'plugin';
  tools_count?: number;
  last_status?: string;
  last_seen_at?: number;
  oauth_status?: 'none' | 'pending' | 'authorized' | 'expired';
  source?: 'timon' | 'claude_ai' | 'claude_cli';
  app_slug?: string;
  created_by?: { agent: string };
  /** Agents are not given the server: it needs the secrets vault, which is off. */
  held_back?: 'vault_off';
  /** `all`: every agent gets it, those created later included. */
  scope?: 'all' | 'agents';
};

/** An agent as `GET /api/agents` lists it; `mcp_servers` only to who may read agents. */
export type AgentRef = AgentIdentitySource & {
  name: string;
  display_name?: string | null;
  mcp_servers?: string[];
  /** What it receives because a server is given to all of Timon, exclusions applied. */
  mcp_servers_global?: string[];
  excluded_mcp_servers?: string[];
  ephemeral?: boolean;
};

export type ConnectorOrigin = 'catalog' | 'manual' | 'plugin' | 'google' | 'claude_ai' | 'claude_cli';

/**
 * - `available`: offered by the catalogue, not connected.
 * - `connected`: it answered, or its sign-in holds.
 * - `unchecked`: declared, nothing has reached it yet.
 * - `signin`: never signed in.
 * - `expired`: the sign-in ran out or was refused.
 * - `failed`: it did not answer.
 * - `held`: agents are not given it, the secrets vault is off.
 */
export type ConnectorHealth = 'available' | 'connected' | 'unchecked' | 'signin' | 'expired' | 'failed' | 'held';

/** The gesture that repairs a connector; `null` when Timon has none to offer. */
export type ConnectorRepair = 'signin' | 'key' | 'edit' | 'google' | 'plugin' | 'secrets' | null;

/** The id the Google connector gives the servers it declares (`googleServerId`). */
const GOOGLE_SERVER = /^google-(gmail|calendar|drive)-/;

/**
 * The Timon plugin behind a server, from the daemon's stamp: it declared the
 * server itself (`plugin:<id>`) or a person attached one it asked for
 * (`plugin-consent:<id>`). `null` once a person has saved the server again.
 */
export function pluginOfServer(server: ServerSummary | null): string | null {
  return /^plugin(?:-consent)?:(.+)$/.exec(server?.created_by?.agent ?? '')?.[1] ?? null;
}

/**
 * Whether agents stop having the server when its plugin is switched off or
 * removed: the daemon deletes what was attached on the plugin's request, and a
 * route of the plugin no longer answers. Any other declaration stays.
 */
export function leavesWithPlugin(server: ServerSummary): boolean {
  return pluginOfServer(server) !== null
    && (server.transport_type === 'plugin' || server.created_by!.agent.startsWith('plugin-consent:'));
}

export function originOf(id: string, server: ServerSummary | null, view: AppView | null): ConnectorOrigin {
  if (server?.source === 'claude_ai' || server?.source === 'claude_cli') return server.source;
  if (server?.transport_type === 'external') return 'claude_cli';
  if (server?.transport_type === 'plugin' || pluginOfServer(server)) return 'plugin';
  if (server?.app_slug || view?.state.connected) return 'catalog';
  if (!server) return 'catalog';
  return GOOGLE_SERVER.test(id) ? 'google' : 'manual';
}

export function healthOf(server: ServerSummary | null, view: AppView | null): ConnectorHealth {
  if (!server && !view?.state.connected) return 'available';
  if (server?.held_back) return 'held';
  const oauth = server?.oauth_status ?? view?.state.oauth_status;
  if (oauth === 'expired') return 'expired';
  // An entry that signs in with OAuth and has no grant is not signed in, even
  // before the server's record says anything about OAuth.
  if (oauth === 'pending' || (view?.auth.type === 'oauth' && oauth !== 'authorized')) return 'signin';
  const last = server?.last_status ?? view?.state.last_status;
  if (last === 'needs-auth') return 'expired';
  if (last === 'failed') return 'failed';
  return oauth === 'authorized' || last === 'connected' || view ? 'connected' : 'unchecked';
}

export function needsRepair(health: ConnectorHealth): boolean {
  return health === 'signin' || health === 'expired' || health === 'failed' || health === 'held';
}

export function repairOf(
  health: ConnectorHealth,
  origin: ConnectorOrigin,
  auth: 'oauth' | 'key' | 'none' | null,
  transport: ServerSummary['transport_type'] | undefined,
): ConnectorRepair {
  if (health === 'held') return 'secrets';
  if (!needsRepair(health)) return null;
  if (origin === 'google') return 'google';
  // Only a route of the plugin is repaired in the plugin: a server it declared
  // by address signs in here, like one added by hand.
  if (transport === 'plugin') return 'plugin';
  // Claude holds these: nothing in Timon signs them in.
  if (origin === 'claude_ai' || origin === 'claude_cli') return null;
  if (origin === 'catalog') return auth === 'key' ? 'key' : auth === 'oauth' ? 'signin' : null;
  return transport === 'http' && health !== 'failed' ? 'signin' : 'edit';
}

/** Agents a person can give a server to: not the ephemeral ones a mission made for itself. */
export function assignable(agents: readonly AgentRef[]): AgentRef[] {
  return agents.filter((agent) => !agent.ephemeral).sort((a, b) => a.name.localeCompare(b.name));
}

/** An argument or option whose name says it carries a secret. */
const SECRET_NAME = /(key|token|secret|pass|auth|credential|bearer)/i;

/** An address without what may carry a secret: its user info, query and fragment. */
export function displayUrl(address: string): string {
  try {
    const url = new URL(address);
    const trimmed = url.search || url.hash ? '?…' : '';
    return `${url.protocol}//${url.host}${url.pathname}${trimmed}`;
  } catch {
    return address.split('?')[0]!;
  }
}

/**
 * A command line as a page shows it: the values handed to an option that names
 * a secret are masked. The form, which the person opens on purpose, is where
 * the command is edited as written.
 */
export function displayCommand(command: string, args: readonly string[] = []): string {
  const shown: string[] = [command];
  let maskNext = false;
  for (const arg of args) {
    const pair = /^([^=\s]+)=(.*)$/.exec(arg);
    if (maskNext && !arg.startsWith('-')) shown.push('••••');
    else if (pair && SECRET_NAME.test(pair[1]!)) shown.push(`${pair[1]}=••••`);
    else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(arg)) shown.push(displayUrl(arg));
    else shown.push(arg);
    maskNext = arg.startsWith('-') && !pair && SECRET_NAME.test(arg);
  }
  return shown.join(' ');
}

/**
 * Whether the list says who holds what: a caller who may not read agents is
 * sent none of their settings, `mcp_servers` included.
 */
export function holdersKnown(agents: readonly AgentRef[] | null): agents is AgentRef[] {
  return agents !== null && (agents.length === 0 || agents.some((agent) => Array.isArray(agent.mcp_servers)));
}

/** Whether the agent gets the server, by its own list or because all of Timon does; an exclusion wins. */
export function holds(agent: AgentRef, serverId: string): boolean {
  if (agent.excluded_mcp_servers?.includes(serverId)) return false;
  return agent.mcp_servers?.includes(serverId) === true || agent.mcp_servers_global?.includes(serverId) === true;
}

export function holdersOf(agents: readonly AgentRef[] | null, serverId: string): AgentRef[] | null {
  if (!holdersKnown(agents)) return null;
  return assignable(agents).filter((agent) => holds(agent, serverId));
}
