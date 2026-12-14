/**
 * Module `@timon/google-connector` — agents' access to Gmail, Calendar and
 * Drive through Google's own remote MCP servers
 * (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md, docs/GOOGLE-CONNECTOR.md).
 *
 * This part owns the accounts: the OAuth client of the build (`client.ts`),
 * levels and scopes (`scopes.ts`), the consent (`flow.ts`), the sealed tokens
 * and their refresh (`accounts.ts`), the disconnect and the 30-day retention
 * of what agents read (`disconnect.ts`; the core `google-retention.ts`,
 * `google-purge.ts`), the routes; and `ctx.google`, the
 * plugin API (`plugin-api.ts`, `plugin-grants.ts`, `mcp-call.ts`,
 * `elicitations.ts`, `tools.ts`). The consent comes back
 * on the shared OAuth callback of `@timon/agents`, which hands Google's flows
 * to the completion registered here: switching the module off leaves a
 * pending consent with an explicit refusal, and stored accounts untouched.
 *
 * It also declares one MCP server per account and granted service
 * (`servers.ts`) and hands the relay their bearer; switched off, those servers
 * are left out of launches and their routes say the connector is off.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { ModuleManifest } from '../../kernel/registry.js';
import { registerGoogleMcpCredentials } from '../../mcp-google.js';
import { registerOAuthFlowCompletion } from '../../oauth.js';
import { registerGoogleAccountList, registerGoogleAccountResolver } from '../../google-content.js';
import { listGoogleAccounts } from './accounts.js';
import { registerGooglePluginApi } from '../../plugins/google-facade.js';
import { completeGoogleConsent } from './flow.js';
import { googlePluginApi, relayGoogleEventsToPlugins } from './plugin-api.js';
import { registerGoogleRoutes } from './routes.js';
import { googleMcpProvider, syncGoogleMcpServers } from './servers.js';
import { googleAgentClientState } from './client.js';

export const manifest: ModuleManifest = {
  name: '@timon/google-connector',
  tier: 'std',
  inject: ['http'],
};

export const name = manifest.name;
export const inject = manifest.inject;

export function apply(ctx: Context): void {
  // Read once at start: a malformed pair warns now, not at the first consent.
  googleAgentClientState();
  registerGoogleRoutes(ctx.http.router());
  ctx.effect(() => registerOAuthFlowCompletion('google', completeGoogleConsent));
  // A Google tool result names its account by the 8-hex prefix in its server's key.
  ctx.effect(() => registerGoogleAccountResolver((prefix) => listGoogleAccounts().find((a) => a.id.startsWith(prefix))?.id ?? null));
  // The retention sweep is the core's (`google-retention.ts`): it runs with this module off.
  ctx.effect(() => registerGoogleAccountList(() => listGoogleAccounts().map((a) => a.id)));
  ctx.effect(() => registerGoogleMcpCredentials(googleMcpProvider));
  // The accounts may have changed while the module was off (a client switch, a level lowered by hand).
  try {
    syncGoogleMcpServers();
  } catch (err) {
    console.warn(`[google-connector] MCP servers not synchronised at start (${(err as Error).name})`);
  }
  // `ctx.google` for third-party plugins: off with this module, every member answers `unavailable`.
  ctx.effect(() => registerGooglePluginApi(googlePluginApi));
  ctx.effect(() => relayGoogleEventsToPlugins());
}
