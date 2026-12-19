// @ts-check
/**
 * Kimi Code as an official provider plugin, written against `ctx.provider` and nothing else
 * (`docs/PROVIDERS-SDK.md` § 11.1, § 12.1). The agent is a row handed to the daemon's ACP runtime
 * (`agent.js`), its profile is in `profile.js`, the version floor in `version.js`. It sits beside the
 * `kimi` profile (`provider-kimi`, Claude Code on Moonshot's API), which it leaves as it is.
 */
import { KIMI_CODE_AGENT, KIMI_SUPPORTED_MODES } from './agent.js';
import { KIMI_CODE_PROFILE } from './profile.js';
import { createKimiCodeUsage } from './usage.js';
import { withMinimumVersion } from './version.js';

export const name = 'provider-kimi-code';

/** @param {import('@timon-ai/sdk/provider').ProviderPluginContext} ctx */
export function apply(ctx) {
  const definition = ctx.provider.runtime.acp.defineProvider(ctx.provider, KIMI_CODE_AGENT);
  // An ACP row has no field for the modes it is offered in (Auto is left out, `agent.js`), nor for the
  // plan usage, which Kimi Code reports outside the protocol (`usage.js`).
  const offered = {
    ...definition,
    permission: { ...definition.permission, supportedModes: [...KIMI_SUPPORTED_MODES] },
    usage: createKimiCodeUsage(ctx.provider).usage,
  };
  ctx.provider.registerProvider(withMinimumVersion(offered, ctx.provider, KIMI_CODE_AGENT.binary.names[0] ?? 'kimi'));
  ctx.provider.registerProductProfile(KIMI_CODE_PROFILE);
}
