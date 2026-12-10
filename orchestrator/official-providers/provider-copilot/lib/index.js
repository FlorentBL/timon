// @ts-check
/**
 * GitHub Copilot CLI as an official provider plugin, written against `ctx.provider` and nothing
 * else (`docs/PROVIDERS-SDK.md` § 11.1, § 12.1). It ships in the release, is loaded the way a
 * third party's plugin is, and its files are vouched for by the signed inventory.
 *
 * It brings the dialect, what it declares, and the `copilot` profile (`lib/profile.js`: fallback
 * models, `envFrom` for `COPILOT_HOME` / `GH_HOST`), under the id every installation already names.
 *
 * Timon's `auto` is Copilot's assisted approval, which only a recent CLI has (`lib/assisted.js`).
 * The provider registers with `auto` declared, so an agent in `auto` is not dropped to `plan` while
 * the first version check runs, and is replaced in one step when a check says the installed CLI is
 * too old (or, after an update, that it has the judge again).
 */
import { createCopilotProvider } from './copilot.js'
import { COPILOT_PROFILE } from './profile.js'
import { MODES_WITH_JUDGE, MODES_WITHOUT_JUDGE, createAssistedApprovalProbe } from './assisted.js'

export const name = 'provider-copilot'

/** @param {import('@timon-ai/sdk/provider').ProviderPluginContext} ctx */
export function apply(ctx) {
  /** @type {import('@timon-ai/sdk/provider').NativeProviderDefinition | null} */
  let definition = null
  const judge = createAssistedApprovalProbe(ctx.provider, {
    onChange(available) {
      if (!definition) return
      const supportedModes = available ? MODES_WITH_JUDGE : MODES_WITHOUT_JUDGE
      definition = { ...definition, permission: { ...definition.permission, supportedModes } }
      try {
        ctx.provider.replaceProvider(definition)
      } catch (err) {
        // The plugin may have been unloaded meanwhile: the next load checks again.
        ctx.log.warn(`could not update the permission modes Copilot offers: ${err instanceof Error ? err.message : String(err)}`)
      }
    },
  })
  definition = createCopilotProvider(ctx.provider, { judge })
  ctx.provider.registerProvider(definition)
  ctx.provider.registerProductProfile(COPILOT_PROFILE)
  void judge.available().catch(() => {})
}
