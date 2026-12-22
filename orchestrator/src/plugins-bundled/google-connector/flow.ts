/**
 * Connecting a Google account: the consent in the browser, then the code
 * exchanged on the daemon's own callback (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md §2, §4).
 *
 *  - The redirect is the daemon's loopback callback on `127.0.0.1`, whatever
 *    public address it has: Google refuses anything but a loopback host for a
 *    desktop client. The consent therefore happens in a browser on the
 *    machine that runs the daemon.
 *  - Every consent asks for the whole set the person wants now (the union of
 *    the levels plus the identity), `access_type=offline` and
 *    `prompt=consent` so Google always issues a refresh token.
 *    `include_granted_scopes` is sent as a hint; nothing relies on it, since
 *    Google documents incremental authorization as unsupported for
 *    installed apps.
 *  - The shared callback route (`@timon/agents`) checks the state and replays,
 *    then hands the code here (`completeGoogleConsent`).
 */
import { z } from 'zod';
import { apiPort } from '../../api-url.js';
import {
  buildAuthorizeUrl, exchangeCodeWithIdToken, loopbackRedirectUri, OAuthFlowError, oauthState, pkcePair, putPending,
  type OAuthReturnPath, type PendingAuth,
} from '../../oauth.js';
import { googleAgentClient, googleAgentClientState, GOOGLE_OAUTH_METADATA, oauthClientOf } from './client.js';
import { accountId, getGoogleAccount, GoogleAccountError, googleAccountsStorable, saveGoogleConsent } from './accounts.js';
import { emitGoogleAccountChanged } from './events.js';
import { addGooglePluginGrant, getGooglePluginGrant, googlePluginScopesInUse } from './plugin-grants.js';
import { identityFromIdToken } from './id-token.js';
import { syncGoogleMcpServers } from './servers.js';
import { GOOGLE_LEVELS, GOOGLE_SERVICES, scopesForLevels, type GoogleLevels, type GoogleService } from './scopes.js';
import type { GoogleAccountView } from './accounts.js';

/**
 * The label of a Google flow among the pending ones. Not an MCP server id
 * (`:` is not allowed in one), so deleting a server never forgets it.
 */
export const GOOGLE_FLOW_ID = 'google:connector';

/** Where the browser goes back after the consent, unless the caller names another known page. */
const DEFAULT_RETURN_PATH: OAuthReturnPath = '/apps';

const levelSchema = z.enum(GOOGLE_LEVELS);
const payloadSchema = z.object({
  levels: z.object({ gmail: levelSchema, calendar: levelSchema, drive: levelSchema }),
  scopes: z.array(z.string()),
  connected_by: z.string().nullable(),
  /** "Connect an account" asked everything: the account keeps what Google granted, and nothing reads as missing. */
  fit_to_grant: z.boolean().optional(),
  /** A plugin opened this consent (`ctx.google.requestScopes`): the account is granted to it for these scopes. */
  plugin_grant: z.object({ plugin: z.string(), scopes: z.array(z.string()) }).optional(),
});
type GooglePayload = z.infer<typeof payloadSchema>;

export type StartConsent = {
  levels: GoogleLevels;
  /** The levels are an offer, not a request: the account keeps what Google granted of them. */
  fitToGrant?: boolean;
  /** The email of the account being reconnected or extended: Google preselects it. */
  loginHint?: string;
  /**
   * The account being reconnected or extended: the consent also asks every
   * scope a plugin granted on it relies on, since Google replaces the refresh
   * token and one without them would cut that plugin off.
   */
  accountId?: string;
  /**
   * The consent does not know which account Google will land on (a "Connect an
   * account" the person may answer with one already connected): it asks the
   * scopes plugins hold on any account, so the refresh token Google replaces
   * on an existing one keeps them. It is not an account's: no grant moves.
   */
  anyAccount?: boolean;
  /** A plugin opened this consent: once it comes back, the account is granted to it for these scopes (full URLs). */
  pluginGrant?: { pluginId: string; scopes: readonly string[] };
  connectedBy: string | null;
  returnTo?: string;
  returnPath?: OAuthReturnPath;
};

/** Starts a consent and returns the URL the browser opens. */
export function startGoogleConsent(input: StartConsent): { authorize_url: string; redirect_uri: string } {
  const found = googleAgentClientState();
  if (found.kind === 'misconfigured') {
    // Refused here, before Google: a malformed pair would only come back as `invalid_client`.
    throw new GoogleAccountError('misconfigured', `The Google client of this Timon is misconfigured: check ${found.setting}.`);
  }
  if (found.kind === 'none') throw new GoogleAccountError('unavailable', 'Google is not available in this build: it has no Google client.');
  const client = found.client;
  if (!googleAccountsStorable()) {
    throw new GoogleAccountError('unavailable', 'The secrets vault is unavailable: Google tokens are stored nowhere else.');
  }
  const redirectUri = loopbackRedirectUri(apiPort());
  const scopes = [...new Set([
    ...scopesForLevels(input.levels),
    ...(input.accountId ? googlePluginScopesInUse(input.accountId) : input.anyAccount ? googlePluginScopesInUse() : []),
    ...(input.pluginGrant?.scopes ?? []),
  ])];
  const { verifier, challenge } = pkcePair();
  const state = oauthState(GOOGLE_FLOW_ID);
  const payload: GooglePayload = {
    levels: { ...input.levels }, scopes, connected_by: input.connectedBy,
    ...(input.fitToGrant ? { fit_to_grant: true } : {}),
    ...(input.pluginGrant ? { plugin_grant: { plugin: input.pluginGrant.pluginId, scopes: [...input.pluginGrant.scopes] } } : {}),
  };
  putPending(state, {
    mcp_id: GOOGLE_FLOW_ID,
    code_verifier: verifier,
    redirect_uri: redirectUri,
    metadata: GOOGLE_OAUTH_METADATA,
    // The id only: the secret is read again at the exchange, never kept with the flow.
    client: { client_id: client.clientId },
    created_at: Date.now(),
    ...(input.returnTo ? { return_to: input.returnTo } : {}),
    return_path: input.returnPath ?? DEFAULT_RETURN_PATH,
    kind: 'google',
    payload,
  });
  const extra: Record<string, string> = {
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    ...(input.loginHint ? { login_hint: input.loginHint } : {}),
  };
  const authorize_url = buildAuthorizeUrl(
    GOOGLE_OAUTH_METADATA, { client_id: client.clientId }, redirectUri, state, challenge, scopes.join(' '), extra,
  );
  return { authorize_url, redirect_uri: redirectUri };
}

const SERVICE_NAMES: Record<GoogleService, string> = { gmail: 'Gmail', calendar: 'Calendar', drive: 'Drive' };

/** Finishes a consent once Google sent the code back: exchange, identity, storage. */
export async function completeGoogleConsent(flow: PendingAuth, code: string): Promise<{ message: string }> {
  const parsed = payloadSchema.safeParse(flow.payload);
  if (!parsed.success) throw new OAuthFlowError('This authorization is unreadable. Start it again from Timon.');
  const payload = parsed.data;
  const client = googleAgentClient();
  if (!client || client.clientId !== flow.client.client_id) {
    throw new OAuthFlowError('The Google client of this Timon changed since the authorization began. Start it again from Timon.');
  }
  const { tokens, id_token } = await exchangeCodeWithIdToken(
    GOOGLE_OAUTH_METADATA, oauthClientOf(client), flow.redirect_uri, code, flow.code_verifier,
  );
  const identity = identityFromIdToken(id_token, client.clientId);
  const before = getGoogleAccount(accountId(identity.sub));
  let view;
  try {
    view = saveGoogleConsent({
      identity, tokens, levels: payload.levels, requestedScopes: payload.scopes, connectedBy: payload.connected_by,
      fitToGrant: payload.fit_to_grant === true,
    });
  } catch (err) {
    if (err instanceof GoogleAccountError) throw new OAuthFlowError(`${err.message} Start again from Timon.`);
    throw err;
  }
  syncGoogleMcpServers();
  announceConsent(before, view, payload);
  // Asked as an offer, a service left unticked is the person's choice, not a shortfall.
  const short = payload.fit_to_grant ? [] : GOOGLE_SERVICES.filter((s) => payload.levels[s] !== 'none' && view.effective[s] !== payload.levels[s]);
  if (short.length === 0) return { message: `Google account ${view.email} connected. You can close this tab.` };
  return {
    message: `Google account ${view.email} connected, without part of the access asked for `
      + `(${short.map((s) => SERVICE_NAMES[s]).join(', ')}): Google did not grant it. You can close this tab.`,
  };
}

/**
 * After a consent: the plugin that opened it is granted the account, then the
 * plugins granted it hear of the change (`connected` for an account that was
 * absent or had to be reconnected, `scopes_changed` when the scopes or a
 * plugin's grant moved).
 */
function announceConsent(before: GoogleAccountView | null, view: GoogleAccountView, payload: GooglePayload): void {
  let grantMoved = false;
  if (payload.plugin_grant) {
    const previous = getGooglePluginGrant(view.id, payload.plugin_grant.plugin);
    const after = addGooglePluginGrant(view.id, payload.plugin_grant.plugin, payload.plugin_grant.scopes, payload.connected_by);
    grantMoved = previous === null || previous.scopes.join(' ') !== after.scopes.join(' ');
  }
  if (view.state !== 'connected') return;
  if (!before || before.state !== 'connected') {
    emitGoogleAccountChanged({ account: view.id, change: 'connected' });
  } else if (grantMoved || before.granted_scopes.join(' ') !== view.granted_scopes.join(' ')) {
    emitGoogleAccountChanged({ account: view.id, change: 'scopes_changed' });
  }
}
