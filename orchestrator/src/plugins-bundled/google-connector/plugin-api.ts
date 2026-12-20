/**
 * `ctx.google` (API 22), implemented by the connector module and registered
 * with the plugin host while it runs (`plugins/google-facade.ts`).
 *
 *  - A plugin sees an account only once the person granted it to the plugin
 *    (`plugin-grants.ts`) and, in a request, only the accounts the caller
 *    connected. Anything else reads `not_connected`: its address stays unknown.
 *  - The scopes a plugin uses are those it declared, granted to it, and
 *    granted by Google. A tool needs the scopes of its level (`tools.ts`).
 *  - The token stays here: `googleAccessToken` → Google's MCP server →
 *    the result, marked as Google content (`google-content.ts`) and recorded
 *    in the touch ledger the retention purge reads.
 *  - `v1` needs someone to confirm: a person's request or an attended
 *    mission. Otherwise `elicitation_unavailable`, before anything reaches
 *    Google.
 */
import { googleContentMark, noteGoogleTouch } from '../../google-content.js';
import { dbApi } from '../../db.js';
import { PLUGIN_GOOGLE_SCOPES } from '../../plugins/manifest.js';
import {
  deliverPluginGoogleEvent, googleOff, PluginGoogleError, type GoogleCallerScope, type GooglePluginApi,
} from '../../plugins/google-facade.js';
import type {
  PluginGoogle, PluginGoogleAccount, PluginGoogleConsent, PluginGoogleElicitationAnswer, PluginGoogleScope,
  PluginGoogleScopeRequest, PluginGoogleService, PluginGoogleToolCall, PluginGoogleToolResult,
} from '../../plugins/sdk-contract/google.js';
import {
  googleAccessToken, googleAccountConnectedBy, GoogleAccountError, googleAccountsStorable, listGoogleAccounts, markGoogleReconnectRequired,
  type GoogleAccountView,
} from './accounts.js';
import { answerPluginGoogleElicitation, openPluginGoogleElicitation } from './elicitations.js';
import { googleAgentClientState } from './client.js';
import { startGoogleConsent } from './flow.js';
import { closeGooglePluginConsent, consentPagePath, createGooglePluginConsent, type GooglePluginConsentRequest } from './plugin-consents.js';
import type { OAuthReturnPath } from '../../oauth.js';
import { callMcpTool, type McpCallOutcome } from './mcp-call.js';
import { emitGoogleAccountChanged, onGoogleAccountChanged, onGoogleRetentionDue } from './events.js';
import {
  addGooglePluginGrant, dropGooglePluginGrants, getGooglePluginGrant, googleAccountPlugins, revokeGooglePluginGrant,
  type GooglePluginGrant,
} from './plugin-grants.js';
import { GOOGLE_SERVICES, NO_LEVELS, serviceScopes } from './scopes.js';
import { fullScope, shortScope, toolNeeds } from './tools.js';

const ACCOUNT_ID = /^[0-9a-f]{16}$/;
const MISSION_ID = /^[A-Za-z0-9_-]{1,80}$/;
const EMAIL = /^[^\s@]{1,128}@[^\s@]{1,253}$/;

const KNOWN_SCOPES: ReadonlySet<string> = new Set(PLUGIN_GOOGLE_SCOPES);

let serverBase = (service: PluginGoogleService): string => `https://${service}mcp.googleapis.com`;

/** Tests: Google's MCP servers replaced by a local one. */
export function setGoogleMcpBaseForTests(base: ((service: PluginGoogleService) => string) | null): void {
  serverBase = base ?? ((service) => `https://${service}mcp.googleapis.com`);
}

function shortScopes(full: readonly string[]): PluginGoogleScope[] {
  const out: PluginGoogleScope[] = [];
  for (const scope of full) {
    const short = shortScope(scope);
    if (short && KNOWN_SCOPES.has(short)) out.push(short as PluginGoogleScope);
  }
  return [...new Set(out)].sort();
}

type Visible = { account: GoogleAccountView; grant: GooglePluginGrant };

/** The scopes the plugin may use on an account now. */
function usableScopes(scope: GoogleCallerScope, v: Visible): PluginGoogleScope[] {
  if (v.account.state !== 'connected') return [];
  const granted = new Set(shortScopes(v.account.granted_scopes));
  const toPlugin = new Set(shortScopes(v.grant.scopes));
  return scope.declared.filter((s) => granted.has(s) && toPlugin.has(s)).sort();
}

function viewOf(scope: GoogleCallerScope, v: Visible): PluginGoogleAccount {
  const scopes = usableScopes(scope, v);
  const have = new Set(scopes.map(fullScope));
  const services = GOOGLE_SERVICES.filter((s) => serviceScopes(s, 'read').every((x) => have.has(x)));
  return Object.freeze({
    id: v.account.id,
    email: v.account.email,
    state: v.account.state,
    grantedScopes: Object.freeze(shortScopes(v.account.granted_scopes)),
    scopes: Object.freeze(scopes),
    services: Object.freeze(services),
  });
}

/** The caller may act on an account it connected; the plugin itself (a job) on any granted to it. */
function ownedByCaller(scope: GoogleCallerScope, accountId: string): boolean {
  if (scope.ownerUserId === null) return true;
  const owner = googleAccountConnectedBy(accountId);
  return owner === null || owner === scope.ownerUserId;
}

function visible(scope: GoogleCallerScope): Visible[] {
  const out: Visible[] = [];
  for (const account of listGoogleAccounts()) {
    const grant = getGooglePluginGrant(account.id, scope.pluginId);
    if (grant && ownedByCaller(scope, account.id)) out.push({ account, grant });
  }
  return out;
}

function notConnected(): PluginGoogleError {
  return new PluginGoogleError('not_connected', 'This Google account is not connected, or was not granted to this plugin.');
}

function fromAccountError(err: unknown): never {
  if (err instanceof GoogleAccountError) {
    if (err.code === 'reconnect_required') throw new PluginGoogleError('reconnect_required', 'This Google account must be reconnected.');
    if (err.code === 'not_connected') throw notConnected();
    if (err.code === 'unavailable') throw new PluginGoogleError('unavailable', err.message);
    throw new PluginGoogleError('upstream', 'Google could not be reached. Try again.');
  }
  throw err;
}

function requestedScopes(scope: GoogleCallerScope, asked: readonly unknown[] | undefined): PluginGoogleScope[] {
  if (asked === undefined) return [...scope.declared];
  if (!Array.isArray(asked) || asked.length === 0) throw new PluginGoogleError('invalid', '`scopes` must be a non-empty list.');
  const declared = new Set<string>(scope.declared);
  for (const s of asked) {
    if (typeof s !== 'string' || !KNOWN_SCOPES.has(s)) throw new PluginGoogleError('invalid', `Unknown Google scope \`${String(s)}\`.`);
    if (!declared.has(s)) {
      throw new PluginGoogleError('forbidden', `The scope \`${s}\` is not declared in this plugin's manifest.`);
    }
  }
  return [...new Set(asked as PluginGoogleScope[])].sort();
}

function consent(
  scope: GoogleCallerScope, scopes: readonly PluginGoogleScope[], email: string | undefined, reconsent = false,
): PluginGoogleConsent {
  const client = googleAgentClientState();
  if (client.kind === 'misconfigured') throw new PluginGoogleError('unavailable', `The Google client of this Timon is misconfigured: check ${client.setting}.`);
  if (client.kind === 'none') throw new PluginGoogleError('unavailable', 'Google is not available in this build: it has no Google client.');
  if (!googleAccountsStorable()) throw new PluginGoogleError('unavailable', 'The secrets vault is unavailable: Google tokens are stored nowhere else.');
  const all = listGoogleAccounts();
  const lower = email?.toLowerCase();
  const known = lower ? all.find((a) => a.email.toLowerCase() === lower) : undefined;
  const grant = known ? getGooglePluginGrant(known.id, scope.pluginId) : null;
  const mine = known && grant && ownedByCaller(scope, known.id) ? { account: known, grant } : null;
  if (mine && !reconsent) {
    const usable = new Set(usableScopes(scope, mine));
    if (scopes.every((s) => usable.has(s))) return Object.freeze({ url: null, account: viewOf(scope, mine) });
  }
  // Never Google's page directly: it names Timon, not the plugin. Timon's own
  // page names both and waits for the person's click (`plugin-consents.ts`).
  const request = createGooglePluginConsent({
    plugin: scope.pluginId, pluginLabel: scope.pluginLabel, email: email ?? null,
    scopes: scopes.map(fullScope), ownerUserId: scope.ownerUserId, ...(reconsent ? { reconsent: true } : {}),
  });
  return Object.freeze({ url: consentPagePath(request.id), account: mine ? viewOf(scope, mine) : null });
}

async function attendedMission(missionId: string): Promise<boolean> {
  const mission = dbApi.getMission(missionId);
  if (!mission) throw new PluginGoogleError('invalid', 'Unknown mission.');
  const { isAutonomousMission } = await import('../../agent.js');
  return !isAutonomousMission(mission);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkCall(call: PluginGoogleToolCall): void {
  if (!isRecord(call)) throw new PluginGoogleError('invalid', 'A tool call is an object.');
  if (typeof call.account !== 'string' || !ACCOUNT_ID.test(call.account)) throw notConnected();
  if (!GOOGLE_SERVICES.includes(call.server)) throw new PluginGoogleError('invalid', '`server` is `gmail`, `calendar` or `drive`.');
  if (call.endpoint !== undefined && call.endpoint !== 'v1' && call.endpoint !== 'v1self') {
    throw new PluginGoogleError('invalid', '`endpoint` is `v1` or `v1self`.');
  }
  if (call.args !== undefined && !isRecord(call.args)) throw new PluginGoogleError('invalid', '`args` is an object.');
  if (call.missionId !== undefined && (typeof call.missionId !== 'string' || !MISSION_ID.test(call.missionId))) {
    throw new PluginGoogleError('invalid', 'Unknown mission.');
  }
  if (call.onElicitation !== undefined && typeof call.onElicitation !== 'function') {
    throw new PluginGoogleError('invalid', '`onElicitation` is a function.');
  }
}

function scopeMissing(
  scope: GoogleCallerScope, v: Visible, service: PluginGoogleService, missing: PluginGoogleScope[], reconsent = false,
): PluginGoogleError {
  let consentUrl: string | null = null;
  try {
    consentUrl = consent(scope, missing, v.account.email, reconsent).url;
  } catch {
    consentUrl = null;
  }
  return new PluginGoogleError(
    'scope_missing',
    `This plugin may not use ${missing.join(', ')} on this Google account yet: the person must consent.`,
    { service, missing: Object.freeze([...missing]), consentUrl },
  );
}

async function callTool(scope: GoogleCallerScope, call: PluginGoogleToolCall): Promise<PluginGoogleToolResult> {
  checkCall(call);
  const endpoint = call.endpoint ?? 'v1self';
  const v = visible(scope).find((x) => x.account.id === call.account);
  if (!v) throw notConnected();
  if (v.account.state !== 'connected') throw new PluginGoogleError('reconnect_required', 'This Google account must be reconnected.');

  const needs = toolNeeds(call.server, typeof call.tool === 'string' ? call.tool : '', endpoint);
  if (!needs.ok) {
    if (needs.reason === 'invalid') throw new PluginGoogleError('invalid', 'Unknown tool name.');
    if (needs.reason === 'v1_only') {
      throw new PluginGoogleError('tool_not_allowed', `\`${call.tool}\` needs the person's confirmation: Google serves it on endpoint \`v1\` only.`, { service: call.server });
    }
    throw new PluginGoogleError('tool_not_allowed', `Timon does not serve \`${call.tool}\`: no scope it asks for allows it.`, { service: call.server });
  }
  const needed = shortScopes(needs.scopes);
  const declared = new Set<string>(scope.declared);
  const undeclared = needed.filter((s) => !declared.has(s));
  if (undeclared.length > 0) {
    throw new PluginGoogleError('forbidden', `\`${call.tool}\` needs ${undeclared.join(', ')}, which this plugin's manifest does not declare.`, { service: call.server });
  }
  const usable = new Set(usableScopes(scope, v));
  const missing = needed.filter((s) => !usable.has(s));
  if (missing.length > 0) throw scopeMissing(scope, v, call.server, missing);

  if (endpoint === 'v1') {
    const attended = call.missionId ? await attendedMission(call.missionId) : scope.person;
    if (!attended) {
      throw new PluginGoogleError('elicitation_unavailable', 'Nobody can confirm this call (no person behind it): use endpoint `v1self`.');
    }
  } else if (call.missionId && !dbApi.getMission(call.missionId)) {
    throw new PluginGoogleError('invalid', 'Unknown mission.');
  }

  noteGoogleTouch(v.account.id, call.missionId ? { kind: 'mission', id: call.missionId } : { kind: 'plugin', id: scope.pluginId });
  const url = `${serverBase(call.server)}/mcp/${endpoint}`;
  const ownerUserId = googleAccountConnectedBy(v.account.id) ?? null;
  const onElicitation = endpoint === 'v1'
    ? (request: Parameters<typeof openPluginGoogleElicitation>[1]) => openPluginGoogleElicitation({
      pluginId: scope.pluginId, account: v.account.id, server: call.server, tool: call.tool, ownerUserId,
      attended: true, handler: call.onElicitation, ...(call.signal ? { signal: call.signal } : {}),
    }, request)
    : undefined;

  let sent: string | undefined;
  const attempt = async (retry: boolean): Promise<McpCallOutcome> => {
    let token: string;
    try {
      // The retry names the token Google refused: concurrent callers refused
      // the same one share a single refresh instead of each forcing their own.
      token = await googleAccessToken(v.account.id, retry && sent !== undefined ? { rejected: sent } : {});
    } catch (err) {
      fromAccountError(err);
    }
    sent = token;
    return callMcpTool({
      url, token, tool: call.tool, args: call.args ?? {},
      ...(call.signal ? { signal: call.signal } : {}),
      ...(onElicitation ? { onElicitation } : {}),
    });
  };

  let outcome: McpCallOutcome;
  try {
    outcome = await attempt(false);
    if (outcome.kind === 'unauthorized') outcome = await attempt(true);
  } catch (err) {
    if (err instanceof PluginGoogleError) throw err;
    // A network failure or an abort: its message may carry the URL, never the token; keep neither.
    throw new PluginGoogleError('upstream', 'Google could not be reached. Try again.');
  }
  switch (outcome.kind) {
    case 'result': {
      const mark = googleContentMark(v.account.id);
      return Object.freeze({
        content: Object.freeze([...outcome.result.content]),
        ...(outcome.result.structuredContent ? { structuredContent: Object.freeze({ ...outcome.result.structuredContent }) } : {}),
        isError: outcome.result.isError,
        source: 'google' as const,
        account: v.account.id,
        expires_at: mark.expires_at,
      });
    }
    case 'unauthorized':
      markGoogleReconnectRequired(v.account.id, 'unauthorized');
      throw new PluginGoogleError('reconnect_required', 'This Google account must be reconnected.');
    case 'insufficient_scope':
      // Google refused a scope Timon believed granted: only a fresh consent fixes the token.
      throw scopeMissing(scope, v, call.server, needed, true);
    case 'rpc_error':
      if (outcome.code === -32601 || outcome.code === -32602) {
        throw new PluginGoogleError('invalid', `Google refused the call (JSON-RPC ${outcome.code}): check the tool name and its arguments.`, { service: call.server });
      }
      throw new PluginGoogleError('upstream', `Google failed the call (JSON-RPC ${outcome.code}).`, { service: call.server });
    case 'http':
      throw new PluginGoogleError('upstream', `Google answered HTTP ${outcome.status}.`, { service: call.server, status: outcome.status });
    case 'protocol':
      throw new PluginGoogleError('upstream', 'Google\'s answer could not be read.', { service: call.server });
  }
}

function open(scope: GoogleCallerScope): PluginGoogle {
  // No Google client in this install: the connector does not exist for plugins
  // either, exactly as when the module is off. A malformed pair stays visible
  // and refuses at the consent instead.
  if (googleAgentClientState().kind === 'none') return googleOff();
  return {
    async accounts() {
      return visible(scope).map((v) => viewOf(scope, v)).sort((a, b) => a.email.localeCompare(b.email));
    },
    async account(email: string) {
      if (typeof email !== 'string' || !EMAIL.test(email)) throw new PluginGoogleError('invalid', 'An email address is expected.');
      const lower = email.toLowerCase();
      const found = visible(scope).find((v) => v.account.email.toLowerCase() === lower);
      return found ? viewOf(scope, found) : undefined;
    },
    async requestScopes(request: PluginGoogleScopeRequest = {}) {
      if (!isRecord(request)) throw new PluginGoogleError('invalid', 'A scope request is an object.');
      if (request.email !== undefined && (typeof request.email !== 'string' || !EMAIL.test(request.email))) {
        throw new PluginGoogleError('invalid', 'An email address is expected.');
      }
      return consent(scope, requestedScopes(scope, request.scopes), request.email);
    },
    async callTool(call: PluginGoogleToolCall) {
      return callTool(scope, call);
    },
    async answerElicitation(id: string, answer: PluginGoogleElicitationAnswer) {
      if (typeof id !== 'string' || !isRecord(answer) || !['accept', 'decline', 'cancel'].includes(String(answer.action))) {
        throw new PluginGoogleError('invalid', 'An answer is `{ action: accept | decline | cancel, content? }`.');
      }
      if (answer.content !== undefined && !isRecord(answer.content)) throw new PluginGoogleError('invalid', '`content` is an object.');
      return answerPluginGoogleElicitation(id, answer, {
        pluginId: scope.pluginId, person: scope.person, userId: scope.ownerUserId,
      });
    },
  };
}

export const googlePluginApi: GooglePluginApi = { open };

/**
 * Relays the connector's account events to the plugins granted the account,
 * as `google.account.changed` and `google.retention.due`. The audience is
 * read when the event fires: on `removed` it is every plugin the account was
 * granted to, whose grants are dropped right after. Returns the unsubscriber.
 */
export function relayGoogleEventsToPlugins(): () => void {
  const offChanged = onGoogleAccountChanged((ev) => {
    const audience = googleAccountPlugins(ev.account);
    deliverPluginGoogleEvent(audience, { kind: 'google.account.changed', account: ev.account, change: ev.change });
    if (ev.change === 'removed') dropGooglePluginGrants(ev.account);
  });
  const offRetention = onGoogleRetentionDue((ev) => {
    deliverPluginGoogleEvent(googleAccountPlugins(ev.account), { kind: 'google.retention.due', account: ev.account, cutoff: ev.cutoff });
  });
  return () => { offChanged(); offRetention(); };
}

/**
 * The person withdraws an account from one plugin. That plugin alone hears
 * `removed`: for it the account is gone, and what it derived goes with it.
 */
export function withdrawGooglePluginGrant(account: string, plugin: string): boolean {
  if (!revokeGooglePluginGrant(account, plugin)) return false;
  deliverPluginGoogleEvent([plugin], { kind: 'google.account.changed', account, change: 'removed' });
  return true;
}

/**
 * The person clicked "Allow" on a plugin's request. When Google already
 * granted every scope asked, the account is granted to the plugin at once;
 * otherwise Google's consent opens, and the grant is written when it comes
 * back (`flow.ts`). The request is used up either way.
 */
export function approveGooglePluginConsent(request: GooglePluginConsentRequest, input: {
  connectedBy: string | null; returnTo?: string; returnPath?: OAuthReturnPath;
}): { authorize_url: string | null } {
  const lower = request.email?.toLowerCase();
  const known = lower ? listGoogleAccounts().find((a) => a.email.toLowerCase() === lower) : undefined;
  const have = new Set(known?.granted_scopes ?? []);
  if (!request.reconsent && known && known.state === 'connected' && request.scopes.every((s) => have.has(s))) {
    closeGooglePluginConsent(request.id);
    const previous = getGooglePluginGrant(known.id, request.plugin);
    const after = addGooglePluginGrant(known.id, request.plugin, request.scopes, input.connectedBy);
    if (!previous || previous.scopes.join(' ') !== after.scopes.join(' ')) {
      emitGoogleAccountChanged({ account: known.id, change: 'scopes_changed' });
    }
    return { authorize_url: null };
  }
  const started = startGoogleConsent({
    levels: known ? known.levels : NO_LEVELS,
    ...(request.email ? { loginHint: request.email } : {}),
    ...(known ? { accountId: known.id } : {}),
    connectedBy: input.connectedBy,
    pluginGrant: { pluginId: request.plugin, scopes: request.scopes },
    ...(input.returnTo ? { returnTo: input.returnTo } : {}),
    ...(input.returnPath ? { returnPath: input.returnPath } : {}),
  });
  closeGooglePluginConsent(request.id);
  return { authorize_url: started.authorize_url };
}
