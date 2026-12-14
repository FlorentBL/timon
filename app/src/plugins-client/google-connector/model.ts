/**
 * What the Google connector's page reads from the daemon
 * (`@timon/google-connector`, routes `/api/google/...`), and the pure rules it
 * paints them with: one status line per account and per service, the levels a
 * service offers, which agents hold a service's server.
 */

export const GOOGLE_SERVICES = ['gmail', 'calendar', 'drive'] as const;
export type GoogleService = typeof GOOGLE_SERVICES[number];

export const GOOGLE_LEVELS = ['none', 'read', 'draft', 'organize'] as const;
export type GoogleLevel = typeof GOOGLE_LEVELS[number];

export type GoogleLevels = Record<GoogleService, GoogleLevel>;

export type ReconnectReason = 'invalid_grant' | 'no_refresh_token' | 'unauthorized' | 'client_changed' | string;

/** An account as `GET /api/google/accounts` sends it. */
export type GoogleAccount = {
  id: string;
  email: string;
  state: 'connected' | 'reconnect_required';
  reconnect_reason: ReconnectReason | null;
  /** What the person asked for. */
  levels: GoogleLevels;
  /** What Google granted. */
  granted: GoogleLevels;
  /** Usable now: the lower of the two. */
  effective: GoogleLevels;
  granted_scopes: string[];
  connected_at: number;
  updated_at: number;
  /** The MCP server of each usable service: what an agent is given. */
  servers?: Partial<Record<GoogleService, string>>;
};

export type GoogleConnector = {
  /** This build carries a usable OAuth client (or the environment or the config sets one). */
  available: boolean;
  /**
   * `none`: no pair anywhere, so the connector does not exist for this install
   * (no row, no page). `misconfigured`: a pair was set but is malformed. Absent
   * from a daemon older than this field: read from `available`.
   */
  client?: 'ready' | 'misconfigured' | 'none';
  /** The setting at fault when `misconfigured`: a variable or config key name. */
  misconfigured_setting?: string | null;
  /** The client's consent screen is in Google's Testing mode: a reconnect every 7 days. */
  testing: boolean;
  /** The secrets vault is on: accounts can be stored. */
  vault: boolean;
};

export type GoogleAccountsAnswer = { connector: GoogleConnector; accounts: GoogleAccount[] };

/**
 * Whether this install has no Google client at all: the connector is then
 * hidden like a route nobody registered, so a build shipped without the pair
 * shows its testers nothing. A malformed pair is not absent: it was set on
 * purpose, and hiding it would make the mistake impossible to find.
 */
export function connectorAbsent(connector: GoogleConnector): boolean {
  return connector.client === 'none' || (connector.client === undefined && !connector.available);
}

/** A plugin the person granted an account to (`GET /api/google/accounts/:id/plugins`). */
export type GooglePluginGrant = { plugin: string; scopes: string[]; granted_at: number };

/** A plugin's pending request for an account, shown before anything reaches Google. */
export type GooglePluginConsent = {
  plugin: { id: string; name?: string | null };
  email: string | null;
  account?: string | null;
  scopes: string[];
  expires_at?: number;
  /** The app is browsed from another machine: Google will come back to this one's `127.0.0.1`. */
  remote?: boolean;
};

/** An agent as `GET /api/agents` lists it: only what the page needs. */
export type AgentEntry = {
  name: string;
  mcp_servers?: string[];
  ephemeral?: boolean;
  emoji?: string | null;
  color?: string | null;
  icon_url?: string | null;
};

/**
 * The levels a service offers. Calendar and Drive have no organize scope of
 * their own: their `draft` already asks what `organize` would, so the page
 * offers one "edit" step and keeps `draft` as its value.
 */
export function serviceLevels(service: GoogleService): readonly GoogleLevel[] {
  return service === 'gmail' ? GOOGLE_LEVELS : ['none', 'read', 'draft'];
}

/** A level as a service shows it: Calendar's and Drive's `organize` reads as their `draft`. */
export function shownLevel(service: GoogleService, level: GoogleLevel): GoogleLevel {
  return service !== 'gmail' && level === 'organize' ? 'draft' : level;
}

/** The i18n key of a level's name, per service (Calendar and Drive say "edit"). */
export function levelKey(service: GoogleService, level: GoogleLevel): string {
  const shown = shownLevel(service, level);
  if (service !== 'gmail' && shown === 'draft') return 'googleConnector.level.edit';
  return `googleConnector.level.${shown}`;
}

function rank(level: GoogleLevel): number {
  return GOOGLE_LEVELS.indexOf(level);
}

/**
 * How one service of an account reads: off, its level, or the level Google
 * really granted when the person asked for more ("Read only — drafting was
 * not granted"), never as an error.
 */
export type ServiceState =
  | { kind: 'off' }
  | { kind: 'on'; level: GoogleLevel }
  | { kind: 'partial'; level: GoogleLevel; asked: GoogleLevel };

export function serviceState(account: Pick<GoogleAccount, 'levels' | 'granted'>, service: GoogleService): ServiceState {
  const asked = shownLevel(service, account.levels[service]);
  const granted = shownLevel(service, account.granted[service]);
  if (asked === 'none') return { kind: 'off' };
  if (rank(granted) < rank(asked)) return { kind: 'partial', level: granted, asked };
  return { kind: 'on', level: asked };
}

/** The services an account has asked for, in the product's order. */
export function servicesAsked(account: Pick<GoogleAccount, 'levels'>): GoogleService[] {
  return GOOGLE_SERVICES.filter((s) => account.levels[s] !== 'none');
}

/** The tone of an account's pastille: green connected, yellow when a gesture is needed. */
export function accountTone(account: Pick<GoogleAccount, 'state' | 'levels' | 'granted'>): 'ready' | 'action' {
  if (account.state === 'reconnect_required') return 'action';
  return GOOGLE_SERVICES.some((s) => serviceState(account, s).kind === 'partial') ? 'action' : 'ready';
}

/** The levels to send when one service changes: the others stay as asked. */
export function withLevel(levels: GoogleLevels, service: GoogleService, level: GoogleLevel): GoogleLevels {
  return { ...levels, [service]: level };
}

/** Agents a person can give a server to: not the ephemeral ones a mission made for itself. */
export function assignableAgents(agents: readonly AgentEntry[]): AgentEntry[] {
  return agents.filter((a) => !a.ephemeral).sort((a, b) => a.name.localeCompare(b.name));
}

/** The agents that hold a server today. */
export function agentsWithServer(agents: readonly AgentEntry[], serverId: string): string[] {
  return agents.filter((a) => (a.mcp_servers ?? []).includes(serverId)).map((a) => a.name).sort((a, b) => a.localeCompare(b));
}

/**
 * The `mcp_servers` each agent must be written with so that exactly `chosen`
 * hold `serverId`. Only the agents whose list changes are returned, with the
 * rest of their list untouched.
 */
export function serverAssignments(
  agents: readonly AgentEntry[],
  serverId: string,
  chosen: ReadonlySet<string>,
): { name: string; mcp_servers: string[] }[] {
  const out: { name: string; mcp_servers: string[] }[] = [];
  for (const agent of agents) {
    const list = agent.mcp_servers ?? [];
    const has = list.includes(serverId);
    const wants = chosen.has(agent.name);
    if (has === wants) continue;
    out.push({ name: agent.name, mcp_servers: wants ? [...list, serverId] : list.filter((id) => id !== serverId) });
  }
  return out;
}

/** The service a Google scope belongs to, for a plugin's grant; `null` for the identity ones. */
export function scopeService(scope: string): GoogleService | null {
  const short = scope.replace(/^https:\/\/www\.googleapis\.com\/auth\//, '');
  if (short.startsWith('gmail.')) return 'gmail';
  if (short.startsWith('calendar.')) return 'calendar';
  if (short.startsWith('drive.')) return 'drive';
  return null;
}

/** A scope as a person reads it: Google's short name, without the URL. */
export function shortScope(scope: string): string {
  return scope.replace(/^https:\/\/www\.googleapis\.com\/auth\//, '');
}

/** A request's scopes, by service, in the product's order; the identity ones are not shown. */
export function scopesByService(scopes: readonly string[]): { service: GoogleService; scopes: string[] }[] {
  const out = new Map<GoogleService, string[]>();
  for (const scope of scopes) {
    const service = scopeService(scope);
    if (!service) continue;
    out.set(service, [...(out.get(service) ?? []), shortScope(scope)]);
  }
  return GOOGLE_SERVICES.filter((s) => out.has(s)).map((service) => ({ service, scopes: out.get(service)! }));
}

/** The route of the page, and the address of one account's view or of a plugin's request on it. */
export const GOOGLE_CONNECTOR_ROUTE = '/connectors/google';

export function accountHref(id: string): string {
  return `${GOOGLE_CONNECTOR_ROUTE}?account=${encodeURIComponent(id)}`;
}
