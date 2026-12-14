
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: UsageStrategy

> **UsageStrategy** = `object`

Account consumption; absent = the provider exposes none (never zero).

## Methods

### probe()

> **probe**(`profile?`, `options?`): `Promise`\<[`AccountUsage`](AccountUsage.md) \| `null`\>

`profile` says whether the probe applies (a third-party endpoint behind the same CLI has no such quota).

#### Parameters

##### profile?

[`ProfileRuntime`](ProfileRuntime.md)

##### options?

[`UsageProbeOptions`](UsageProbeOptions.md)

#### Returns

`Promise`\<[`AccountUsage`](AccountUsage.md) \| `null`\>
