
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: AccountUsage

> **AccountUsage** = `object`

Quota shapes carried by `ctx.usage` / `clientCtx.usage`.

## Properties

### extra

> **extra**: \{ `currency?`: `string`; `disabled_reason?`: `string` \| `null`; `is_enabled`: `boolean`; `monthly_limit`: `number`; `used_credits`: `number`; `utilization`: `number`; \} \| `null`

Billed overage past the subscription, if the provider exposes one.

***

### modelGroups?

> `optional` **modelGroups?**: `Record`\<`string`, `string`\>

Which quota group each model belongs to, by model slug (the id a turn is
launched with), for the models the provider could place. A model missing
here has no known group: a limit it hits then blocks the whole backend,
as for a provider with no groups. Optional: a probe that does not set it
behaves exactly as before.

***

### windows

> **windows**: `Record`\<`string`, [`UsageWindow`](UsageWindow.md) \| `null`\>
