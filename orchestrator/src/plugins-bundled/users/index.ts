/**
 * Module `@timon/users` — accounts, sessions, and the login/setup routes.
 * Tier `core` since 05/11/2026: the person's own account cannot be switched
 * off. Administering several accounts (invitations, roles, groups, the audit
 * log) is the Multi-user plugin's, through the account provider seam.
 *
 * The legacy daemon-token still authenticates as superadmin for the CLI
 * and MCP (operator access). Spawned agents receive a per-mission
 * `api_tokens` row instead (`docs/MULTI-USER.md` §6).
 */
import type { Context } from '@deepseek-ai/cordis';
import type { ModuleManifest } from '../../kernel/registry.js';
import { BUNDLED_USER_ROUTES, registerRoutes } from './routes.js';
import { registerDeviceRoutes } from '../../users/devices-http.js';
import { recordExistingAppearance } from '../../appearance.js';
import { DEVICE_CONNECTION_SWEEP_MS } from '../../users/device-connections.js';
import { sweepDeviceConnections } from '../../users/devices.js';
import {
  closeUserConnections, LIVE_CONNECTION_SWEEP_MS, requestLiveConnectionSweep, sweepLiveConnections,
} from '../../users/live-connections.js';
import { onAccountChange } from '../../users/account-changes.js';
import { bus, type BusEvent } from '../../bus.js';

export const manifest: ModuleManifest = {
  name: '@timon/users',
  tier: 'core',
  inject: ['http', 'db'],
};

export const name = manifest.name;
export const inject = manifest.inject;

export function apply(ctx: Context): void {
  registerRoutes(ctx.http.router(), BUNDLED_USER_ROUTES);
  registerDeviceRoutes(ctx.http.router());
  // A device that expires or loses its owner while a terminal or an event
  // stream is open loses it too (revocation closes them at once).
  ctx.effect(() => {
    const timer = setInterval(() => { sweepDeviceConnections(); }, DEVICE_CONNECTION_SWEEP_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  });
  // Every stream, shell and extension channel an account holds open is
  // re-checked within `LIVE_CONNECTION_SWEEP_MS`, and right after what can
  // narrow an access: a licence change, an account leaving `active`.
  ctx.effect(() => {
    const timer = setInterval(() => { sweepLiveConnections(); }, LIVE_CONNECTION_SWEEP_MS);
    timer.unref?.();
    const onEvent = (ev: BusEvent): void => {
      if (ev.kind === 'license_changed') requestLiveConnectionSweep();
    };
    bus.on('event', onEvent);
    const offAccount = onAccountChange((change) => {
      if (change.status !== 'active') closeUserConnections(change.userId);
    });
    return () => { clearInterval(timer); bus.off('event', onEvent); offAccount(); };
  });
  recordExistingAppearance();
  console.warn('[users] daemon-token remains CLI/operator superadmin; agents receive a per-mission api_token');
}
