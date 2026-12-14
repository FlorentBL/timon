/**
 * The OAuth client agents connect their Google account with: a client Google
 * registered by hand as a desktop app and flagged "AI agent", with no dynamic
 * registration. Its secret is sent at the exchange but is not confidential
 * (Google's native-app guide); Google's API terms still ask us to keep our
 * pair to ourselves, so the official one is injected at build time and never
 * committed (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md §3).
 *
 * First hit wins:
 *   1. environment `TIMON_GOOGLE_AGENT_CLIENT_ID` + `TIMON_GOOGLE_AGENT_CLIENT_SECRET`
 *      (a maintainer running from source sets the dev pair there);
 *   2. `google.agentClient` in `timon.config.json` (a fork's own client);
 *   3. `agent-client.generated.json` beside this module, which the release
 *      build writes from its secrets and git ignores;
 *   4. none: the connector is absent (no row, no page, `ctx.google` off),
 *      which is what a build carrying no pair shows its testers.
 *
 * A pair set in the environment or the config is checked for shape first,
 * with the rules of `desktop/scripts/google-agent-client.mjs`: one still
 * holding a template (`<the client secret …>`) would otherwise go through
 * the whole consent and end on Google's `invalid_client`. Such a pair is not
 * hidden: it was set on purpose, so the connector stays visible as
 * misconfigured, and a single warning names the setting, never its value.
 *
 * Never logged, never in an error, never in a URL, never handed to a plugin or
 * an agent; and not a vault secret either, which a mission could be granted.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { config } from '../../config/load.js';
import type { OAuthClient, OAuthMetadata } from '../../oauth.js';

/** Google's OAuth endpoints: fixed, not discovered (the agent client has no DCR either). */
export const GOOGLE_OAUTH_METADATA: OAuthMetadata = {
  authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  token_endpoint: 'https://oauth2.googleapis.com/token',
  code_challenge_methods_supported: ['S256'],
};

/** The `iss` of an id_token Google's token endpoint issues (both spellings exist). */
export const GOOGLE_ISSUERS: readonly string[] = ['https://accounts.google.com', 'accounts.google.com'];

export type GoogleAgentClientSource = 'env' | 'config' | 'build';

/** What this install has: a usable client, a pair set but malformed (named by its setting), or nothing. */
export type GoogleAgentClientState =
  | { kind: 'ready'; client: GoogleAgentClient }
  | { kind: 'misconfigured'; setting: string }
  | { kind: 'none' };

export type GoogleAgentClient = {
  clientId: string;
  clientSecret: string;
  /** The consent screen is in Testing: Google expires refresh tokens after 7 days. */
  testing: boolean;
  source: GoogleAgentClientSource;
};

const generatedSchema = z.object({
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
  testing: z.boolean().optional(),
});

const GENERATED_FILE = fileURLToPath(new URL('./agent-client.generated.json', import.meta.url));

// The shapes `desktop/scripts/google-agent-client.mjs` checks before a build carries a pair.
const CLIENT_ID_SHAPE = /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/;
const CLIENT_SECRET_SHAPE = /^[A-Za-z0-9_-]{16,}$/;

function envFlag(value: string | undefined): boolean {
  return value === '1' || value?.toLowerCase() === 'true';
}

// Said once per process and per setting: a malformed pair stays malformed for every request.
const warned = new Set<string>();

function misconfigured(setting: string, why: string): GoogleAgentClientState {
  if (!warned.has(setting)) {
    warned.add(setting);
    console.warn(`[google-connector] ${setting} ${why}: the Google connector cannot connect an account until it is fixed`);
  }
  return { kind: 'misconfigured', setting };
}

/** The first malformed half of a pair, named by its setting; null when both have Google's shape. */
function malformedHalf(clientId: string, clientSecret: string, names: { id: string; secret: string }): GoogleAgentClientState | null {
  if (!CLIENT_ID_SHAPE.test(clientId)) return misconfigured(names.id, 'is not a Google OAuth client id (<number>-<id>.apps.googleusercontent.com)');
  if (!CLIENT_SECRET_SHAPE.test(clientSecret)) return misconfigured(names.secret, 'is not a Google client secret (letters, digits, - and _ only)');
  return null;
}

const ENV_NAMES = { id: 'TIMON_GOOGLE_AGENT_CLIENT_ID', secret: 'TIMON_GOOGLE_AGENT_CLIENT_SECRET' };
const CONFIG_NAMES = { id: 'google.agentClient.clientId', secret: 'google.agentClient.clientSecret' };

function fromEnv(): GoogleAgentClientState | null {
  const clientId = process.env.TIMON_GOOGLE_AGENT_CLIENT_ID?.trim() ?? '';
  const clientSecret = process.env.TIMON_GOOGLE_AGENT_CLIENT_SECRET?.trim() ?? '';
  if (!clientId && !clientSecret) return null;
  if (!clientId) return misconfigured(ENV_NAMES.id, `is missing while ${ENV_NAMES.secret} is set`);
  if (!clientSecret) return misconfigured(ENV_NAMES.secret, `is missing while ${ENV_NAMES.id} is set`);
  return malformedHalf(clientId, clientSecret, ENV_NAMES)
    ?? { kind: 'ready', client: { clientId, clientSecret, testing: envFlag(process.env.TIMON_GOOGLE_AGENT_CLIENT_TESTING), source: 'env' } };
}

function fromConfig(): GoogleAgentClientState | null {
  const pair = config().google.agentClient;
  if (!pair) return null;
  const clientId = pair.clientId.trim();
  const clientSecret = pair.clientSecret.trim();
  return malformedHalf(clientId, clientSecret, CONFIG_NAMES)
    ?? { kind: 'ready', client: { clientId, clientSecret, testing: pair.testing, source: 'config' } };
}

let generated: { file: string; client: GoogleAgentClient | null } | null = null;

function fromBuild(): GoogleAgentClient | null {
  if (generated?.file === GENERATED_FILE) return generated.client;
  let client: GoogleAgentClient | null = null;
  if (existsSync(GENERATED_FILE)) {
    try {
      const parsed = generatedSchema.safeParse(JSON.parse(readFileSync(GENERATED_FILE, 'utf8')));
      if (parsed.success) client = { ...parsed.data, testing: parsed.data.testing ?? false, source: 'build' };
      else console.warn('[google-connector] the build\'s Google client file is malformed: ignored');
    } catch {
      // The parser's message may quote the file, secret included.
      console.warn('[google-connector] the build\'s Google client file is unreadable: ignored');
    }
  }
  generated = { file: GENERATED_FILE, client };
  return client;
}

/** What this install has: the first source that holds a pair decides, malformed or not. */
export function googleAgentClientState(): GoogleAgentClientState {
  const set = fromEnv() ?? fromConfig();
  if (set) return set;
  const built = fromBuild();
  return built ? { kind: 'ready', client: built } : { kind: 'none' };
}

/** The usable agent client of this install, or null when it has none or a malformed one. */
export function googleAgentClient(): GoogleAgentClient | null {
  const state = googleAgentClientState();
  return state.kind === 'ready' ? state.client : null;
}

/** The client as `oauth.ts` sends it to Google. */
export function oauthClientOf(client: GoogleAgentClient): OAuthClient {
  return { client_id: client.clientId, client_secret: client.clientSecret };
}

/**
 * A short, stable digest of a client id: accounts are stored under it, so a
 * switch between the dev and the prod client asks to reconnect instead of
 * sending one client's tokens to the other.
 */
export function clientIdHash(clientId: string): string {
  return createHash('sha256').update(clientId).digest('hex').slice(0, 16);
}

/** Tests: forget the build file read so far. */
export function resetGoogleAgentClientForTests(): void {
  generated = null;
  warned.clear();
}
