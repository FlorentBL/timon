/**
 * MCP servers bound to a Google account (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md §5).
 *
 * The Google connector (`@timon/google-connector`) declares, per connected
 * account, one MCP server per service Google granted: Gmail, Calendar, Drive,
 * each at Google's own remote MCP endpoint. Their file carries
 * `transport.google` (the account and the service) instead of an OAuth
 * connection: the three servers share the account's one credential, which the
 * connector holds and refreshes. The relay (`mcp-relay-server.ts`) asks the
 * connector for the bearer at every request, through the provider it
 * registered here; without one (the module switched off) such a server is
 * left out of launches and its route answers why.
 *
 * The core knows the endpoints, not the plugin: a bearer for an account only
 * ever travels to `https://<service>mcp.googleapis.com`, whatever a server's
 * file or a provider says.
 *
 * A leaf (node built-ins only): `mcp.ts` imports it.
 */

export const GOOGLE_MCP_SERVICES = ['gmail', 'calendar', 'drive'] as const;
export type GoogleMcpService = typeof GOOGLE_MCP_SERVICES[number];

/**
 * `v1` lists the tools that act for the person (send a mail, delete an event,
 * share a file) and asks Google's confirmation through MCP elicitation;
 * `v1self` leaves them out. Same token, same scopes.
 */
export type GoogleMcpVariant = 'v1' | 'v1self';

/** What a server's file holds: the account (opaque id) and the service. */
export type GoogleMcpBinding = { account: string; service: GoogleMcpService };

export type GoogleMcpCaller = { missionId: string; agent: string };

export type GoogleMcpGrant = {
  /** `Bearer <access token>`: never logged, never handed to the CLI. */
  authorization: string;
  variant: GoogleMcpVariant;
  /** Google refused even this token: the account must be reconnected. */
  onUnauthorized?: () => void;
};

/** A sentence for the model and the person: why the server cannot answer now. */
export type GoogleMcpRefusal = { refusal: string };

export type GoogleMcpCredentials = {
  /** Whether a launch hands the server to the CLI: the account exists and Google granted the service. */
  launchable(binding: GoogleMcpBinding): boolean;
  /**
   * The bearer for one request. `rejected` is the `Authorization` Google just
   * answered 401 to: a fresher token, or a refusal, never the same one again.
   */
  upstream(binding: GoogleMcpBinding, caller: GoogleMcpCaller, rejected?: string): Promise<GoogleMcpGrant | GoogleMcpRefusal>;
  /**
   * The tools of this server no granted scope can serve (above the account's
   * level for the service, or never served): a launch puts them in the
   * mission's disallowed tools so the model does not see them only to meet a
   * permission error. Names as Google spells them, without the `mcp__` prefix.
   * `seen` is every tool a mission ever saw on this server: one the connector
   * does not know (Google added it) is hidden too, since no scope is known to
   * serve it.
   */
  hiddenTools?(binding: GoogleMcpBinding, seen?: readonly string[]): readonly string[];
  /** The variant a mission is served: its tool list is not the other variant's. */
  variantOf?(missionId: string): GoogleMcpVariant;
};

const DEFAULT_ORIGINS: Record<GoogleMcpService, string> = {
  gmail: 'https://gmailmcp.googleapis.com',
  calendar: 'https://calendarmcp.googleapis.com',
  drive: 'https://drivemcp.googleapis.com',
};

let origins: Record<GoogleMcpService, string> = { ...DEFAULT_ORIGINS };

export function isGoogleMcpService(value: unknown): value is GoogleMcpService {
  return typeof value === 'string' && (GOOGLE_MCP_SERVICES as readonly string[]).includes(value);
}

/** The url a server's file holds: the canonical `/mcp/v1`, so the route does not move with the variant. */
export function googleMcpUrl(service: GoogleMcpService, variant: GoogleMcpVariant = 'v1'): string {
  return `${origins[service]}/mcp/${variant}`;
}

/** Google's real endpoints (public addresses, pinned by the relay) unless a test points them at a local fake. */
export function googleMcpPublicOnly(): boolean {
  return GOOGLE_MCP_SERVICES.every((s) => origins[s] === DEFAULT_ORIGINS[s]);
}

let provider: GoogleMcpCredentials | null = null;

/** The connector registers itself while it runs; the returned function takes it back. */
export function registerGoogleMcpCredentials(next: GoogleMcpCredentials): () => void {
  provider = next;
  return () => {
    if (provider === next) provider = null;
  };
}

export function googleMcpCredentials(): GoogleMcpCredentials | null {
  return provider;
}

/** Tests: point the services at a local fake upstream; `null` puts Google's back. */
export function setGoogleMcpOriginsForTests(next: Partial<Record<GoogleMcpService, string>> | null): void {
  origins = next ? { ...DEFAULT_ORIGINS, ...next } : { ...DEFAULT_ORIGINS };
}
