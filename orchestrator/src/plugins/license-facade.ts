/**
 * `ctx.license`: what the licence in force allows, nothing of the licence itself.
 *
 * Read-only on purpose. How a licence is activated, installed, refreshed or
 * removed stays inside `license/`: no key, token, plan, machine name or expiry
 * comes out of here, and there is no `license_changed` event for plugins.
 */
import { capabilitiesPayload } from '../kernel/capabilities.js';
import { entitledTo } from '../license/capabilities.js';
import { licenseState } from '../license/runtime.js';
import { PluginAdminError, type AdminCallerScope } from './admin-support.js';

import type { PluginEdition } from './sdk-contract/edition.js';
export type { PluginEdition } from './sdk-contract/edition.js';

export type ScopedLicense = {
  edition(): PluginEdition;
  entitled(feature: string): boolean;
};

/**
 * `declared` is the manifest's `license.features`. `entitled` answers only for
 * one of them: a plugin cannot probe the licence for features it never
 * announced, and the loader has already refused it unless all of them are
 * granted — so an undeclared name is a programming error, said as one.
 */
export function licenseFor(scope: AdminCallerScope, declared: readonly string[] = []): ScopedLicense {
  return {
    edition() {
      return capabilitiesPayload().edition === 'expert' ? 'expert' : 'lite';
    },
    entitled(feature) {
      if (typeof feature !== 'string' || !declared.includes(feature)) {
        throw new PluginAdminError('invalid',
          `plugin \`${scope.pluginId}\`: licence feature ${JSON.stringify(String(feature)).slice(0, 80)} is not declared in its manifest — `
          + 'add it to `license.features` and reinstall the plugin.', 'feature_not_declared');
      }
      // Live, never cached: a revocation or an expiry takes effect at the next call.
      return entitledTo(licenseState(), feature);
    },
  };
}
