/**
 * The global switch over the claude.ai account connectors, as the screens read
 * it from `GET /api/mcp`. The daemon enforces it: this only says where it
 * stands, so that no control promises what a launch will not do.
 */

export const ACCOUNT_CONNECTORS_SETTING = 'TIMON_ACCOUNT_CONNECTORS';

export type AccountConnectorsPolicy = 'blocked' | 'allowed' | 'removed';

export type AccountConnectorsState = {
  policy: AccountConnectorsPolicy;
  /** The environment or the config file decides: the screens cannot change it. */
  locked: boolean;
  /** The notes connector the user named, when it is one of the blocked ones. */
  notes_connector: string | null;
};

/** A daemon that does not say has no such switch: nothing is blocked there. */
export function accountConnectorsBlocked(state: AccountConnectorsState | null | undefined): boolean {
  return state != null && state.policy !== 'allowed';
}

/** What a picker offers: no account connector while they are blocked, save one already chosen, to unchoose it. */
export function pickableServers<T extends { id: string; source?: string }>(
  payload: { servers?: T[]; account_connectors?: AccountConnectorsState },
  chosen: readonly string[] = [],
): T[] {
  const servers = payload.servers ?? [];
  if (!accountConnectorsBlocked(payload.account_connectors)) return servers;
  return servers.filter((server) => server.source !== 'claude_ai' || chosen.includes(server.id));
}
