
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: UsageCollector

> **UsageCollector** = (`options?`) => `Promise`\<[`AccountUsage`](AccountUsage.md) \| `null`\>

Probe a plugin supplies for a backend that has none (`usage.registerCollector`).
 Same contract as a dialect probe: `null` means "not applicable", a throw
 means "temporarily unavailable". `options.force` is a person's explicit
 refresh: skip any cache of your own.

## Parameters

### options?

[`UsageProbeOptions`](UsageProbeOptions.md)

## Returns

`Promise`\<[`AccountUsage`](AccountUsage.md) \| `null`\>
