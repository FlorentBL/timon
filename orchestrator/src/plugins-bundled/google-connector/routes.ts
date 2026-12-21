/**
 * The Google connector's routes: list the accounts, read one, connect one,
 * change what one may do, disconnect one, list and withdraw what plugins it is granted to.
 *
 * Authentication, every route: a person's session or the CLI's daemon token
 * (`requireAuth`, 401 otherwise), holding `mcp:manage` (the accounts feed MCP
 * servers), and never a mission: connecting an account is the account
 * owner's gesture in the browser, and an agent has no business reading which
 * accounts exist. No route answers a token.
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { apiError, type ApiErrorBody } from '../../api-error.js';
import { oauthReturnPath, OAUTH_RETURN_PATHS } from '../../oauth.js';
import { isPersonAuth, rejectIfDenied, requireAuth } from '../../users/identity.js';
import { isMissionToken } from '../../users/conversion-mission.js';
import { isLoopbackHost } from '../../users/setup-token.js';
import { trustedReturnOrigin } from '../agents/routes.js';
import { googleAgentClientState } from './client.js';
import {
  getGoogleAccount, googleAccountIdentity, GoogleAccountError, googleAccountsStorable, listGoogleAccounts,
  setGoogleAccountLevels, type GoogleAccountErrorCode, type GoogleAccountView,
} from './accounts.js';
import { startGoogleConsent } from './flow.js';
import { disconnectGoogleAccount } from './disconnect.js';
import { googleAccountServers, syncGoogleMcpServers } from './servers.js';
import { listGooglePluginGrants } from './plugin-grants.js';
import { approveGooglePluginConsent, withdrawGooglePluginGrant } from './plugin-api.js';
import { closeGooglePluginConsent, getGooglePluginConsent, type GooglePluginConsentRequest } from './plugin-consents.js';
import { shortScope } from './tools.js';
import { CONNECT_ALL_LEVELS, anyService, completeLevels, levelsCovered, levelsSchema, type GoogleService } from './scopes.js';

const returnPathSchema = z.enum(OAUTH_RETURN_PATHS).optional();

const connectBody = z.object({
  /** Omitted: every service at its highest level, the account keeping what Google grants. */
  levels: levelsSchema.optional(),
  return_path: returnPathSchema,
}).strict();

const approveBody = z.object({ return_path: returnPathSchema }).strict();

const scopesBody = z.object({
  /** Omitted: the account's current levels, i.e. a reconnect. */
  levels: levelsSchema.optional(),
  return_path: returnPathSchema,
}).strict();

const ACCOUNT_ID = /^[0-9a-f]{16}$/;
const PLUGIN_ID = /^[a-z0-9-]{3,40}$/;

// Literal codes on purpose: the webview's message check only reads a literal.
const ACCOUNT_ERRORS: Record<GoogleAccountErrorCode, { status: number; body: (message: string) => ApiErrorBody }> = {
  unavailable: { status: 409, body: (message) => apiError('google_unavailable', message) },
  misconfigured: { status: 409, body: (message) => apiError('google_client_misconfigured', message) },
  not_connected: { status: 404, body: (message) => apiError('google_not_connected', message) },
  reconnect_required: { status: 409, body: (message) => apiError('google_reconnect_required', message) },
  upstream: { status: 502, body: (message) => apiError('google_upstream', message) },
};

/** Answers and returns true unless the caller is a person (or the CLI) holding `mcp:manage`. */
function refuse(req: Request, res: Response): boolean {
  if (!requireAuth(req, res)) return true;
  if (isMissionToken(req)) {
    const reason = 'Google accounts are connected by their owner in the browser, not by an agent.';
    res.status(403).json({ ...apiError('mission_refused', reason), reason });
    return true;
  }
  return rejectIfDenied(req, res, 'mcp:manage');
}

/**
 * The routes of a plugin's consent page: a person at a screen (a session or a
 * paired device) holding `mcp:manage`, never a token — the click is what
 * grants the plugin an account.
 */
function refuseUnlessPerson(req: Request, res: Response): boolean {
  if (refuse(req, res)) return true;
  if (isPersonAuth(req.auth)) return false;
  const reason = 'Only a person signed in to Timon can grant a Google account to a plugin.';
  res.status(403).json({ ...apiError('person_required', reason), reason });
  return true;
}

/** A live request this person may answer: the plugin acted for them, or acted alone. */
function consentFor(req: Request, res: Response): GooglePluginConsentRequest | null {
  const request = getGooglePluginConsent(String(req.params.id ?? ''));
  if (!request || (request.owner_user_id !== null && request.owner_user_id !== (req.auth?.user?.id ?? null))) {
    res.status(404).json(apiError('google_consent_not_found', 'This request is unknown, expired or already answered.'));
    return null;
  }
  return request;
}

function invalid(res: Response, error: z.ZodError): void {
  const issues = error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`);
  res.status(400).json({ ...apiError('invalid_detail', 'invalid body', { detail: issues.join('; ') }), issues });
}

function sendAccountError(res: Response, err: unknown): void {
  if (err instanceof GoogleAccountError) {
    const answer = ACCOUNT_ERRORS[err.code];
    res.status(answer.status).json(answer.body(err.message));
    return;
  }
  // Anything else may quote what it failed on: a generic word, the name in the log.
  console.warn(`[google-connector] request failed (${(err as Error).name})`);
  res.status(500).json(apiError('google_failed', 'The Google connector could not complete the request.'));
}

/** The app origin the browser came from, when it is one the daemon knows. */
function returnOrigin(req: Request): string | undefined {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  const referer = typeof req.headers.referer === 'string' ? req.headers.referer : '';
  return trustedReturnOrigin(origin) ?? trustedReturnOrigin(referer) ?? undefined;
}

/**
 * Whether the app was opened from another machine: Google sends the browser
 * back to `127.0.0.1`, which there is that machine, not this one. The app
 * says so next to the Connect button.
 */
function browsingRemotely(req: Request): boolean {
  const raw = typeof req.headers.origin === 'string' ? req.headers.origin
    : typeof req.headers.referer === 'string' ? req.headers.referer : '';
  if (!raw) return false;
  try {
    return !isLoopbackHost(new URL(raw).hostname);
  } catch {
    return false;
  }
}

type ConnectorAnswer = {
  available: boolean;
  /** `none`: no pair anywhere, the app hides the connector. `misconfigured`: a pair was set but is malformed. */
  client: 'ready' | 'misconfigured' | 'none';
  /** The setting at fault when `misconfigured` (a variable or config key name, never its value). */
  misconfigured_setting: string | null;
  testing: boolean;
  vault: boolean;
  redirect_host: '127.0.0.1';
};

function connector(): ConnectorAnswer {
  const state = googleAgentClientState();
  const client = state.kind === 'ready' ? state.client : null;
  return {
    available: client !== null,
    client: state.kind,
    misconfigured_setting: state.kind === 'misconfigured' ? state.setting : null,
    testing: client?.testing ?? false,
    vault: googleAccountsStorable(),
    redirect_host: '127.0.0.1',
  };
}

/** An account as the routes show it: with the MCP servers agents are given it through. */
function withServers(account: GoogleAccountView): GoogleAccountView & { servers: Partial<Record<GoogleService, string>> } {
  return { ...account, servers: googleAccountServers(account.id) };
}

function connectedBy(req: Request): string | null {
  return req.auth?.user?.id ?? null;
}

export function registerGoogleRoutes(router: Router): void {
  router.get('/api/google/accounts', (req, res) => {
    if (refuse(req, res)) return;
    res.json({ connector: connector(), accounts: listGoogleAccounts().map(withServers) });
  });

  router.get('/api/google/accounts/:id', (req, res) => {
    if (refuse(req, res)) return;
    const id = req.params.id ?? '';
    const account = ACCOUNT_ID.test(id) ? getGoogleAccount(id) : null;
    if (!account) { res.status(404).json(apiError('google_not_connected', 'This Google account is not connected.')); return; }
    res.json({ connector: connector(), account: withServers(account) });
  });

  // Starts the consent of a new account (or of one already connected: Google says which).
  router.post('/api/google/accounts', (req, res) => {
    if (refuse(req, res)) return;
    const parsed = connectBody.safeParse(req.body ?? {});
    if (!parsed.success) { invalid(res, parsed.error); return; }
    const asked = parsed.data.levels;
    const offer = asked === undefined;
    const levels = asked === undefined ? CONNECT_ALL_LEVELS : completeLevels(asked);
    if (!anyService(levels)) {
      res.status(400).json(apiError('google_no_service', 'Choose at least one service to connect.'));
      return;
    }
    try {
      const started = startGoogleConsent({
        levels, fitToGrant: offer, anyAccount: true, connectedBy: connectedBy(req), returnTo: returnOrigin(req),
        returnPath: oauthReturnPath(parsed.data.return_path),
      });
      res.json({ authorize_url: started.authorize_url, remote: browsingRemotely(req) });
    } catch (err) {
      sendAccountError(res, err);
    }
  });

  /** A plugin's request, as Timon's consent page shows it: the plugin, the account, the scopes. */
  router.get('/api/google/consents/:id', (req, res) => {
    if (refuseUnlessPerson(req, res)) return;
    const request = consentFor(req, res);
    if (!request) return;
    const lower = request.email?.toLowerCase();
    const account = lower ? listGoogleAccounts().find((a) => a.email.toLowerCase() === lower) ?? null : null;
    res.json({
      plugin: { id: request.plugin, name: request.plugin_label },
      email: request.email,
      account: account ? account.id : null,
      scopes: request.scopes.map((s) => shortScope(s) ?? s),
      expires_at: request.expires_at,
      remote: browsingRemotely(req),
    });
  });

  /**
   * The person's "Allow": the account is granted at once when Google already
   * granted every scope (`authorize_url: null`), otherwise Google's consent
   * opens and the grant follows it. Single use.
   */
  router.post('/api/google/consents/:id', (req, res) => {
    if (refuseUnlessPerson(req, res)) return;
    const parsed = approveBody.safeParse(req.body ?? {});
    if (!parsed.success) { invalid(res, parsed.error); return; }
    const request = consentFor(req, res);
    if (!request) return;
    try {
      const returnTo = returnOrigin(req);
      const out = approveGooglePluginConsent(request, {
        connectedBy: connectedBy(req),
        ...(returnTo ? { returnTo } : {}),
        returnPath: oauthReturnPath(parsed.data.return_path),
      });
      res.json({ authorize_url: out.authorize_url, remote: browsingRemotely(req) });
    } catch (err) {
      sendAccountError(res, err);
    }
  });

  /** The person's "Deny": the request is dropped, nothing is granted. */
  router.delete('/api/google/consents/:id', (req, res) => {
    if (refuseUnlessPerson(req, res)) return;
    const request = consentFor(req, res);
    if (!request) return;
    closeGooglePluginConsent(request.id);
    res.json({ ok: true });
  });

  /** The plugins an account is granted to, and for which scopes (short form). */
  router.get('/api/google/accounts/:id/plugins', (req, res) => {
    if (refuse(req, res)) return;
    const id = req.params.id ?? '';
    if (!ACCOUNT_ID.test(id) || !getGoogleAccount(id)) {
      res.status(404).json(apiError('google_not_connected', 'This Google account is not connected.'));
      return;
    }
    const plugins = listGooglePluginGrants(id).map((g) => ({
      plugin: g.plugin,
      scopes: g.scopes.map((s) => shortScope(s) ?? s),
      granted_at: g.granted_at,
    }));
    res.json({ plugins });
  });

  /** Withdraws an account from a plugin: it no longer sees it, and hears `removed`. */
  router.delete('/api/google/accounts/:id/plugins/:plugin', (req, res) => {
    if (refuse(req, res)) return;
    const id = req.params.id ?? '';
    const plugin = req.params.plugin ?? '';
    if (!ACCOUNT_ID.test(id) || !PLUGIN_ID.test(plugin) || !withdrawGooglePluginGrant(id, plugin)) {
      res.status(404).json(apiError('google_grant_not_found', 'This plugin was not granted this Google account.'));
      return;
    }
    res.json({ ok: true });
  });

  /**
   * Changes what an account may do. Levels Google already granted are applied
   * at once (`authorize_url: null`); more asks a new consent for the whole
   * set. Without `levels`, the current ones: a reconnect.
   */
  router.post('/api/google/accounts/:id/scopes', (req, res) => {
    if (refuse(req, res)) return;
    const parsed = scopesBody.safeParse(req.body ?? {});
    if (!parsed.success) { invalid(res, parsed.error); return; }
    const id = req.params.id ?? '';
    const account = ACCOUNT_ID.test(id) ? getGoogleAccount(id) : null;
    const identity = account ? googleAccountIdentity(id) : null;
    if (!account || !identity) { res.status(404).json(apiError('google_not_connected', 'This Google account is not connected.')); return; }
    const levels = parsed.data.levels ? completeLevels(parsed.data.levels) : account.levels;
    if (!anyService(levels)) {
      res.status(400).json(apiError('google_no_service', 'Keep at least one service, or disconnect the account.'));
      return;
    }
    try {
      if (account.state === 'connected' && levelsCovered(levels, account.granted_scopes)) {
        const updated = setGoogleAccountLevels(id, levels);
        syncGoogleMcpServers();
        res.json({ authorize_url: null, account: withServers(updated) });
        return;
      }
      const started = startGoogleConsent({
        levels, loginHint: identity.email, accountId: id, connectedBy: connectedBy(req), returnTo: returnOrigin(req),
        returnPath: oauthReturnPath(parsed.data.return_path),
      });
      res.json({ authorize_url: started.authorize_url, remote: browsingRemotely(req), account });
    } catch (err) {
      sendAccountError(res, err);
    }
  });

  /**
   * Disconnects an account: Google revokes the grant, the account, its
   * servers and what agents read from it go (`disconnect.ts`). A revocation
   * Google could not be reached for does not hold the local purge back: the
   * answer says so (`revocation.ok: false, retrying: true`).
   */
  router.delete('/api/google/accounts/:id', async (req, res) => {
    if (refuse(req, res)) return;
    const id = req.params.id ?? '';
    if (!ACCOUNT_ID.test(id)) { res.status(404).json(apiError('google_not_connected', 'This Google account is not connected.')); return; }
    try {
      res.json(await disconnectGoogleAccount(id));
    } catch (err) {
      sendAccountError(res, err);
    }
  });
}
