/**
 * MCP server storage. Each server is one JSON file at ~/.timon/mcp/<id>.json.
 *
 * Transports:
 *   - stdio: an executable + args, runs locally inside the orchestrator
 *     container. Use for things like chrome-devtools-mcp, postgres MCP, etc.
 *   - http: a remote URL (a hosted MCP), with optional Authorization
 *     and other headers.
 *   - plugin: a route of a loaded plugin's own, which only that plugin
 *     declares (`upsertPluginRouteMcp`); agents reach it through the relay,
 *     which dispatches in process with the mission's identity.
 *   - external: a connector the harness loads itself (a stub, never launched).
 *
 * The OAuth tokens of an http server are not in that file: they are sealed in
 * the secrets vault (`mcp-oauth-store.ts`), the file keeps the rest of the
 * OAuth state (metadata, client, redirect uri).
 *
 * Tools-per-server are cached opportunistically from claude `system:init`
 * events seen at spawn time (see refreshToolsCacheFromInit). The cache lives
 * inside the same JSON file so it survives orchestrator restarts.
 */
import {
  existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { TIMON_HOME, expandPath, portablePath } from './paths.js';
import { isInjectedMcpServer, isInjectedMcpStubId } from './injected-mcp.js';
import { accountConnectorsBlocked, isHiddenAccountConnector } from './account-connectors.js';
import { configuredVaultMcpServer } from './vault-root.js';
import { grepaiIndexAvailable } from './grepai-module.js';
import {
  serializeCodexMcpToml, serializeGrokMcpToml, serializeMcpJson, type McpLaunchServer,
} from './backends/mcp-serialize.js';
import { forgetOAuthFlows, OAuthRefreshError, refreshTokens } from './oauth.js';
import { mcpHostAddressRefusal } from './mcp-url-guard.js';
import { pinnedLaunchTarget } from './mcp-launch-proxy.js';
import { vaultEnabled } from './secrets/availability.js';
import { SecretStoreError, createSecret, deleteSecret, readSecretValue, updateSecret } from './secrets/store.js';
import { mcpRelayRoute } from './mcp-relay-route.js';
import {
  googleMcpCredentials, googleMcpPublicOnly, googleMcpUrl, isGoogleMcpService,
  type GoogleMcpBinding, type GoogleMcpCaller, type GoogleMcpVariant,
} from './mcp-google.js';
import { pluginServesRoutes } from './plugins/plugin-route-dispatch.js';
import { hasSecretArgs, maskSecretArgs, secretArgSpot } from './mcp-arg-secrets.js';
import {
  McpOAuthVaultUnavailableError, forgetMcpOAuthTokens, mcpOAuthVaultAvailable, readMcpOAuthClientSecret, readMcpOAuthTokens,
  storeMcpOAuthClientSecret, storeMcpOAuthTokens, type McpOAuthGrant,
} from './mcp-oauth-store.js';
import type { OAuthClient } from './plugins/sdk-contract/mcp-servers.js';
import type {
  McpExternalConfig, McpScope, McpServer, McpSummary, McpHttpConfig, McpPluginConfig, McpSource, McpStdioConfig, OAuthStatus, OAuthTokens,
} from './plugins/sdk-contract/mcp-servers.js';
export type {
  McpScope, McpServer, McpSummary, McpExternalConfig, McpHttpConfig, McpPluginConfig, McpSource, McpStdioConfig, McpTransport, OAuthStatus,
} from './plugins/sdk-contract/mcp-servers.js';

/** A header whose value the vault holds: the secret's id, and what goes before its value (`Bearer `). */
export type McpHeaderSecret = {
  secret_id: string;
  prefix?: string;
  /** `true`: one of the server's own `headers` (typed in the editor, sent
   *  through the API), moved to the vault. It reads back as `***` and is
   *  replaced or removed like any header. Absent: a key the daemon set itself
   *  (an Apps connector), which no reader is shown and only the daemon replaces. */
  typed?: true;
  /** `true` (a variable only): the vault holds a path under the home written
   *  `~/…`, expanded when read, so that `timon export` / `timon import` carry it
   *  to another home as they carry the paths of the server's file
   *  (`portability.ts` cannot read the vault). Harmless on an absolute value,
   *  which expanding leaves as it is. */
  home?: true;
};

/**
 * An http transport as its file holds it. `header_secrets` names, by header,
 * a secret of the vault that the launch reads (`prefix` + value). It is a
 * storage detail of the daemon, not part of the plugin contract: no reader
 * outside this module is handed it (`redactMcpServer` and `presentMcpServer`
 * drop it), and only the daemon's own code writes it — `upsertMcp` drops it
 * from any incoming transport — so no caller can point a stored secret at a
 * url of its choosing; a change of url drops it, and the secret with it.
 *
 * `headers` holds only what the vault could not take: an empty value, or every
 * value of a server written while the vault was off or locked (moved at the
 * next boot, `migrateMcpHeadersToVault`). Such a server is not given to agents
 * meanwhile: the relay it needs is keyed by the vault too.
 */
export type McpStoredHttpConfig = McpHttpConfig & {
  header_secrets?: Record<string, McpHeaderSecret>;
  /**
   * A server the Google connector declared for one account and one service
   * (`mcp-google.ts`): the relay adds that account's bearer. Written only by
   * `putGoogleMcpServer`; `upsertMcp` drops it from any incoming transport and
   * refuses to rewrite such a server, so no caller can point an account's
   * bearer at a url of its choosing.
   */
  google?: GoogleMcpBinding;
};

/**
 * A stdio transport as its file holds it. `env_secrets` names, by variable, a
 * secret of the vault holding its value (TODO #1071), like `header_secrets`:
 * a storage detail no reader is handed and no caller writes. `env` holds only
 * what the vault could not take (an empty value, or every value of a server
 * written while the vault was off or locked).
 */
export type McpStoredStdioConfig = McpStdioConfig & {
  env_secrets?: Record<string, McpHeaderSecret>;
  /**
   * By index in `args`, the vault secret holding the credential of that
   * argument (TODO #1181, `mcp-arg-secrets.ts`): the file's argument reads
   * `prefix` + `***`, the bridge reads `prefix` + the value. Same rules as
   * `env_secrets`.
   */
  args_secrets?: Record<string, McpHeaderSecret>;
};

/** A server as its file holds it (`McpServer` plus the storage-only fields). */
export type McpStoredServer = Omit<McpServer, 'transport'> & {
  transport: McpStoredStdioConfig | McpStoredHttpConfig | McpExternalConfig | McpPluginConfig;
  /**
   * A Google server only: the tools each variant listed at a mission's start
   * (`v1` lists the tools that act for the person, `v1self` leaves them out),
   * so one variant's list never stands for the other's. `tools_cache` mirrors
   * the `v1self` one, the narrower.
   */
  tools_cache_by_variant?: Partial<Record<GoogleMcpVariant, string[]>>;
  /**
   * A Google server only: every tool a mission ever saw on it. Never shrinks:
   * a tool hidden from a mission leaves its list, and must stay known to stay
   * hidden. Lets the connector hide a tool Google added that its table lacks.
   */
  tools_seen?: string[];
};

export const MCP_DIR = join(TIMON_HOME, 'mcp');

const ID_RE = /^[a-z0-9._-]+$/;

function validId(id: string): void {
  if (!ID_RE.test(id)) throw new Error(`invalid mcp id: ${id}`);
}

function fpath(id: string): string {
  return join(MCP_DIR, id + '.json');
}

function readFileRecord(id: string): McpStoredServer | null {
  const p = fpath(id);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as McpStoredServer;
  } catch {
    return null;
  }
}

function writeFileRecord(server: McpStoredServer): void {
  mkdirSync(MCP_DIR, { recursive: true });
  writeFileSync(fpath(server.id), JSON.stringify(server, null, 2) + '\n');
}

/**
 * Why `server` cannot be given to every agent, or null. What the harness loads
 * itself and what Timon injects are not Timon's to hand out, and a Google
 * account's server is granted by a person on one agent at a time.
 */
export function mcpScopeUnsupported(server: McpStoredServer): string | null {
  if (server.transport.type === 'external' || isDiscoveredMcp(server)) return 'an account connector is loaded by the harness itself';
  if ([server.id, server.name ?? ''].some((key) => key !== '' && (isInjectedMcpServer(key) || isInjectedMcpStubId(key)))) {
    return 'Timon adds this server to sessions itself';
  }
  if (googleBindingOf(server)) return 'a Google account\'s server is given to one agent at a time';
  return null;
}

/**
 * The servers every agent gets (`McpServer.scope: 'all'`). The one place that
 * reads the scope: a mission's set is composed from it (`mission-mcp-servers.ts`).
 */
export function globalMcpServerIds(): string[] {
  if (!existsSync(MCP_DIR)) return [];
  return readdirSync(MCP_DIR).flatMap((f) => {
    if (!f.endsWith('.json')) return [];
    const id = f.slice(0, -'.json'.length);
    if (!ID_RE.test(id)) return [];
    const server = readFileRecord(id);
    return server?.scope === 'all' && !mcpScopeUnsupported(server) ? [id] : [];
  }).sort((a, b) => a.localeCompare(b));
}

const globalListeners = new Set<() => void>();

/** Told when what every agent gets changes, whoever wrote it: a route, a plugin, the Apps page. */
export function onGlobalMcpChange(listener: () => void): () => void {
  globalListeners.add(listener);
  return () => { globalListeners.delete(listener); };
}

/** What a launch reads of a server: its observed state (status, tools) does not count. */
function launchShape(server: McpStoredServer | null): string {
  return server ? JSON.stringify([server.name, server.scope, server.public_only, server.transport]) : '';
}

function announceGlobalChange(before: McpStoredServer | null, after: McpStoredServer | null): void {
  if (before?.scope !== 'all' && after?.scope !== 'all') return;
  if (launchShape(before) === launchShape(after)) return;
  for (const listener of globalListeners) {
    try { listener(); } catch (err) {
      console.warn(`[timon] mcp: a change of the servers of every agent was not applied: ${(err as Error).message}`);
    }
  }
}

/** The tokens a record still carries in its file: written before the vault held them. */
function fileTokens(s: McpServer): OAuthTokens | undefined {
  return s.transport.type === 'http' ? s.transport.oauth?.tokens : undefined;
}

function withoutTokens(s: McpStoredServer): McpStoredServer {
  if (s.transport.type !== 'http' || !s.transport.oauth?.tokens) return s;
  const { tokens: _sealed, ...oauth } = s.transport.oauth;
  return { ...s, transport: { ...s.transport, oauth } };
}

/**
 * Takes the tokens out of a file that still holds them (written before the
 * vault held them). They are sealed and read back first; when that fails — the
 * vault off, its master key unreadable, a read-back that differs — they are
 * dropped all the same and the server must be connected again: a token never
 * stays in a file the agents' shell can read, waiting for a vault to come back.
 * Returns the record as it now stands and whether its tokens reached the vault.
 */
// Every read of a server file retries the move: one warning per server and process is enough.
const moveWarned = new Set<string>();

function warnDropped(id: string, why: string): void {
  if (moveWarned.has(id)) return;
  moveWarned.add(id);
  console.warn(`[timon] mcp ${id}: its OAuth tokens were removed from its file without reaching the secrets vault (${why}); connect it again`);
}

function moveTokensToVault(s: McpStoredServer): { record: McpStoredServer; moved: boolean } {
  const tokens = fileTokens(s);
  if (!tokens || s.transport.type !== 'http') return { record: s, moved: false };
  let failure: string | null = null;
  if (!mcpOAuthVaultAvailable()) failure = 'the secrets vault is off';
  else {
    try {
      storeMcpOAuthTokens(s.id, s.transport.url, tokens);
      if (JSON.stringify(readMcpOAuthTokens(s.id, s.transport.url)) !== JSON.stringify(tokens)) {
        failure = 'the vault did not give them back';
      }
    } catch (error) {
      failure = error instanceof McpOAuthVaultUnavailableError ? 'the secrets vault is unavailable' : (error as Error).name;
    }
  }
  if (failure) {
    forgetMcpOAuthTokens(s.id);
    warnDropped(s.id, failure);
    const dropped: McpStoredServer = { ...withoutTokens(s), last_status: 'needs-auth' };
    writeFileRecord(dropped);
    return { record: dropped, moved: false };
  }
  moveWarned.delete(s.id);
  const stripped = withoutTokens(s);
  writeFileRecord(stripped);
  return { record: stripped, moved: true };
}

function readRaw(id: string): McpStoredServer | null {
  let s = readFileRecord(id);
  // A file from before the vault held the tokens is cleaned at first read, not only at boot.
  if (s && fileTokens(s)) s = moveTokensToVault(s).record;
  if (s && fileClientSecret(s) && vaultEnabled()) s = moveClientSecretToVault(s).record;
  return s;
}

/** The client secret a record still carries in its file: written before the vault held it, or while it was off. */
function fileClientSecret(s: McpServer): string | undefined {
  return s.transport.type === 'http' ? s.transport.oauth?.client?.client_secret : undefined;
}

function withoutClientSecret(s: McpStoredServer): McpStoredServer {
  if (s.transport.type !== 'http' || !s.transport.oauth?.client?.client_secret) return s;
  const { client_secret: _sealed, ...client } = s.transport.oauth.client;
  return { ...s, transport: { ...s.transport, oauth: { ...s.transport.oauth, client } } };
}

/**
 * Moves a client secret its file holds into the vault: sealed, read back, and
 * only then taken out of the file. Unlike tokens, nothing is dropped when the
 * vault cannot take it (it opens nothing on its own, and a lost one means
 * registering the client again): it waits in the file for the vault.
 */
function moveClientSecretToVault(s: McpStoredServer): { record: McpStoredServer; moved: boolean } {
  const secret = fileClientSecret(s);
  if (!secret || s.transport.type !== 'http') return { record: s, moved: false };
  try {
    storeMcpOAuthClientSecret(s.id, s.transport.url, secret);
    if (readMcpOAuthClientSecret(s.id, s.transport.url) !== secret) return { record: s, moved: false };
  } catch {
    return { record: s, moved: false };
  }
  const stripped = withoutClientSecret(s);
  writeFileRecord(stripped);
  return { record: stripped, moved: true };
}

/**
 * The OAuth client of a server as the token endpoint needs it: its
 * `client_secret` read back from the vault (or from the file, while the vault
 * could not take it). For the daemon's own OAuth code only.
 */
export function mcpOAuthClient(s: McpServer): OAuthClient | undefined {
  if (s.transport.type !== 'http' || !s.transport.oauth?.client) return undefined;
  const client = s.transport.oauth.client;
  if (client.client_secret) return client;
  const secret = readMcpOAuthClientSecret(s.id, s.transport.url);
  return secret ? { ...client, client_secret: secret } : client;
}

/**
 * Writes a server: its tokens to the vault, the rest to its file. Without a
 * vault, tokens are refused (`McpOAuthVaultUnavailableError`) rather than
 * written in clear.
 */
function writeRaw(input: McpStoredServer): void {
  let server = input;
  // The client secret goes to the vault when it can take it; otherwise it waits in the file.
  if (fileClientSecret(server) && vaultEnabled()) server = moveClientSecretOut(server);
  const tokens = fileTokens(server);
  if (!tokens || server.transport.type !== 'http') {
    writeFileRecord(server);
    return;
  }
  // Throws when the vault is off or its master key unreadable (a locked keyring).
  storeMcpOAuthTokens(server.id, server.transport.url, tokens);
  writeFileRecord(withoutTokens(server));
}

function moveClientSecretOut(server: McpStoredServer): McpStoredServer {
  const secret = fileClientSecret(server);
  if (!secret || server.transport.type !== 'http') return server;
  try {
    storeMcpOAuthClientSecret(server.id, server.transport.url, secret);
    if (readMcpOAuthClientSecret(server.id, server.transport.url) === secret) return withoutClientSecret(server);
  } catch { /* kept in the file until the vault can take it */ }
  return server;
}

/**
 * The OAuth tokens of a server, from the vault only; without one, the relay
 * answers "not connected".
 */
function oauthTokensOf(s: McpServer): McpOAuthGrant | undefined {
  if (s.transport.type !== 'http' || !s.transport.oauth) return undefined;
  return readMcpOAuthTokens(s.id, s.transport.url);
}

/**
 * Takes out of every server file the OAuth tokens it still holds (written
 * before the vault held them): moved into the vault, or dropped when it cannot
 * take them (`moveTokensToVault`). Idempotent, run at every boot.
 */
export function migrateMcpOAuthTokensToVault(): { moved: string[]; dropped: string[] } {
  const moved: string[] = [];
  const dropped: string[] = [];
  if (!existsSync(MCP_DIR)) return { moved, dropped };
  for (const f of readdirSync(MCP_DIR)) {
    if (!f.endsWith('.json')) continue;
    const id = f.slice(0, -'.json'.length);
    if (!ID_RE.test(id)) continue;
    const s = readFileRecord(id);
    if (!s || !fileTokens(s)) continue;
    if (moveTokensToVault(s).moved) moved.push(id);
    else dropped.push(id);
  }
  return { moved, dropped };
}

function oauthStatus(s: McpServer): OAuthStatus {
  if (s.transport.type !== 'http' || !s.transport.oauth) return 'none';
  const t = oauthTokensOf(s);
  if (!t) return 'pending';
  if (t.expires_at && t.expires_at < Date.now() && !t.refresh_token) return 'expired';
  return 'authorized';
}

function summarise(s: McpStoredServer): McpSummary {
  // Strip the transport union to a plain enum + drop secrets from the summary.
  const { transport, ...rest } = s;
  return {
    ...rest,
    transport_type: transport.type,
    tools_count: s.tools_cache?.length ?? 0,
    oauth_status: oauthStatus(s),
    // Said on the list, not only in the daemon's log: the page is where a user
    // looks for why an agent did not get the server.
    ...((relayedServer(s) || bridgedStdioServer(s) || pluginRouteServer(s)) && !vaultEnabled() ? { held_back: 'vault_off' as const } : {}),
  };
}

/**
 * A stub `refreshToolsCacheFromInit` wrote for a server Timon itself injects
 * (`timon`, `timon-browser`…). Older versions did, and the entry then read as a
 * second server with other rights, while excluding it banned the real one.
 */
function isInjectedStub(s: McpServer): boolean {
  return s.transport.type === 'external' && isInjectedMcpServer(s.transport.claude_key);
}

/**
 * Whether `key` (a server name from claude's `init`) is a claude.ai account
 * connector. claude names those `claude.ai <X>` (tools `mcp__claude_ai_<X>__*`);
 * anything else it reports comes from the user's own claude configuration,
 * and labelling it "claude.ai" told a tester without an account that Timon had
 * one (TIM-0088).
 */
export function isClaudeAiConnectorKey(key: string): boolean {
  return /^claude[._]ai[\s_]/i.test(key);
}

/** Origin of a server claude reports and Timon does not manage. */
export function discoveredSource(key: string): 'claude_ai' | 'claude_cli' {
  return isClaudeAiConnectorKey(key) ? 'claude_ai' : 'claude_cli';
}

const DISCOVERED_DESCRIPTION: Record<'claude_ai' | 'claude_cli', string> = {
  claude_ai: 'Auto-discovered from claude (account connector).',
  claude_cli: 'Auto-discovered from claude (local claude configuration).',
};

/**
 * Whether an entry was discovered from claude rather than added in Timon.
 * Both kinds load through claude itself, so both can only be cut with
 * `--disallowedTools`, and a mission may manage neither.
 */
export function isDiscoveredMcp(s: { source?: McpSource }): boolean {
  return s.source === 'claude_ai' || s.source === 'claude_cli';
}

export function listMcp(): McpSummary[] {
  if (!existsSync(MCP_DIR)) return [];
  const out: McpSummary[] = [];
  for (const f of readdirSync(MCP_DIR)) {
    if (!f.endsWith('.json')) continue;
    const id = f.slice(0, -'.json'.length);
    if (!ID_RE.test(id)) continue;
    const s = readRaw(id);
    // Hidden even before `purgeInjectedMcpStubs` has removed the file: nothing
    // may offer such an entry to a user or to an exclusion list.
    if (s && !isInjectedStub(s)) out.push(summarise(s));
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * What a person or an agent may be shown: `listMcp` without the account
 * connectors once they are removed from Timon. The launch, the default
 * exclusions and every cut keep reading `listMcp`.
 */
export function listVisibleMcp(): McpSummary[] {
  return listMcp().filter((s) => !isHiddenAccountConnector(s));
}

/** The notes connector the user named (`TIMON_VAULT_MCP_SERVER`), when the global switch keeps agents from it. */
export function blockedNotesConnector(): string | null {
  const id = configuredVaultMcpServer();
  if (!id || !ID_RE.test(id) || !accountConnectorsBlocked()) return null;
  const server = readRaw(id);
  return server?.source === 'claude_ai' ? server.name || id : null;
}

/**
 * What a freshly created agent starts without: every discovered account
 * connector, since each loads its whole tool catalogue into every turn. A
 * server Timon injects itself is never one of them, even if a stale entry for
 * it is still around — excluding it bans its tools (`mcp__timon__*`).
 */
export function defaultExcludedMcpIds(): string[] {
  return listMcp()
    .filter((m) => m.id.startsWith('ext-') && !isInjectedMcpStubId(m.id) && !isInjectedMcpServer(m.name || m.id))
    .map((m) => m.id);
}

/** The stored server, storage-only fields included: for the daemon's own code. A plugin reads `redactMcpServer`'s. */
export function getMcp(id: string): McpStoredServer | null {
  validId(id);
  return readRaw(id);
}

/** The daemon has just reached this server itself (`mcp-check-memory.ts`). */
export function markMcpConnected(id: string): void {
  const stored = getMcp(id);
  if (stored) writeRaw({ ...stored, last_status: 'connected', last_seen_at: Date.now() });
}

/** What a masked secret becomes for a caller who may not manage MCP servers. */
const SECRET_MASK = '***';

function maskValues(map: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(map)) out[key] = SECRET_MASK;
  return out;
}

/**
 * Every header of a server as a reader is shown it: the ones its file still
 * holds and the ones the vault holds for it, each worth `***`. The keys the
 * daemon set itself (an Apps connector's) are not among them.
 */
function maskedHeaders(transport: McpStoredHttpConfig): Record<string, string> | undefined {
  const typed = Object.entries(transport.header_secrets ?? {}).filter(([, ref]) => ref.typed).map(([header]) => header);
  const names = [...Object.keys(transport.headers ?? {}), ...typed];
  return names.length ? Object.fromEntries(names.map((name) => [name, SECRET_MASK])) : undefined;
}

/**
 * A server as a caller who manages MCP servers reads it (the editor): the
 * stored record, with no header value — a value the vault holds is never read
 * back, as for a connector's key, and one its file still holds is masked the
 * same way, so that the form is the same whatever the vault could take. A save
 * that sends `***` back keeps the stored value (`upsertMcp`).
 */
export function presentMcpServer(s: McpStoredServer): McpServer {
  if (s.transport.type === 'stdio') return { ...s, transport: publicStdio(s.transport) };
  if (s.transport.type !== 'http') return s;
  const { header_secrets: _vaultRefs, headers: _stored, ...rest } = s.transport;
  const headers = maskedHeaders(s.transport);
  return { ...s, transport: { ...rest, ...(headers ? { headers } : {}) } };
}

/**
 * A server with every secret scrubbed, for a caller who may not manage MCP
 * servers (audit CLI/MCP P1-4). `GET /api/mcp/:id` returns the full transport — headers,
 * OAuth tokens, stdio env — and an agent (through `mcp_server_get`) or an
 * employee must not read those back. Keys are kept (the editor and tool
 * descriptions need the shape), only the VALUES are masked, so no secret ever
 * reaches a non-privileged caller. `command`, `args`, `url`, OAuth metadata and
 * `client_id` are not secrets and stay.
 */
export function redactMcpServer(s: McpStoredServer): McpServer {
  const transport = s.transport;
  if (transport.type === 'stdio') return { ...s, transport: publicStdio(transport) };
  if (transport.type === 'http') {
    const headers = maskedHeaders(transport);
    let oauth = transport.oauth;
    if (oauth) {
      const tokens = oauth.tokens
        ? {
            ...oauth.tokens,
            access_token: SECRET_MASK,
            ...(oauth.tokens.refresh_token ? { refresh_token: SECRET_MASK } : {}),
          }
        : oauth.tokens;
      oauth = {
        ...oauth,
        client: {
          ...oauth.client,
          ...(oauth.client.client_secret ? { client_secret: SECRET_MASK } : {}),
        },
        ...(tokens ? { tokens } : {}),
      };
    }
    // Which vault secret holds a key is the daemon's business, not the reader's.
    const { header_secrets: _vaultRefs, headers: _stored, ...publicTransport } = transport;
    return {
      ...s,
      transport: { ...publicTransport, ...(headers ? { headers } : {}), ...(oauth ? { oauth } : {}) },
    };
  }
  // external: `claude_key` is a server name, not a secret.
  return s;
}

/**
 * The transport a mission token asks to store, with the secrets it could not
 * read put back (audit CLI/MCP P1-4).
 *
 * A mission is shown a server with every secret value masked (`redactMcpServer`),
 * so an agent that edits one and sends it back returns `***` where the stored
 * value was. Writing that would destroy the secret; the stored value is kept
 * instead — but only while the server still points where it did. A mask carried
 * to another `url` (or another `command` / `args`) would have the next spawn send
 * the stored credential to a destination of the caller's choosing: that is
 * refused, the caller has to type the value itself.
 *
 * `oauth` never comes from a mission: only the authorisation flow writes it, and
 * a masked round trip would overwrite the stored tokens with `***`. The stored
 * state is kept by `upsertMcp` while the url is unchanged.
 */
export function missionTransport(
  existing: McpStoredServer | null,
  incoming: McpStdioConfig | McpHttpConfig,
): { transport: McpStdioConfig | McpHttpConfig } | { refusal: string } {
  const stored = existing?.transport;
  if (incoming.type === 'stdio') {
    const { env_secrets: _dropped, args_secrets: _droppedArgs, ...rest } = incoming as McpStoredStdioConfig;
    // A masked variable stays masked: `upsertMcp` carries the stored value over
    // itself, from the vault or the file. Refused here first, so that the
    // mission's refusal is audited and says why.
    for (const [key, value] of Object.entries(rest.env ?? {})) {
      if (value !== SECRET_MASK) continue;
      const why = maskedEnvGap(stored ?? null, rest, key);
      if (why) return { refusal: maskedRefusal('env', key, why) };
    }
    for (const { index, prefix } of maskedArgs(rest)) {
      const why = maskedArgGap(stored ?? null, rest, index, prefix);
      if (why) return { refusal: maskedRefusal('args', String(index), why) };
    }
    return { transport: rest };
  }
  const rest: McpHttpConfig = { ...incoming };
  delete rest.oauth;
  // A masked header stays masked: `upsertMcp` carries the stored value over
  // itself, from the vault or the file. Refused here first, so that the
  // mission's refusal is audited and says why.
  for (const [key, value] of Object.entries(rest.headers ?? {})) {
    if (value !== SECRET_MASK) continue;
    const why = maskedHeaderGap(stored ?? null, rest.url, key);
    if (why) return { refusal: maskedRefusal('headers', key, why) };
  }
  return { transport: rest };
}

export type McpDraft =
  | { transport: McpStdioConfig | McpHttpConfig; secrets: string[] }
  /** `unreadable`: the stored value exists and the daemon cannot read it (vault, sign-in). */
  | { refusal: string; unreadable?: string };

/**
 * A draft that is not saved yet, with the values its `***` stand for, under the
 * rules of a save (`missionTransport`): a stored secret goes only where it was
 * stored for. `secrets` are the values no answer may quote. Never leaves the daemon.
 */
export async function resolveMcpDraft(id: string | undefined, draft: McpStdioConfig | McpHttpConfig): Promise<McpDraft> {
  const existing = id ? getMcp(id) : null;
  const checked = missionTransport(existing, draft);
  if ('refusal' in checked) return checked;
  const transport = checked.transport;
  if (transport.type === 'stdio') {
    const stored = existing?.transport.type === 'stdio' && sameStdioTarget(existing.transport, transport) ? existing.transport : null;
    const env = { ...(transport.env ?? {}) };
    const args = [...(transport.args ?? [])];
    const maskedKeys = Object.keys(env).filter((key) => env[key] === SECRET_MASK);
    const maskedAt = maskedArgs(transport);
    if (maskedKeys.length || maskedAt.length) {
      const storedEnv = stored && stdioEnv(existing!.id, stored);
      const storedArgs = stored && stdioArgs(existing!.id, stored);
      if (!storedEnv || !storedArgs) return { refusal: 'the stored value cannot be read', unreadable: 'vault' };
      for (const key of maskedKeys) env[key] = storedEnv[key]!;
      for (const { index } of maskedAt) args[index] = storedArgs[index]!;
    }
    const argSecrets = args.flatMap((arg, i) => {
      const spot = secretArgSpot(args, i);
      return spot ? [arg.slice(spot.prefix.length)] : [];
    });
    return { transport: { type: 'stdio', command: transport.command, args, env }, secrets: [...Object.values(env), ...argSecrets] };
  }
  const typed = transport.headers ?? {};
  const http = existing?.transport.type === 'http' && existing.transport.url === transport.url ? existing.transport : null;
  let stored: Record<string, string> = {};
  // A Google account's token is bound to the agent that calls: a check has none.
  if (http && !http.google) {
    if (relayedServer(existing!)) {
      const upstream = await mcpRelayUpstream(existing!.id);
      if (upstream && !('headers' in upstream)) return { refusal: 'the stored credentials cannot be used', unreadable: upstream.reason };
      stored = upstream?.headers ?? {};
    } else stored = http.headers ?? {};
  }
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(typed)) {
    const real = value === SECRET_MASK ? stored[key] : value;
    if (real === undefined) return { refusal: maskedRefusal('headers', key, 'no stored value') };
    headers[key] = real;
  }
  // What the daemon adds on its own for this server: the sign-in's bearer, an app's key.
  const named = new Set(Object.keys(typed).map((key) => key.toLowerCase()));
  for (const [key, value] of Object.entries(stored)) {
    const own = (key.toLowerCase() === 'authorization' && http?.oauth) || (http?.header_secrets?.[key] && !http.header_secrets[key].typed);
    if (own && !named.has(key.toLowerCase())) headers[key] = value;
  }
  return { transport: { type: 'http', url: transport.url, headers }, secrets: Object.values(headers) };
}

/** Why a masked header cannot keep its stored value at `url`; `null` when it can. */
function maskedHeaderGap(stored: McpStoredServer['transport'] | null, url: string, header: string): string | null {
  if (stored?.type !== 'http' || stored.url !== url) return stored?.type === 'http' ? 'url changed' : 'no stored value';
  if (stored.headers?.[header] !== undefined || stored.header_secrets?.[header]?.typed) return null;
  return 'no stored value';
}

/** The indexes of `args` whose credential the vault holds. */
function sealedArgIndexes(transport: McpStoredStdioConfig): Set<number> {
  return new Set(Object.keys(transport.args_secrets ?? {}).map(Number));
}

/** A stdio server's arguments with every credential masked: what a reader sees, and what a target is judged on. */
function publicArgs(transport: Pick<McpStoredStdioConfig, 'args' | 'args_secrets'>): string[] {
  return maskSecretArgs(transport.args, sealedArgIndexes(transport as McpStoredStdioConfig));
}

/** Same command, same arguments — a credential argument's value apart, as a variable's is. */
function sameStdioTarget(stored: McpStoredServer['transport'] | null, incoming: Pick<McpStdioConfig, 'command' | 'args'>): boolean {
  return stored?.type === 'stdio'
    && stored.command === incoming.command
    && JSON.stringify(publicArgs(stored)) === JSON.stringify(maskSecretArgs(incoming.args));
}

/** Whether `incoming` points where `stored` does: the same url, or the same command and arguments. */
export function sameMcpTarget(stored: McpStoredServer['transport'], incoming: McpStdioConfig | McpHttpConfig): boolean {
  return incoming.type === 'http' ? stored.type === 'http' && stored.url === incoming.url : sameStdioTarget(stored, incoming);
}

/** Why a masked credential argument cannot keep its stored value; `null` when it can. */
function maskedArgGap(stored: McpStoredServer['transport'] | null, incoming: Pick<McpStdioConfig, 'command' | 'args'>, index: number, prefix: string): string | null {
  if (!sameStdioTarget(stored, incoming)) return stored?.type === 'stdio' ? 'command or args changed' : 'no stored value';
  if (stored?.type !== 'stdio') return 'no stored value';
  const ref = stored.args_secrets?.[String(index)];
  if (ref) return (ref.prefix ?? '') === prefix ? null : 'no stored value';
  const before = stored.args?.[index];
  return before !== undefined && before.startsWith(prefix) && before.length > prefix.length && before.slice(prefix.length) !== SECRET_MASK
    ? null
    : 'no stored value';
}

/** The masked credential arguments of `incoming`: index and prefix. */
function maskedArgs(incoming: Pick<McpStdioConfig, 'args'>): Array<{ index: number; prefix: string }> {
  const args = incoming.args ?? [];
  const out: Array<{ index: number; prefix: string }> = [];
  args.forEach((arg, index) => {
    const spot = secretArgSpot(args, index);
    if (spot && arg === spot.prefix + SECRET_MASK) out.push({ index, prefix: spot.prefix });
  });
  return out;
}

/** Why a masked variable cannot keep its stored value for this command; `null` when it can. */
function maskedEnvGap(stored: McpStoredServer['transport'] | null, incoming: Pick<McpStdioConfig, 'command' | 'args'>, key: string): string | null {
  if (!sameStdioTarget(stored, incoming)) return stored?.type === 'stdio' ? 'command or args changed' : 'no stored value';
  if (stored?.type !== 'stdio') return 'no stored value';
  return stored.env?.[key] !== undefined || stored.env_secrets?.[key] ? null : 'no stored value';
}

/**
 * A stdio transport as any reader is shown it: every variable, from the file
 * or the vault, worth `***`, and never which secret holds one. The superadmin's
 * editor too: a value the vault holds is not read back (TODO #1071).
 */
function publicStdio(transport: McpStoredStdioConfig): McpStdioConfig {
  const { env_secrets: refs, env: stored, args_secrets: _argRefs, ...rest } = transport;
  const args = rest.args ? { args: publicArgs(transport) } : {};
  const names = [...Object.keys(stored ?? {}), ...Object.keys(refs ?? {})];
  return names.length ? { ...rest, ...args, env: maskValues(Object.fromEntries(names.map((name) => [name, '']))) } : { ...rest, ...args };
}

function maskedRefusal(field: 'env' | 'headers' | 'args', key: string, why: string): string {
  return `${field}.${key} is the masked value (${SECRET_MASK}) and the stored secret cannot be carried over (${why}): `
    + 'send the real value, or leave the entry out';
}

export type UpsertMcpInput = {
  id: string;
  name?: string;
  description?: string;
  transport: McpStdioConfig | McpHttpConfig;
  /** The stamp of the mission that declares the server; absent for a human. */
  createdBy?: McpServer['created_by'];
  /** The writer is held to public addresses (`McpServer.public_only`); a write
   *  without it clears the mark — to `false` on a server a mission declared, so
   *  that it never reads as one written before the rule. */
  publicOnly?: boolean;
  /** Vault-held headers (`McpHttpConfig.header_secrets`). Only the daemon's
   *  own code passes this: a `header_secrets` inside `transport` is dropped. */
  headerSecrets?: McpStoredHttpConfig['header_secrets'];
  /** The Apps catalogue entry this server was connected from (`McpServer.app_slug`). */
  appSlug?: string;
  /** `McpServer.scope`. Absent keeps the stored one: a write of the transport
   *  never takes a server from the agents, nor gives it to them. The caller has
   *  judged who may (`mcpGlobalRefusal`). */
  scope?: McpScope;
};

export function upsertMcp(input: UpsertMcpInput): McpStoredServer {
  validId(input.id);
  if (input.transport.type === 'stdio') {
    if (!input.transport.command) throw new Error('stdio transport requires command');
  } else if (input.transport.type === 'http') {
    if (!input.transport.url) throw new Error('http transport requires url');
  } else if ((input.transport as { type: string }).type === 'plugin') {
    // Only the plugin itself declares a route of its own (`upsertPluginRouteMcp`):
    // whoever writes here could otherwise point agents at any plugin's routes.
    throw new Error('a plugin MCP server is declared by its plugin only');
  } else {
    throw new Error(`unknown transport type: ${(input.transport as { type: string }).type}`);
  }
  const existing = readRaw(input.id);
  if (existing && googleBindingOf(existing)) throw new McpManagedServerError(input.id);
  // Preserve oauth state across UI saves: the editor only round-trips
  // url/headers, so we'd otherwise wipe tokens on every "Save".
  let transport = withoutHeaderSecrets(input.transport);
  if (
    transport.type === 'http' &&
    existing?.transport.type === 'http' &&
    existing.transport.oauth &&
    !transport.oauth &&
    existing.transport.url === transport.url
  ) {
    transport = { ...transport, oauth: existing.transport.oauth };
  }
  const sameTarget = transport.type === 'http' && existing?.transport.type === 'http'
    && existing.transport.url === transport.url;
  let sealed: Record<string, McpHeaderSecret> = {};
  let sealedArgs: Record<string, McpHeaderSecret> = {};
  if (transport.type === 'stdio') {
    // Same rule as headers: a stored variable keeps reaching the command it was
    // given for, and is never carried to another one.
    const { kept, clear } = resolveEnv(input.id, transport, existing?.transport ?? null);
    const args = resolveArgs(input.id, transport, existing?.transport ?? null);
    const { refs, file } = sealOrKeep(input.id, clear, 'env');
    sealed = refs;
    const argsSealed = sealArgs(input.id, args.file, args.clear);
    sealedArgs = argsSealed.refs;
    const { env: _incoming, ...rest } = transport;
    const vaultHeld = { ...kept, ...refs };
    const argsHeld = { ...args.kept, ...argsSealed.refs };
    transport = {
      ...rest,
      ...(rest.args ? { args: argsSealed.args } : {}),
      ...(hasEntries(file) ? { env: file } : {}),
      ...(hasEntries(vaultHeld) ? { env_secrets: vaultHeld } : {}),
      ...(hasEntries(argsHeld) ? { args_secrets: argsHeld } : {}),
    } as McpStoredStdioConfig;
  }
  if (transport.type === 'http') {
    // Same rule as oauth: a stored key keeps reaching the url it was given
    // for, and is never carried to another one.
    const before = sameTarget && existing?.transport.type === 'http' ? existing.transport : undefined;
    const daemonKeys = input.headerSecrets ?? daemonHeaderSecrets(before?.header_secrets);
    const { kept, clear } = resolveHeaders(input.id, transport.headers, existing?.transport ?? null, transport.url);
    const { refs, file } = sealOrKeep(input.id, clear, 'header');
    sealed = refs;
    const { headers: _incoming, ...rest } = transport;
    const vaultHeld = { ...daemonKeys, ...kept, ...refs };
    transport = {
      ...rest,
      ...(hasEntries(file) ? { headers: file } : {}),
      ...(hasEntries(vaultHeld) ? { header_secrets: vaultHeld } : {}),
    };
  }
  // The Apps provenance vouches for a reviewed endpoint: a server moved to
  // another url is no longer that app's connection, and Apps leaves it alone.
  const appSlug = input.appSlug ?? (sameTarget ? existing?.app_slug : undefined);
  // Tokens obtained for another url, or for a server that no longer uses OAuth, are forgotten.
  if (existing?.transport.type === 'http' && existing.transport.oauth
    && (transport.type !== 'http' || !transport.oauth || transport.url !== existing.transport.url)) {
    forgetMcpOAuthTokens(input.id);
  }
  const merged: McpStoredServer = {
    id: input.id,
    name: input.name ?? input.id,
    description: input.description,
    transport,
    last_status: existing?.last_status,
    last_seen_at: existing?.last_seen_at,
    tools_cache: existing?.tools_cache,
    tools_cached_at: existing?.tools_cached_at,
    source: 'timon',
    ...(input.createdBy ? { created_by: input.createdBy } : {}),
    ...(transport.type === 'http' && (input.publicOnly || input.createdBy) ? { public_only: !!input.publicOnly } : {}),
    ...(appSlug ? { app_slug: appSlug } : {}),
    ...((input.scope ?? existing?.scope) === 'all' ? { scope: 'all' as const } : {}),
  };
  if (merged.scope === 'all') {
    const unsupported = mcpScopeUnsupported(merged);
    if (unsupported) {
      deleteRefs(sealed);
      deleteRefs(sealedArgs);
      throw new Error(`mcp ${input.id} cannot be given to every agent: ${unsupported}`);
    }
  }
  try {
    writeRaw(merged);
  } catch (err) {
    // Nothing names them: left in the vault, they would be keys nobody sees the use of.
    deleteRefs(sealed);
    deleteRefs(sealedArgs);
    throw err;
  }
  // Only once the new record is written: a failed write leaves the server
  // as it was, keys included.
  forgetUnreferencedKeys(input.id, existing, merged);
  announceGlobalChange(existing, merged);
  return merged;
}

/**
 * Gives a stored server to every agent, or back to those that list it, without
 * rewriting anything else of it. `null` when there is no such server; throws
 * when it is one that cannot be shared. The caller has judged who may.
 */
export function setMcpScope(id: string, scope: McpScope): McpStoredServer | null {
  validId(id);
  const existing = readRaw(id);
  if (!existing) return null;
  if (scope === 'all') {
    const unsupported = mcpScopeUnsupported(existing);
    if (unsupported) throw new Error(`mcp ${id} cannot be given to every agent: ${unsupported}`);
  }
  const { scope: _before, ...rest } = existing;
  const next: McpStoredServer = scope === 'all' ? { ...rest, scope } : rest;
  writeRaw(next);
  announceGlobalChange(existing, next);
  return next;
}

/** The keys the daemon set itself (an Apps connector's): kept across a save that does not name them. */
function daemonHeaderSecrets(refs: McpStoredHttpConfig['header_secrets']): Record<string, McpHeaderSecret> {
  return Object.fromEntries(Object.entries(refs ?? {}).filter(([, ref]) => !ref.typed));
}

/**
 * The headers a write asks for, split into the vault-held ones a masked value
 * (`***`) keeps (`kept`) and the values to store (`clear`): typed, or carried
 * over from the file for a masked one. A masked header whose stored value
 * cannot be carried — none stored, or the server moved to another url — is an
 * error: the stored credential never follows a server elsewhere.
 */
function resolveHeaders(
  id: string,
  headers: Record<string, string> | undefined,
  stored: McpStoredServer['transport'] | null,
  url: string,
): { kept: Record<string, McpHeaderSecret>; clear: Record<string, string> } {
  const kept: Record<string, McpHeaderSecret> = {};
  const clear: Record<string, string> = {};
  for (const [header, value] of Object.entries(headers ?? {})) {
    if (value !== SECRET_MASK) { clear[header] = value; continue; }
    const why = maskedHeaderGap(stored, url, header);
    if (why || stored?.type !== 'http') throw new Error(`mcp ${id}: ${maskedRefusal('headers', header, why ?? 'no stored value')}`);
    const ref = stored.header_secrets?.[header];
    if (ref?.typed) kept[header] = ref;
    else clear[header] = stored.headers?.[header] ?? '';
  }
  return { kept, clear };
}

/**
 * The variables a write of a stdio server asks for, split like `resolveHeaders`:
 * the vault-held ones a masked value keeps, and the values to store.
 */
function resolveEnv(
  id: string,
  incoming: McpStdioConfig,
  stored: McpStoredServer['transport'] | null,
): { kept: Record<string, McpHeaderSecret>; clear: Record<string, string> } {
  const kept: Record<string, McpHeaderSecret> = {};
  const clear: Record<string, string> = {};
  for (const [key, value] of Object.entries(incoming.env ?? {})) {
    if (value !== SECRET_MASK) { clear[key] = value; continue; }
    const why = maskedEnvGap(stored, incoming, key);
    if (why || stored?.type !== 'stdio') throw new Error(`mcp ${id}: ${maskedRefusal('env', key, why ?? 'no stored value')}`);
    const ref = stored.env_secrets?.[key];
    if (ref) kept[key] = ref;
    else clear[key] = stored.env?.[key] ?? '';
  }
  return { kept, clear };
}

/**
 * The credential arguments a write of a stdio server asks for: `kept`, the
 * vault-held ones a masked value keeps, by index; `clear`, the values to seal,
 * typed or carried over from the file; `file`, the arguments to store before
 * sealing. A masked one that cannot keep its value is an error, as for a variable.
 */
function resolveArgs(
  id: string,
  incoming: McpStdioConfig,
  stored: McpStoredServer['transport'] | null,
): { file: string[]; kept: Record<string, McpHeaderSecret>; clear: Record<string, { prefix: string; value: string }> } {
  const file = [...(incoming.args ?? [])];
  const kept: Record<string, McpHeaderSecret> = {};
  const clear: Record<string, { prefix: string; value: string }> = {};
  file.forEach((arg, index) => {
    const spot = secretArgSpot(file, index);
    if (!spot) return;
    const value = arg.slice(spot.prefix.length);
    if (value !== SECRET_MASK) { clear[String(index)] = { prefix: spot.prefix, value }; return; }
    const why = maskedArgGap(stored, incoming, index, spot.prefix);
    if (why || stored?.type !== 'stdio') throw new Error(`mcp ${id}: ${maskedRefusal('args', String(index), why ?? 'no stored value')}`);
    const ref = stored.args_secrets?.[String(index)];
    if (ref) kept[String(index)] = ref;
    else clear[String(index)] = { prefix: spot.prefix, value: (stored.args?.[index] ?? '').slice(spot.prefix.length) };
  });
  return { file, kept, clear };
}

/**
 * Seals the credential arguments `clear` names into the vault: each becomes
 * `prefix` + `***` in the returned arguments. When the vault cannot take them,
 * they stay in clear, as variables do, and a warning names the server only.
 */
function sealArgs(
  id: string, args: string[], clear: Record<string, { prefix: string; value: string }>,
): { args: string[]; refs: Record<string, McpHeaderSecret> } {
  const out = [...args];
  const entries = Object.entries(clear);
  for (const [index, { prefix, value }] of entries) out[Number(index)] = prefix + value;
  if (!entries.length) return { args: out, refs: {} };
  const sealed = sealHeaders(id, Object.fromEntries(entries.map(([index, { value }]) => [index, value])), 'arg');
  if ('failure' in sealed) {
    warnHeadersKept(id, sealed.failure, 'arg');
    return { args: out, refs: {} };
  }
  const refs: Record<string, McpHeaderSecret> = {};
  for (const [index, ref] of Object.entries(sealed.refs)) {
    const prefix = clear[index]!.prefix;
    refs[index] = prefix ? { ...ref, prefix } : ref;
    out[Number(index)] = prefix + SECRET_MASK;
  }
  return { args: out, refs };
}

type VaultKind = 'header' | 'env' | 'arg';

/** `MCP_<ID>_<HEADER>` / `MCP_<ID>_ENV_<VAR>`: the vault names secrets like environment variables. */
function headerSecretName(id: string, header: string, kind: VaultKind = 'header'): string {
  const tag = kind === 'env' ? 'ENV_' : kind === 'arg' ? 'ARG_' : '';
  return `MCP_${`${id}_${tag}${header}`.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
}

/**
 * Seals each non-empty header value into the vault, as a secret with no grant
 * (no agent's environment receives it), and reads it back. On any failure the
 * secrets already created are deleted and the reason is returned — never the
 * value: the caller then keeps the headers in the file.
 */
function sealHeaders(id: string, headers: Record<string, string>, kind: VaultKind = 'header'): { refs: Record<string, McpHeaderSecret> } | { failure: string } {
  if (!vaultEnabled()) return { failure: 'the secrets vault is switched off' };
  const refs: Record<string, McpHeaderSecret> = {};
  try {
    for (const [header, typed] of Object.entries(headers)) {
      const what = kind === 'env' ? 'variable' : kind === 'arg' ? 'argument' : 'header';
      const value = kind === 'header' ? typed : portablePath(typed);
      const secret = createSecret({ name: headerSecretName(id, header, kind), value, note: `MCP server ${id}: ${what} ${header}` });
      refs[header] = { secret_id: secret.id, typed: true, ...(value !== typed ? { home: true as const } : {}) };
      if (readSecretValue(secret.id) !== value) return abandon(refs, 'the vault did not give the value back');
    }
    return { refs };
  } catch (err) {
    // The code, not the message: a keyring error may quote more than it should.
    return abandon(refs, err instanceof SecretStoreError ? `vault error: ${err.code}` : (err as Error).name);
  }
}

function deleteRefs(refs: Record<string, McpHeaderSecret>): void {
  for (const ref of Object.values(refs)) {
    try { deleteSecret(ref.secret_id); } catch { /* nothing names it: an orphan row at worst */ }
  }
}

function abandon(refs: Record<string, McpHeaderSecret>, failure: string): { failure: string } {
  deleteRefs(refs);
  return { failure };
}

// A read retries nothing, but a boot and each save do: one warning per server and process is enough.
const headersKeptWarned = new Set<string>();

function warnHeadersKept(id: string, why: string, kind: VaultKind = 'header'): void {
  if (headersKeptWarned.has(id)) return;
  headersKeptWarned.add(id);
  const what = kind === 'env' ? 'variables' : kind === 'arg' ? 'credential arguments' : 'headers';
  console.warn(`[timon] mcp ${id}: its ${what} stay in its file, the secrets vault could not take them (${why}); agents do not get this server until it can`);
}

/**
 * The headers to store, sealed into the vault when it can take them: `refs`
 * for the vault, `file` for what stays in the server's file — an empty value
 * (not a secret, and one the vault refuses), or every value when the vault is
 * off or locked, as the server was written before the vault held headers.
 */
function sealOrKeep(id: string, clear: Record<string, string>, kind: VaultKind): { refs: Record<string, McpHeaderSecret>; file: Record<string, string> } {
  const values = Object.fromEntries(Object.entries(clear).filter(([, value]) => value !== ''));
  if (!hasEntries(values)) return { refs: {}, file: clear };
  const sealed = sealHeaders(id, values, kind);
  if ('failure' in sealed) {
    warnHeadersKept(id, sealed.failure, kind);
    return { refs: {}, file: clear };
  }
  headersKeptWarned.delete(id);
  return { refs: sealed.refs, file: Object.fromEntries(Object.entries(clear).filter(([, value]) => value === '')) };
}

/**
 * Moves into the vault the headers (http) or variables (stdio) a server's file
 * still holds in clear (written before the vault held them, or while it was off
 * or locked). Run at every boot and whenever the vault module is switched on
 * again (`secrets-vault/index.ts`). Unlike
 * OAuth tokens, nothing is dropped: when the vault cannot take them — switched
 * off, its master key unreadable — the file is left as it is and a warning
 * names the server, never a value; the server stays out of the launches as it
 * already was. Idempotent, run at every boot.
 */
export function migrateMcpHeadersToVault(): { moved: string[]; kept: string[] } {
  const moved: string[] = [];
  const kept: string[] = [];
  if (!existsSync(MCP_DIR)) return { moved, kept };
  for (const f of readdirSync(MCP_DIR)) {
    if (!f.endsWith('.json')) continue;
    const id = f.slice(0, -'.json'.length);
    if (!ID_RE.test(id)) continue;
    let s = readFileRecord(id);
    // An OAuth client secret written while the vault was off, too (it is not a header: moved on its own).
    if (s && fileClientSecret(s) && vaultEnabled() && moveClientSecretToVault(s).moved) {
      s = readFileRecord(id);
      if (!moved.includes(id)) moved.push(id);
    }
    if (s && portableSealedPaths(s)) s = readFileRecord(id);
    const args = s ? sealFileArgs(s) : 'none';
    if (args === 'moved') {
      s = readFileRecord(id);
      if (!moved.includes(id)) moved.push(id);
    } else if (args === 'kept' && !kept.includes(id)) {
      kept.push(id);
    }
    if (!s || (s.transport.type !== 'http' && s.transport.type !== 'stdio')) continue;
    const kind: VaultKind = s.transport.type === 'stdio' ? 'env' : 'header';
    const clear = (s.transport.type === 'stdio' ? s.transport.env : s.transport.headers) ?? {};
    if (!Object.values(clear).some((value) => value !== '')) continue;
    const { refs, file } = sealOrKeep(id, clear, kind);
    if (!hasEntries(refs)) { if (!kept.includes(id)) kept.push(id); continue; }
    let next: McpStoredServer;
    if (s.transport.type === 'stdio') {
      const { env: _clear, ...rest } = s.transport;
      next = { ...s, transport: { ...rest, ...(hasEntries(file) ? { env: file } : {}), env_secrets: { ...rest.env_secrets, ...refs } } };
    } else {
      const { headers: _clear, ...rest } = s.transport;
      next = { ...s, transport: { ...rest, ...(hasEntries(file) ? { headers: file } : {}), header_secrets: { ...rest.header_secrets, ...refs } } };
    }
    try {
      writeFileRecord(next);
    } catch (err) {
      deleteRefs(refs);
      warnHeadersKept(id, (err as Error).name, kind);
      kept.push(id);
      continue;
    }
    forgetUnreferencedKeys(id, s, next);
    if (!moved.includes(id)) moved.push(id);
  }
  return { moved, kept };
}

/**
 * Seals the credential arguments a stdio server's file still holds in clear
 * (written before the vault held them, or while it was off or locked).
 */
function sealFileArgs(s: McpStoredServer): 'moved' | 'kept' | 'none' {
  if (s.transport.type !== 'stdio' || !s.transport.args?.length) return 'none';
  const t = s.transport;
  const sealedAt = sealedArgIndexes(t);
  const list = t.args ?? [];
  const clear: Record<string, { prefix: string; value: string }> = {};
  list.forEach((arg, index) => {
    if (sealedAt.has(index)) return;
    const spot = secretArgSpot(list, index);
    const value = spot ? arg.slice(spot.prefix.length) : '';
    if (spot && value !== SECRET_MASK) clear[String(index)] = { prefix: spot.prefix, value };
  });
  if (!hasEntries(clear)) return 'none';
  const { args, refs } = sealArgs(s.id, list, clear);
  if (!hasEntries(refs)) return 'kept';
  try {
    writeFileRecord({ ...s, transport: { ...t, args, args_secrets: { ...t.args_secrets, ...refs } } });
  } catch (err) {
    deleteRefs(refs);
    warnHeadersKept(s.id, (err as Error).name, 'arg');
    return 'kept';
  }
  return 'moved';
}

/**
 * Variables sealed before the vault wrote a path under the home as `~/…`
 * (TODO #1181): rewritten so that the next `timon export` carries them to
 * another home. The file takes the flag first: a run cut between the two
 * leaves an absolute value under a flag that expanding leaves as it is.
 * `true` when the file changed. Names no value, logs nothing.
 */
function portableSealedPaths(s: McpStoredServer): boolean {
  if (s.transport.type !== 'stdio' || !vaultEnabled()) return false;
  const pending: Array<{ key: string; ref: McpHeaderSecret; portable: string }> = [];
  for (const [key, ref] of Object.entries(s.transport.env_secrets ?? {})) {
    if (ref.home) continue;
    let value: string;
    try { value = readSecretValue(ref.secret_id); } catch { continue; }
    const portable = portablePath(value);
    if (portable !== value) pending.push({ key, ref, portable });
  }
  if (!pending.length) return false;
  const refs = { ...s.transport.env_secrets };
  for (const { key, ref } of pending) refs[key] = { ...ref, home: true };
  try {
    writeFileRecord({ ...s, transport: { ...s.transport, env_secrets: refs } });
  } catch {
    return false;
  }
  for (const { ref, portable } of pending) {
    try { updateSecret(ref.secret_id, { value: portable }); } catch { /* the flag leaves the absolute value as it is */ }
  }
  return true;
}

function headerSecretIds(s: McpStoredServer | null): string[] {
  if (s?.transport.type === 'http') return Object.values(s.transport.header_secrets ?? {}).map((ref) => ref.secret_id);
  if (s?.transport.type === 'stdio') {
    return [...Object.values(s.transport.env_secrets ?? {}), ...Object.values(s.transport.args_secrets ?? {})].map((ref) => ref.secret_id);
  }
  return [];
}

/**
 * Deletes from the vault the keys `before` named and `after` no longer does
 * (`after` null: the server is gone). A vault-held key belongs to its server:
 * left behind, it would be a credential nobody can see the use of.
 */
function forgetUnreferencedKeys(id: string, before: McpStoredServer | null, after: McpStoredServer | null): void {
  const still = new Set(headerSecretIds(after));
  for (const secretId of headerSecretIds(before)) {
    if (still.has(secretId)) continue;
    try {
      deleteSecret(secretId);
    } catch (err) {
      console.warn(`[timon] mcp ${id}: its key ${secretId} could not be removed from the vault: ${(err as Error).message}`);
    }
  }
}

function withoutHeaderSecrets(transport: McpStoredStdioConfig | McpStoredHttpConfig): McpStdioConfig | McpStoredHttpConfig {
  if (transport.type === 'stdio') {
    if (!('env_secrets' in transport) && !('args_secrets' in transport)) return transport;
    const { env_secrets: _dropped, args_secrets: _droppedArgs, ...rest } = transport;
    return rest;
  }
  if (!('header_secrets' in transport) && !('google' in transport)) return transport;
  const { header_secrets: _dropped, google: _account, ...rest } = transport;
  return rest;
}

/**
 * Deletes the stubs of the servers Timon injects, which earlier versions
 * auto-discovered from the harness's `init`. Returns the ids removed.
 * Idempotent: only an external-transport entry is touched — a server the user
 * added under such a name is a stdio/http one, and stays.
 */
export function purgeInjectedMcpStubs(): string[] {
  if (!existsSync(MCP_DIR)) return [];
  const removed: string[] = [];
  for (const f of readdirSync(MCP_DIR)) {
    if (!f.endsWith('.json')) continue;
    const id = f.slice(0, -'.json'.length);
    if (!ID_RE.test(id)) continue;
    const s = readRaw(id);
    if (!s || !isInjectedStub(s)) continue;
    rmSync(fpath(id));
    removed.push(id);
  }
  return removed;
}

/**
 * Relabels the stubs earlier versions flagged `claude_ai` although claude had
 * them from the user's local configuration. Returns the ids relabelled.
 * Idempotent; a description the user edited is kept.
 */
export function relabelLocalClaudeStubs(): string[] {
  if (!existsSync(MCP_DIR)) return [];
  const relabelled: string[] = [];
  for (const f of readdirSync(MCP_DIR)) {
    if (!f.endsWith('.json')) continue;
    const id = f.slice(0, -'.json'.length);
    if (!ID_RE.test(id)) continue;
    const s = readRaw(id);
    if (!s || s.source !== 'claude_ai' || s.transport.type !== 'external') continue;
    if (isClaudeAiConnectorKey(s.transport.claude_key)) continue;
    const description = s.description === DISCOVERED_DESCRIPTION.claude_ai
      ? DISCOVERED_DESCRIPTION.claude_cli
      : s.description;
    writeRaw({ ...s, source: 'claude_cli', description });
    relabelled.push(id);
  }
  return relabelled;
}

/**
 * Holds to public addresses every `http` server a mission or a plugin declared
 * before the rule existed (TODO #530): it carries `created_by` but no
 * `public_only` at all, and cannot be told from one a holder of
 * agents:privileged-config wrote — whose writes now say `false`. The safe
 * reading wins: it is judged again at each launch and goes through the pinned
 * proxy; one that points at this host or the LAN is left out until a human
 * saves it again from the MCP servers page, which lifts the mark. Returns the
 * ids held. Idempotent: every write since sets the field, so it runs at every boot.
 */
export function holdLegacyMissionServersToPublic(): string[] {
  if (!existsSync(MCP_DIR)) return [];
  const held: string[] = [];
  for (const f of readdirSync(MCP_DIR)) {
    if (!f.endsWith('.json')) continue;
    const id = f.slice(0, -'.json'.length);
    if (!ID_RE.test(id)) continue;
    const s = readRaw(id);
    if (!s || s.transport.type !== 'http' || !s.created_by || s.public_only !== undefined) continue;
    writeRaw({ ...s, public_only: true });
    held.push(id);
  }
  return held;
}

export function deleteMcp(id: string): boolean {
  validId(id);
  const p = fpath(id);
  if (!existsSync(p)) return false;
  const s = readRaw(id);
  rmSync(p);
  forgetUnreferencedKeys(id, s, null);
  forgetMcpOAuthTokens(id);
  forgetOAuthFlows(id);
  announceGlobalChange(s, null);
  return true;
}

/** A write refused because the server belongs to the Google connector, which alone declares and removes it. */
export class McpManagedServerError extends Error {
  constructor(readonly id: string) {
    super(`MCP server ${id} is managed by the Google connector: change or remove the Google account from its page instead`);
    this.name = 'McpManagedServerError';
  }
}

/** The account and service a server is bound to, when the Google connector declared it. */
function googleBindingOf(s: McpStoredServer): GoogleMcpBinding | null {
  if (s.transport.type !== 'http' || !s.transport.google) return null;
  const { account, service } = s.transport.google;
  if (typeof account !== 'string' || !account || !isGoogleMcpService(service)) return null;
  return { account, service };
}

/** Whether a server belongs to the Google connector: only a person, through its page, decides who gets it. */
export function isGoogleMcpServer(id: string): boolean {
  if (!ID_RE.test(id)) return false;
  const s = readRaw(id);
  return s !== null && s.transport.type === 'http' && s.transport.google !== undefined;
}

/**
 * The disallowed-tool rules (`mcp__<server>__<tool>`) that hide, from a mission
 * launched with the servers `ids`, the Google tools no granted scope serves.
 * A Google server is keyed by its id in a CLI's configuration (its name, with
 * the account's email, is never a valid key). Empty while the connector is off:
 * its servers are then left out of the launch anyway.
 */
export function googleHiddenToolRules(ids: readonly string[]): string[] {
  const credentials = googleMcpCredentials();
  if (!credentials?.hiddenTools) return [];
  const out: string[] = [];
  for (const id of ids) {
    if (!ID_RE.test(id)) continue;
    const s = readRaw(id);
    const binding = s ? googleBindingOf(s) : null;
    if (!binding) continue;
    for (const tool of credentials.hiddenTools(binding, s?.tools_seen)) out.push(`mcp__${id}__${tool}`);
  }
  return out;
}

/** Every server the Google connector declared, with its binding. */
export function listGoogleMcpServers(): Array<{ id: string; binding: GoogleMcpBinding }> {
  if (!existsSync(MCP_DIR)) return [];
  const out: Array<{ id: string; binding: GoogleMcpBinding }> = [];
  for (const f of readdirSync(MCP_DIR)) {
    if (!f.endsWith('.json')) continue;
    const id = f.slice(0, -'.json'.length);
    if (!ID_RE.test(id)) continue;
    const s = readRaw(id);
    const binding = s ? googleBindingOf(s) : null;
    if (binding) out.push({ id, binding });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Declares (or renames) the server of one account's service at Google's
 * endpoint. Keeps what the server learnt (tools cache, status) when it is
 * already this binding's. Refuses to take over a server someone else
 * declared under the same id: `false`, nothing written.
 */
export function putGoogleMcpServer(input: { id: string; name: string; description: string; binding: GoogleMcpBinding }): boolean {
  validId(input.id);
  if (!isGoogleMcpService(input.binding.service)) throw new Error(`unknown Google service: ${String(input.binding.service)}`);
  const existing = readRaw(input.id);
  const before = existing ? googleBindingOf(existing) : null;
  if (existing && !before) return false;
  const url = googleMcpUrl(input.binding.service);
  const same = before?.account === input.binding.account && before.service === input.binding.service
    && existing?.transport.type === 'http' && existing.transport.url === url;
  const next: McpStoredServer = {
    id: input.id,
    name: input.name,
    description: input.description,
    transport: { type: 'http', url, google: { account: input.binding.account, service: input.binding.service } },
    source: 'timon',
    ...(same && existing ? {
      last_status: existing.last_status,
      last_seen_at: existing.last_seen_at,
      tools_cache: existing.tools_cache,
      tools_cached_at: existing.tools_cached_at,
      ...(existing.tools_cache_by_variant ? { tools_cache_by_variant: existing.tools_cache_by_variant } : {}),
      ...(existing.tools_seen ? { tools_seen: existing.tools_seen } : {}),
    } : {}),
  };
  if (same && existing && existing.name === next.name && existing.description === next.description) return true;
  writeFileRecord(next);
  return true;
}

/**
 * The headers `header_secrets` names, read from the vault; `null` when one
 * cannot be (vault switched off, locked, secret deleted): the server is then
 * left out of the launch, and the relay answers it as not connected, rather
 * than sending it without its key.
 */
function vaultHeaders(id: string, transport: McpStoredHttpConfig): Record<string, string> | null {
  const entries = Object.entries(transport.header_secrets ?? {});
  if (!entries.length) return {};
  if (!vaultEnabled()) {
    console.warn(`[timon] mcp ${id} unavailable: its key is in the vault, which is switched off`);
    return null;
  }
  const out: Record<string, string> = {};
  for (const [header, ref] of entries) {
    try {
      out[header] = (ref.prefix ?? '') + readSecretValue(ref.secret_id);
    } catch (err) {
      console.warn(`[timon] mcp ${id} unavailable: its key for ${header} cannot be read (${(err as Error).message})`);
      return null;
    }
  }
  return out;
}

/**
 * A stdio server's variables: the file's, then the ones `env_secrets` names,
 * read from the vault; `null` when one cannot be read — the server is then
 * left out rather than started without its variable.
 */
function stdioEnv(id: string, transport: McpStoredStdioConfig): Record<string, string> | null {
  const fromVault = vaultHeaders(id, { type: 'http', url: '', header_secrets: transport.env_secrets });
  if (!fromVault) return null;
  for (const [key, ref] of Object.entries(transport.env_secrets ?? {})) {
    if (ref.home && fromVault[key] !== undefined) fromVault[key] = expandPath(fromVault[key]);
  }
  return { ...(transport.env ?? {}), ...fromVault };
}

/**
 * A stdio server's arguments, each credential read from the vault; `null` when
 * one cannot be (vault off, locked, secret deleted, file edited by hand), the
 * server then left out rather than started without its key.
 */
function stdioArgs(id: string, transport: McpStoredStdioConfig): string[] | null {
  const args = [...(transport.args ?? [])];
  const entries = Object.entries(transport.args_secrets ?? {});
  if (!entries.length) return args;
  if (!vaultEnabled()) {
    console.warn(`[timon] mcp ${id} unavailable: a credential argument is in the vault, which is switched off`);
    return null;
  }
  for (const [index, ref] of entries) {
    const at = Number(index);
    const prefix = ref.prefix ?? '';
    if (!Number.isInteger(at) || args[at] !== prefix + SECRET_MASK) {
      console.warn(`[timon] mcp ${id} unavailable: its argument ${index} no longer matches the credential the vault holds`);
      return null;
    }
    try {
      const value = readSecretValue(ref.secret_id);
      args[at] = prefix + (ref.home ? expandPath(value) : value);
    } catch (err) {
      console.warn(`[timon] mcp ${id} unavailable: its argument ${index} cannot be read from the vault (${(err as Error).name})`);
      return null;
    }
  }
  return args;
}

/**
 * Persist OAuth state for an MCP server. Used by the /oauth/* routes.
 * Returns the updated server, or null if it doesn't exist or isn't http.
 * `oauth.tokens` go to the vault (`writeRaw`); without them, the stored ones
 * are kept. Throws `McpOAuthVaultUnavailableError` when tokens arrive and the vault is off.
 */
export function setMcpOAuth(
  id: string,
  oauth: NonNullable<McpHttpConfig['oauth']> & { tokens?: McpOAuthGrant },
  expectedUrl?: string,
): McpServer | null {
  validId(id);
  const s = readRaw(id);
  if (!s || s.transport.type !== 'http' || googleBindingOf(s)) return null;
  if (expectedUrl !== undefined && s.transport.url !== expectedUrl) return null;
  const next: McpServer = {
    ...s,
    transport: { ...s.transport, oauth },
    last_status: oauth.tokens || readMcpOAuthTokens(id, s.transport.url) ? 'connected' : 'needs-auth',
    last_seen_at: Date.now(),
  };
  writeRaw(next);
  return next;
}

type RefreshFailure = 'oauth_refresh_unavailable' | 'oauth_refresh_failed';

async function refreshGrant(s: McpServer, tokens: McpOAuthGrant): Promise<RefreshFailure | undefined> {
  if (s.transport.type !== 'http' || !s.transport.oauth || !tokens.refresh_token) return 'oauth_refresh_unavailable';
  const { metadata } = s.transport.oauth;
  const client = mcpOAuthClient(s) ?? s.transport.oauth.client;
  try {
    const { resource } = tokens;
    const next = await refreshTokens({ ...metadata, resource }, client, tokens.refresh_token);
    // Only the grant we started with can be rotated. The user may have
    // edited, removed or reauthorized the server while the request was out.
    const current = readRaw(s.id);
    if (current?.transport.type !== 'http' || current.transport.url !== s.transport.url
      || current.transport.oauth?.client.client_id !== client.client_id
      || current.transport.oauth.metadata.token_endpoint !== metadata.token_endpoint) return;
    const grant = oauthTokensOf(current);
    if (grant?.access_token !== tokens.access_token || grant.refresh_token !== tokens.refresh_token
      || grant.resource !== resource) return;
    storeMcpOAuthTokens(s.id, s.transport.url, { ...next, resource });
  } catch (err) {
    // Opaque on purpose: a parse error quotes the provider's body, a network error its url.
    const why = err instanceof OAuthRefreshError ? `HTTP ${err.status}` : (err as Error).name;
    console.warn(`[timon] refresh failed for mcp ${s.id} (${why})`);
    return 'oauth_refresh_failed';
  }
}

// One refresh at a time per server: a provider that rotates its refresh token
// invalidates the second of two concurrent refreshes, and with it the connection.
const refreshing = new Map<string, Promise<RefreshFailure | undefined>>();

async function refreshOnce(s: McpServer, tokens: McpOAuthGrant): Promise<RefreshFailure | undefined> {
  const running = refreshing.get(s.id);
  if (running) return running;
  const next = refreshGrant(s, tokens).finally(() => refreshing.delete(s.id));
  refreshing.set(s.id, next);
  return next;
}

async function launchHostRefusal(url: string): Promise<string | null> {
  let hostname: string;
  try {
    hostname = new URL(url).hostname;
  } catch {
    return 'invalid url';
  }
  return mcpHostAddressRefusal(hostname);
}

/** The proxy serves a launch only while its server is still declared at that origin. */
function sameHttpOrigin(id: string, origin: string): boolean {
  const s = readRaw(id);
  if (!s || s.transport.type !== 'http') return false;
  try {
    return new URL(s.transport.url).origin === origin;
  } catch {
    return false;
  }
}

function hasEntries(record: Record<string, unknown> | undefined): boolean {
  return record !== undefined && Object.keys(record).length > 0;
}

/**
 * Whether a server reaches its CLI only through the daemon's relay: it carries
 * a credential — an OAuth connection, headers of its own, or headers whose
 * value the vault holds — which must not be written into the CLI's
 * configuration, in the mission's scratch folder.
 */
function relayedServer(s: McpStoredServer): s is McpStoredServer & { transport: McpStoredHttpConfig } {
  if (s.transport.type !== 'http') return false;
  return Boolean(s.transport.oauth) || Boolean(s.transport.google)
    || hasEntries(s.transport.headers) || hasEntries(s.transport.header_secrets);
}

/**
 * A stdio server the daemon runs itself and the CLI reaches through the relay
 * (`mcp-stdio-bridge.ts`): one with environment variables, which must not be
 * written into the CLI's configuration. Without any, there is nothing to hide
 * and the CLI starts it as before.
 */
export function bridgedStdioServer(s: McpStoredServer): s is McpStoredServer & { transport: McpStoredStdioConfig } {
  return s.transport.type === 'stdio' && (hasEntries(s.transport.env) || hasEntries(s.transport.env_secrets)
    || hasEntries(s.transport.args_secrets) || hasSecretArgs(s.transport.args));
}

/**
 * What a bridged stdio server's relay route derives from, in place of an url:
 * its command and arguments — another command is another route, and the
 * old one leads nowhere.
 */
export function stdioRelayTarget(transport: Pick<McpStoredStdioConfig, 'command' | 'args' | 'args_secrets'>): string {
  // Masked: a credential argument never reaches a route, and a new key keeps the route, as a new variable does.
  return `stdio:${JSON.stringify([transport.command, ...publicArgs(transport)])}`;
}

/** A route of a plugin's own (`McpPluginConfig`). */
export function pluginRouteServer(s: McpStoredServer): s is McpStoredServer & { transport: McpPluginConfig } {
  return s.transport.type === 'plugin';
}

/**
 * What a plugin route's relay route derives from, in place of an url: the
 * plugin and the path. Another plugin or another path is another route, and
 * the old one leads nowhere.
 */
export function pluginRelayTarget(transport: Pick<McpPluginConfig, 'plugin_id' | 'path'>): string {
  return `plugin:${JSON.stringify([transport.plugin_id, transport.path])}`;
}

/** Path of a plugin MCP route: under the plugin's prefix, no traversal, no query, no fragment, no encoding. */
const PLUGIN_ROUTE_PATH_RE = /^(?:\/[A-Za-z0-9._~-]+)+\/?$/;
export const PLUGIN_ROUTE_PATH_MAX = 200;

/** Why `path` cannot be a plugin MCP route; `null` when it can. */
export function pluginRoutePathRefusal(path: unknown): string | null {
  if (typeof path !== 'string' || !path) return 'path is required';
  if (path.length > PLUGIN_ROUTE_PATH_MAX) return `path is longer than ${PLUGIN_ROUTE_PATH_MAX} characters`;
  if (!PLUGIN_ROUTE_PATH_RE.test(path)) {
    return 'path must start with / and hold only letters, digits and . _ ~ - between single slashes (no query, fragment or encoded character)';
  }
  if (path.split('/').some((segment) => segment === '.' || segment === '..')) return 'path must not contain . or .. segments';
  return null;
}

export type UpsertPluginRouteMcpInput = {
  id: string;
  name?: string;
  description?: string;
  /** The declaring plugin, from its context: never from what it sends. */
  pluginId: string;
  path: string;
  createdBy?: McpServer['created_by'];
};

/**
 * Declares (or changes) a route of `pluginId`'s own as an MCP server. Only the
 * plugin facade calls this, with the id of the plugin that calls it: neither a
 * person nor a mission writes this transport (`upsertMcp` refuses it).
 */
export function upsertPluginRouteMcp(input: UpsertPluginRouteMcpInput): McpStoredServer {
  validId(input.id);
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(input.pluginId)) throw new Error('invalid plugin id');
  const refusal = pluginRoutePathRefusal(input.path);
  if (refusal) throw new Error(refusal);
  const existing = readRaw(input.id);
  // A Google account's server is the Google connector's alone, whoever asks.
  if (existing && googleBindingOf(existing)) throw new McpManagedServerError(input.id);
  const merged: McpStoredServer = {
    id: input.id,
    name: input.name ?? input.id,
    description: input.description,
    transport: { type: 'plugin', plugin_id: input.pluginId, path: input.path },
    last_status: existing?.last_status,
    last_seen_at: existing?.last_seen_at,
    tools_cache: existing?.tools_cache,
    tools_cached_at: existing?.tools_cached_at,
    source: 'timon',
    ...(input.createdBy ? { created_by: input.createdBy } : {}),
    // A person's choice survives the plugin declaring its route again.
    ...(existing?.scope === 'all' ? { scope: 'all' as const } : {}),
  };
  writeRaw(merged);
  // What the former transport kept in the vault (headers, variables, tokens) has no use left.
  forgetUnreferencedKeys(input.id, existing, merged);
  if (existing?.transport.type === 'http' && existing.transport.oauth) forgetMcpOAuthTokens(input.id);
  announceGlobalChange(existing, merged);
  return merged;
}

/** The plugin and path a `plugin` server leads to; `null` once it is gone or no longer one. */
export function mcpPluginRoute(id: string): { pluginId: string; path: string } | null {
  if (!ID_RE.test(id)) return null;
  const s = readRaw(id);
  return s && pluginRouteServer(s) ? { pluginId: s.transport.plugin_id, path: s.transport.path } : null;
}

/** What a launch hands a CLI for a server that carries a credential (`mcp-relay.ts`). */
export type McpRelayMinter = (server: { id: string; url: string }) => { url: string; headers: Record<string, string> } | null;

/**
 * Starts the daemon's bridge of a stdio server for the mission being launched
 * and returns what the CLI is handed, or `null` when it could not start: the
 * server is then left out, never written with its variables.
 */
export type McpStdioBridgeStarter = (server: { id: string; target: string }) => Promise<{ url: string; headers: Record<string, string> } | null>;

/**
 * The servers `ids` name, ready to be written for a CLI: external connectors
 * skipped (they are loaded by claude itself) and a server that carries a
 * credential — OAuth, stored headers, vault-held headers — replaced by the
 * daemon's relay (`relay`), so that neither its bearer nor its headers reach
 * the CLI's configuration. Without `relay` — no mission to bind the relay token
 * to — or without a relay key (vault off), such a server is left out. The
 * CLI-specific text is `backends/mcp-serialize.ts`, which a provider plugin shares.
 */
export async function resolveLaunchServers(
  ids: string[], relay?: McpRelayMinter, bridge?: McpStdioBridgeStarter,
): Promise<McpLaunchServer[]> {
  const out: McpLaunchServer[] = [];
  for (const id of ids) {
    const s = readRaw(id);
    if (!s) continue;
    // External MCPs are loaded by claude itself — we don't inline them into
    // any CLI's configuration (they would not know what to do with type:'external').
    if (s.transport.type === 'external') continue;
    // The record the write was judged on may have been changed since: a name
    // that now points at this host or the LAN is not handed to the CLI.
    if (s.public_only && s.transport.type === 'http') {
      const refusal = await launchHostRefusal(s.transport.url);
      if (refusal) {
        console.warn(`[timon] mcp ${id} left out of the launch: ${refusal}`);
        continue;
      }
    }
    const name = s.name && /^[A-Za-z0-9_-]+$/.test(s.name) ? s.name : id;
    if (s.transport.type === 'http' && s.transport.google) {
      const binding = googleBindingOf(s);
      const credentials = googleMcpCredentials();
      // An account disconnected, a service Google did not grant, the connector
      // switched off: the agent gets no server that could only fail.
      if (!binding || s.transport.url !== googleMcpUrl(binding.service) || !credentials?.launchable(binding)) continue;
      if (!relay) {
        console.warn(`[timon] mcp ${id} left out of the launch: a Google server goes through the relay, and this launch has no mission to bind it to`);
        continue;
      }
      const target = relay({ id, url: s.transport.url });
      if (!target) {
        console.warn(`[timon] mcp ${id} left out of the launch: the MCP relay is unavailable (secrets vault off)`);
        continue;
      }
      out.push({ type: 'http', name, ...target });
      continue;
    }
    if (pluginRouteServer(s)) {
      // A plugin disabled or removed serves nothing: the CLI would only get a dead server.
      if (!pluginServesRoutes(s.transport.plugin_id)) {
        console.warn(`[timon] mcp ${id} left out of the launch: plugin ${s.transport.plugin_id} is not loaded`);
        continue;
      }
      // Only the relay knows the mission a call comes from: a plugin route is never handed out otherwise.
      if (!relay) {
        console.warn(`[timon] mcp ${id} left out of the launch: a plugin route goes through the relay, and this launch has no mission to bind it to`);
        continue;
      }
      const target = relay({ id, url: pluginRelayTarget(s.transport) });
      if (!target) {
        console.warn(`[timon] mcp ${id} left out of the launch: the MCP relay is unavailable (secrets vault off)`);
        continue;
      }
      out.push({ type: 'http', name, ...target });
      continue;
    }
    if (relayedServer(s)) {
      // A key the vault cannot give now would only reach the CLI as a dead server.
      if (!vaultHeaders(id, s.transport)) continue;
      // The relay adds the bearer and the headers itself, refreshing an OAuth
      // token when it is due, and pins a `public_only` server's address at
      // every request: the CLI gets none of them.
      if (!relay) {
        console.warn(`[timon] mcp ${id} left out of the launch: a server with credentials goes through the relay, and this launch has no mission to bind it to`);
        continue;
      }
      const target = relay({ id, url: s.transport.url });
      if (!target) {
        console.warn(`[timon] mcp ${id} left out of the launch: the MCP relay is unavailable (secrets vault off)`);
        continue;
      }
      out.push({ type: 'http', name, ...target });
      continue;
    }
    if (bridgedStdioServer(s) && bridge) {
      // The daemon runs it; the CLI gets the relay, never the variables.
      const target = await bridge({ id, target: stdioRelayTarget(s.transport) });
      if (target) out.push({ type: 'http', name, ...target });
      continue;
    }
    if (s.transport.type === 'stdio') {
      // The bridge switched off (`TIMON_MCP_STDIO_BRIDGE`): the variables are written as before.
      const env = stdioEnv(id, s.transport);
      const args = stdioArgs(id, s.transport);
      if (!env || !args) continue;
      out.push({
        type: 'stdio',
        name,
        command: s.transport.command,
        args,
        env,
      });
    } else if (s.transport.type === 'http') {
      if (s.public_only) {
        // The check above proves nothing to a CLI that resolves the name again
        // later: it talks to a loopback proxy that connects to the address it
        // judged, at every request (TODO #577).
        const origin = new URL(s.transport.url).origin;
        const pinned = await pinnedLaunchTarget(id, s.transport.url, () => sameHttpOrigin(id, origin));
        out.push({ type: 'http', name, url: pinned.url, headers: { ...pinned.headers } });
      } else {
        out.push({ type: 'http', name, url: s.transport.url, headers: {} });
      }
    }
  }
  return out;
}

/** The relayed server a relay route leads to: `null` once deleted, moved to another url or route, or no longer relayed. */
export function mcpRelayServerForRoute(route: string): string | null {
  if (!existsSync(MCP_DIR)) return null;
  for (const f of readdirSync(MCP_DIR)) {
    if (!f.endsWith('.json')) continue;
    const id = f.slice(0, -'.json'.length);
    if (!ID_RE.test(id)) continue;
    const s = readRaw(id);
    if (!s) continue;
    if (relayedServer(s) && mcpRelayRoute(id, s.transport.url) === route) return id;
    if (bridgedStdioServer(s) && mcpRelayRoute(id, stdioRelayTarget(s.transport)) === route) return id;
    if (pluginRouteServer(s) && mcpRelayRoute(id, pluginRelayTarget(s.transport)) === route) return id;
  }
  return null;
}

/** What the daemon's bridge runs for a stdio server; `null` once it is gone or no longer bridged. */
export type McpStdioLaunch = { command: string; args: string[]; env: Record<string, string>; target: string };

export function mcpStdioBridgeLaunch(id: string): McpStdioLaunch | null {
  validId(id);
  const s = readRaw(id);
  if (!s || !bridgedStdioServer(s)) return null;
  const env = stdioEnv(id, s.transport);
  const args = stdioArgs(id, s.transport);
  if (!env || !args) return null;
  return {
    command: s.transport.command,
    args,
    env,
    target: stdioRelayTarget(s.transport),
  };
}

/** Whether a relay route leads to a bridged stdio server (rather than an http upstream). */
export function isBridgedStdioMcp(id: string): boolean {
  if (!ID_RE.test(id)) return false;
  const s = readRaw(id);
  return s !== null && bridgedStdioServer(s);
}

/** Where the relay sends a request for a server, with what. Never leaves the daemon. */
export type McpRelayUpstream = {
  url: string;
  /** The stored headers, the vault-held ones and, for an OAuth server, the current bearer. */
  headers: Record<string, string>;
  /** Held to public addresses (`McpServer.public_only`): the relay pins every hop. */
  publicOnly: boolean;
  /** Called when the server still answers 401 to a fresh credential. */
  onUnauthorized?: () => void;
};

/** Only local reasons may reach the caller. A publisher's response can contain secrets. */
type RelayFailure = RefreshFailure | 'oauth_vault_unavailable' | 'oauth_credentials_unavailable'
  | 'vault_headers_unavailable' | 'upstream_unauthorized';
export type McpRelayRefusal = { refusal: string; reason?: never } | { reason: RelayFailure; refusal?: never };

/**
 * The upstream of a relayed server, read at every request — a server deleted,
 * moved or no longer relayed is unavailable.
 * `rejected` is the `Authorization` the server just answered 401 to: an OAuth
 * token is then refreshed once, unless another request already did.
 */
export async function mcpRelayUpstream(
  id: string, rejected?: string, caller?: GoogleMcpCaller, route?: string,
): Promise<McpRelayUpstream | McpRelayRefusal | null> {
  validId(id);
  // A refresh in flight is waited for: it may be the one that settles this request.
  await refreshing.get(id)?.catch(() => undefined);
  const s = readRaw(id);
  if (!s || !relayedServer(s)) return null;
  // The endpoint may have changed while waiting for a refresh or a 401.
  if (route !== undefined && mcpRelayRoute(id, s.transport.url) !== route) return null;
  if (s.transport.type === 'http' && s.transport.google) return googleUpstream(s, rejected, caller);
  const tokens = oauthTokensOf(s);
  const before = relayCredentials(s, tokens);
  if (!('headers' in before)) return before;
  if (!tokens || !before.oauth) return rejected === undefined ? before : null;
  if (rejected !== undefined && before.headers.Authorization !== rejected) return before;
  // Refresh a little early, but a failed proactive refresh need not prevent
  // a still usable access token from reaching the server.
  const fresh = tokens.expires_at && tokens.expires_at > Date.now() + 30_000;
  if (rejected === undefined && (!tokens.refresh_token || fresh)) return before;
  const failure = await refreshOnce(s, tokens);
  const latest = readRaw(id);
  if (!latest || !relayedServer(latest) || latest.transport.url !== s.transport.url || !latest.transport.oauth) return null;
  const after = relayCredentials(latest, oauthTokensOf(latest));
  if (rejected === undefined || !('headers' in after)) return after;
  if (!after.oauth || after.headers.Authorization === rejected) return { reason: failure ?? 'upstream_unauthorized' };
  return after;
}

function relayCredentials(
  server: McpStoredServer & { transport: McpStoredHttpConfig }, tokens: OAuthTokens | undefined,
): (McpRelayUpstream & { oauth: boolean }) | McpRelayRefusal {
  const fromVault = vaultHeaders(server.id, server.transport);
  if (!fromVault) return { reason: 'vault_headers_unavailable' };
  const headers = { ...server.transport.headers, ...fromVault };
  if (server.transport.oauth && !tokens) {
    return { reason: mcpOAuthVaultAvailable() ? 'oauth_credentials_unavailable' : 'oauth_vault_unavailable' };
  }
  const oauth = !!tokens && !Object.keys(headers).some(name => name.toLowerCase() === 'authorization');
  if (oauth) {
    // Some MCP servers only accept this spelling even when they issued "bearer".
    const scheme = tokens.token_type || 'Bearer';
    headers.Authorization = `${/^bearer$/i.test(scheme) ? 'Bearer' : scheme} ${tokens.access_token}`;
  }
  return { url: server.transport.url, headers, publicOnly: server.public_only === true, oauth };
}

/**
 * A Google server: the account's bearer from the connector, toward Google's
 * endpoint for the service and the variant the connector chose for this
 * mission. The url comes from the core, never from the file nor the
 * connector: a bearer for an account reaches Google only.
 */
async function googleUpstream(
  s: McpStoredServer, rejected: string | undefined, caller: GoogleMcpCaller | undefined,
): Promise<McpRelayUpstream | McpRelayRefusal | null> {
  const binding = googleBindingOf(s);
  if (!binding || s.transport.type !== 'http' || s.transport.url !== googleMcpUrl(binding.service) || !caller) return null;
  const credentials = googleMcpCredentials();
  if (!credentials) {
    return { refusal: `MCP server ${s.id} comes from the Google connector, which is switched off: turn the module back on in Timon to use it.` };
  }
  const grant = await credentials.upstream(binding, caller, rejected);
  if ('refusal' in grant) return grant;
  return {
    url: googleMcpUrl(binding.service, grant.variant),
    headers: { Authorization: grant.authorization },
    publicOnly: googleMcpPublicOnly(),
    ...(grant.onUnauthorized ? { onUnauthorized: grant.onUnauthorized } : {}),
  };
}

/**
 * Build the `.mcp.json` blob claude expects, restricted to the given server
 * ids. Returns the JSON string ready to pass via --mcp-config <string>.
 * Returns null if no valid servers resolved.
 *
 * Async because we may refresh OAuth tokens inline when they're stale.
 */
export async function buildMcpConfig(ids: string[]): Promise<string | null> {
  if (!ids.length) return null;
  return serializeMcpJson(await resolveLaunchServers(ids));
}

/**
 * Build the `[mcp_servers.*]` blocks for a Codex `config.toml`, restricted to
 * the given server ids (stdio: command/args/env, http: url/http_headers).
 * External (claude.ai) MCPs are skipped — they don't apply to Codex.
 */
export async function buildCodexMcpToml(ids: string[]): Promise<string | null> {
  if (!ids.length) return null;
  return serializeCodexMcpToml(await resolveLaunchServers(ids));
}

/** The same for a grok `config.toml` (cf. `serializeGrokMcpToml`). */
export async function buildGrokMcpToml(ids: string[]): Promise<string | null> {
  if (!ids.length) return null;
  return serializeGrokMcpToml(await resolveLaunchServers(ids));
}

/**
 * Walk a system:init payload from claude and update each known MCP's tools
 * cache + connection status. Tool names are of the form mcp__<server>__<tool>
 * where <server> is the original key from .mcp.json with non-alnum chars
 * replaced by underscores. We match by trying both the server name and the id.
 */
export function refreshToolsCacheFromInit(initPayload: unknown, missionId?: string): void {
  if (!initPayload || typeof initPayload !== 'object') return;
  const p = initPayload as Record<string, unknown>;
  const tools = Array.isArray(p.tools) ? (p.tools as unknown[]) : [];
  const serversStatus = Array.isArray(p.mcp_servers)
    ? (p.mcp_servers as Array<{ name?: string; status?: string }>)
    : [];

  // Index TIMON-managed entries by the claude key they'd surface as.
  type Indexed = { id: string; raw: McpStoredServer; claudeKey: string };
  const timonByKey = new Map<string, Indexed>();
  if (existsSync(MCP_DIR)) {
    for (const f of readdirSync(MCP_DIR)) {
      if (!f.endsWith('.json')) continue;
      const id = f.slice(0, -'.json'.length);
      if (!ID_RE.test(id)) continue;
      const raw = readRaw(id);
      if (!raw || isInjectedStub(raw)) continue;
      const claudeKey =
        raw.transport.type === 'external'
          ? raw.transport.claude_key
          : raw.name && /^[A-Za-z0-9_-]+$/.test(raw.name)
          ? raw.name
          : raw.id;
      timonByKey.set(claudeKey, { id, raw, claudeKey });
    }
  }

  // 1) Auto-create stub entries for MCPs claude knows about but TIMON doesn't:
  //    claude.ai account connectors, or servers from the user's own claude
  //    configuration.
  for (const s of serversStatus) {
    const key = s.name;
    if (!key) continue;
    // Skip the servers Timon injects itself (`timon`, the forms MCP under its
    // current and former names, the embedded browser, grepai): they are an
    // implementation detail, not an account connector the user could toggle.
    // Listed as one, the entry reads as a second `timon` and excluding it
    // bans the real server's tools.
    if (isInjectedMcpServer(key)) continue;
    if (timonByKey.has(key)) continue;
    const id = ('ext-' + key).toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
    if (!ID_RE.test(id)) continue;
    const source = discoveredSource(key);
    // Removed from Timon: an init replayed at boot, or one of a launch made before, must not bring it back.
    if (isHiddenAccountConnector({ source })) continue;
    const stub: McpServer = {
      id,
      name: key,
      description: DISCOVERED_DESCRIPTION[source],
      transport: { type: 'external', claude_key: key },
      source,
      last_status: (s.status as McpServer['last_status']) ?? 'connected',
      last_seen_at: Date.now(),
    };
    writeRaw(stub);
    timonByKey.set(key, { id, raw: stub, claudeKey: key });
  }

  // 2) For every server we now know about (managed + external), gather tools
  //    and update status from this init payload.
  for (const { raw, claudeKey } of timonByKey.values()) {
    // The CLI keeps a `-` of the key (`mcp__google-gmail-…__tool`) and turns anything else into `_`.
    const prefixes = new Set([
      'mcp__' + claudeKey.replace(/[^A-Za-z0-9_-]+/g, '_') + '__',
      'mcp__' + claudeKey.replace(/[^A-Za-z0-9]+/g, '_') + '__',
    ]);
    const myTools: string[] = [];
    for (const t of tools) {
      const prefix = typeof t === 'string' ? [...prefixes].find((p) => t.startsWith(p)) : undefined;
      if (typeof t === 'string' && prefix) myTools.push(t.slice(prefix.length));
    }
    const statusEntry = serversStatus.find(
      (s) => s.name === claudeKey || s.name === raw.name || s.name === raw.id,
    );
    const next: McpStoredServer = { ...raw };
    const google = googleBindingOf(raw);
    if (myTools.length && google) {
      // A Google server lists other tools per variant: without the mission's
      // variant the list is not kept, rather than passed off as the other's.
      const variant = missionId ? googleMcpCredentials()?.variantOf?.(missionId) : undefined;
      if (variant) {
        myTools.sort();
        next.tools_cache_by_variant = { ...raw.tools_cache_by_variant, [variant]: myTools };
        const narrow = next.tools_cache_by_variant.v1self;
        if (narrow) next.tools_cache = narrow;
        next.tools_cached_at = Date.now();
        next.tools_seen = [...new Set([...(raw.tools_seen ?? []), ...myTools])].sort();
      }
    } else if (myTools.length) {
      next.tools_cache = myTools.sort();
      next.tools_cached_at = Date.now();
    }
    if (statusEntry?.status) {
      next.last_status = statusEntry.status as McpServer['last_status'];
      next.last_seen_at = Date.now();
    }
    if (myTools.length || statusEntry) {
      writeRaw(next);
    }
  }
}

/**
 * grepai MCP server to inject for a mission, or null.
 *
 * grepai is "global" in the sense that it does not have to be declared agent by agent:
 * the server is cwd-bound (it resolves the project from its launch
 * directory), so a single rule is enough — inject it wherever there is
 * something to query.
 *
 * Conditioned on `<cwd>/.grepai` existing: without an index, `mcp-serve`
 * would start for nothing and add a failing server to the spawn of every
 * agent of an unindexed project (10 projects out of 14 today).
 *
 * Also conditioned on the `@timon/grepai` module running: a project can keep
 * its `.grepai` folder while the person switched the module off, and nothing
 * of grepai may reach an agent then.
 *
 * Injected by the claude and codex dialects, just like `timon` and
 * `timon_ask` — that is what makes it backend-agnostic.
 */
export function grepaiMcpEntry(cwd?: string | null): { command: string; args: string[] } | null {
  if (!grepaiIndexAvailable(cwd)) return null;
  return { command: 'grepai', args: ['mcp-serve'] };
}
