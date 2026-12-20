/**
 * The MCP servers of the connected Google accounts, and the bearer the relay
 * adds to their requests (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md §1, §5).
 *
 *  - One server per account and per service Google granted: id
 *    `google-<service>-<16 hex of the account id>` (an older server keeps its
 *    8-hex id), named `Gmail (<email>)` — a name a CLI cannot use as a key, so
 *    its tools read `mcp__google-gmail-1a2b3c4d5e6f7a8b__<tool>` (codex turns
 *    `-` into `_`). A
 *    service whose level is `none` (asked or granted) has no server.
 *  - A server reaches an agent only once a person lists it in the agent's
 *    `mcp_servers`; the relay checks it again at every request.
 *  - The path: `/mcp/v1self` unless confirmations are switched on
 *    (`google.confirmedActions`), the mission has a person in front of it, and
 *    its provider answers MCP elicitations; then `/mcp/v1`. Chosen once per
 *    mission, at its first request: a CLI keeps the tool list it read at start.
 */
import { config } from '../../config/load.js';
import { dbApi } from '../../db.js';
import { loadConfig } from '../../agent-config.js';
import { isAutonomousMission } from '../../agent.js';
import { defaultBackendName, getBackend } from '../../backends/index.js';
import {
  type GoogleMcpBinding, type GoogleMcpCaller, type GoogleMcpCredentials, type GoogleMcpGrant, type GoogleMcpRefusal,
  type GoogleMcpVariant,
} from '../../mcp-google.js';
import { deleteMcp, listGoogleMcpServers, putGoogleMcpServer } from '../../mcp.js';
import {
  getGoogleAccount, googleAccessToken, GoogleAccountError, listGoogleAccounts, markGoogleReconnectRequired,
  type GoogleAccountView,
} from './accounts.js';
import { GOOGLE_SERVICES, type GoogleService } from './scopes.js';
import { toolsHiddenAtLevel, unknownTools } from './tools.js';

const SERVICE_NAMES: Record<GoogleService, string> = { gmail: 'Gmail', calendar: 'Google Calendar', drive: 'Google Drive' };

type DeclaredServers = ReturnType<typeof listGoogleMcpServers>;

/**
 * The server id of one account's service: stable, derived from the whole
 * opaque account id (16 hex; the first 8 collided at birthday odds for a few
 * thousand accounts and let one account's server shadow another's). A server
 * already declared under an older id, with the 8-hex form, keeps it: agents
 * list it in their `mcp_servers` and past transcripts name it, so no migration
 * is needed; only a server declared from now on takes the long form.
 */
export function googleServerId(accountId: string, service: GoogleService, declared: DeclaredServers = listGoogleMcpServers()): string {
  const known = declared.find((s) => s.binding.account === accountId && s.binding.service === service);
  return known?.id ?? `google-${service}-${accountId}`;
}

/** Whether the server of this service is declared: the account is known and the service usable at its level. */
function served(view: GoogleAccountView, service: GoogleService): boolean {
  return view.effective[service] !== 'none';
}

/**
 * Brings the servers in line with the accounts: one per account and granted
 * service, none for a service at `none`, none for an account no longer
 * stored. Returns what changed. Never throws: a server it cannot write is
 * reported and left for the next sync.
 */
export function syncGoogleMcpServers(): { declared: string[]; removed: string[] } {
  const wanted = new Map<string, { binding: GoogleMcpBinding; name: string; description: string }>();
  const declaredBefore = listGoogleMcpServers();
  for (const view of listGoogleAccounts()) {
    for (const service of GOOGLE_SERVICES) {
      if (!served(view, service)) continue;
      wanted.set(googleServerId(view.id, service, declaredBefore), {
        binding: { account: view.id, service },
        name: `${SERVICE_NAMES[service]} (${view.email})`,
        description: `${SERVICE_NAMES[service]} of ${view.email}, through Google's MCP server. Managed by the Google connector.`,
      });
    }
  }
  const declared: string[] = [];
  const removed: string[] = [];
  for (const { id } of declaredBefore) {
    if (wanted.has(id)) continue;
    if (deleteMcp(id)) removed.push(id);
  }
  for (const [id, entry] of wanted) {
    try {
      if (putGoogleMcpServer({ id, ...entry })) declared.push(id);
      else console.warn(`[google-connector] MCP server ${id} already exists and is not the connector's: left as it is`);
    } catch (err) {
      console.warn(`[google-connector] MCP server ${id} could not be written (${(err as Error).name})`);
    }
  }
  return { declared, removed };
}

/**
 * The servers one account has now, by service: what the connector page lists
 * agents against. A service without a server (level `none`, not granted) is absent.
 */
export function googleAccountServers(accountId: string): Partial<Record<GoogleService, string>> {
  const out: Partial<Record<GoogleService, string>> = {};
  for (const { id, binding } of listGoogleMcpServers()) {
    if (binding.account === accountId) out[binding.service] = id;
  }
  return out;
}

/** The servers of one account, removed: what a disconnect does first. Returns their ids. */
export function removeGoogleAccountServers(accountId: string): string[] {
  const removed: string[] = [];
  for (const { id, binding } of listGoogleMcpServers()) {
    if (binding.account === accountId && deleteMcp(id)) removed.push(id);
  }
  return removed;
}

// ── The relay's credentials ────────────────────────────────────────────────

const MAX_PINNED = 2_000;
const pinned = new Map<string, GoogleMcpVariant>();

/** The backend the mission runs on: its override, else its agent's, else the default. */
function missionBackend(mission: { backend_override: string | null; agent_name: string }): string {
  if (mission.backend_override) return mission.backend_override;
  try {
    return loadConfig(mission.agent_name).backend ?? defaultBackendName();
  } catch {
    return defaultBackendName();
  }
}

/** Whether the provider can carry Google's confirmation to a person (`answerHostRequest`, MCP elicitation). */
function answersElicitations(backend: string): boolean {
  try {
    const answer = (getBackend(backend) as { answerHostRequest?: unknown }).answerHostRequest;
    return typeof answer === 'function';
  } catch {
    return false;
  }
}

function chooseVariant(missionId: string): GoogleMcpVariant {
  if (!config().google.confirmedActions) return 'v1self';
  const mission = dbApi.getMission(missionId);
  // Nobody to confirm a send: an unattended mission stays on v1self in every case.
  if (!mission || isAutonomousMission(mission)) return 'v1self';
  return answersElicitations(missionBackend(mission)) ? 'v1' : 'v1self';
}

/** The variant of a mission, chosen at its first request and kept for its life. */
export function googleMcpVariant(missionId: string): GoogleMcpVariant {
  const known = pinned.get(missionId);
  if (known) return known;
  const variant = chooseVariant(missionId);
  if (pinned.size >= MAX_PINNED) {
    const oldest = pinned.keys().next().value;
    if (oldest !== undefined) pinned.delete(oldest);
  }
  pinned.set(missionId, variant);
  return variant;
}

function refusal(text: string): GoogleMcpRefusal {
  return { refusal: text };
}

function label(view: GoogleAccountView, service: GoogleService): string {
  return `${SERVICE_NAMES[service]} of ${view.email}`;
}

const RECONNECT = 'must be reconnected: ask the person to reconnect it on Timon\'s Google connector page, then start a new conversation.';

async function upstream(binding: GoogleMcpBinding, caller: GoogleMcpCaller, rejected?: string): Promise<GoogleMcpGrant | GoogleMcpRefusal> {
  const service = binding.service;
  const view = getGoogleAccount(binding.account);
  if (!view) return refusal(`This Google account is no longer connected to Timon: ${SERVICE_NAMES[service]} cannot be used. The person can connect it again on Timon's Google connector page.`);
  if (view.state === 'reconnect_required') return refusal(`The Google account ${view.email} ${RECONNECT}`);
  if (!served(view, service)) {
    return refusal(`${label(view, service)} is not granted to Timon: the person can allow it on Timon's Google connector page.`);
  }
  let token: string;
  try {
    // Google refused the token this request carried: the account hands back a
    // fresher one if another request already renewed it, else one refresh
    // shared by every request refused the same token. Never a verdict here: a
    // token that comes back unchanged is replayed, and the relay marks the
    // account only when that replay is refused too (`onUnauthorized`); a real
    // `invalid_grant` is marked by the refresh itself.
    const bearer = rejected?.replace(/^Bearer /i, '');
    token = await googleAccessToken(binding.account, bearer !== undefined ? { rejected: bearer } : {});
  } catch (err) {
    if (err instanceof GoogleAccountError) {
      if (err.code === 'reconnect_required') return refusal(`The Google account ${view.email} ${RECONNECT}`);
      if (err.code === 'upstream') return refusal(`Google could not be reached to renew access to ${label(view, service)}. Try again in a moment.`);
      if (err.code === 'unavailable') return refusal(`${label(view, service)} is unavailable: ${err.message}`);
      return refusal(`This Google account is no longer connected to Timon: ${SERVICE_NAMES[service]} cannot be used.`);
    }
    throw err;
  }
  return {
    authorization: `Bearer ${token}`,
    variant: googleMcpVariant(caller.missionId),
    onUnauthorized: () => markGoogleReconnectRequired(binding.account, 'unauthorized'),
  };
}

export const googleMcpProvider: GoogleMcpCredentials = {
  launchable(binding) {
    const view = getGoogleAccount(binding.account);
    return view !== null && served(view, binding.service);
  },
  upstream,
  hiddenTools(binding, seen = []) {
    const view = getGoogleAccount(binding.account);
    // An account no longer stored has no server in a launch: nothing to hide.
    if (!view) return [];
    warnUnknownTools(binding.service, seen);
    return toolsHiddenAtLevel(binding.service, view.effective[binding.service], seen);
  },
  variantOf: googleMcpVariant,
};

const warnedUnknown = new Set<string>();

/** A tool Google added is hidden until `tools.ts` says what it needs: said once per run, so the table gets completed. */
function warnUnknownTools(service: GoogleService, seen: readonly string[]): void {
  for (const tool of unknownTools(service, seen)) {
    const key = `${service}:${tool}`;
    if (warnedUnknown.has(key)) continue;
    warnedUnknown.add(key);
    console.warn(`[google] ${SERVICE_NAMES[service]} serves a tool this version does not know (${tool}): hidden from agents until the connector's tool table lists it`);
  }
}

/** Tests: forget the variants chosen so far. */
export function resetGoogleMcpVariantsForTests(): void {
  pinned.clear();
  warnedUnknown.clear();
}
