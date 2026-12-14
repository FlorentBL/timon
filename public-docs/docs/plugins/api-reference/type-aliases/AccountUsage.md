
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: AccountUsage

> **AccountUsage** = `object`

Quota shapes carried by `ctx.usage` / `clientCtx.usage`.

## Properties

### extra

> **extra**: \{ `currency?`: `string`; `disabled_reason?`: `string` \| `null`; `is_enabled`: `boolean`; `monthly_limit`: `number`; `used_credits`: `number`; `utilization`: `number`; \} \| `null`

Billed overage past the subscription, if the provider exposes one.

***

### windows

> **windows**: `Record`\<`string`, [`UsageWindow`](UsageWindow.md) \| `null`\>
