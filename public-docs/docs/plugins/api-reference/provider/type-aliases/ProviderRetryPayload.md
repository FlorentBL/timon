
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderRetryPayload

> **ProviderRetryPayload** = `object`

Payload of a `provider_retry` event. `attempt` and `max` are null when the
 provider does not count (codex's `Reconnecting... waiting for network`).

## Properties

### attempt

> **attempt**: `number` \| `null`

***

### cause

> **cause**: `string`

The provider's own words for the failure it is retrying.

***

### delay\_ms

> **delay\_ms**: `number` \| `null`

Wait before the next attempt, when the provider announces it.

***

### kind

> **kind**: [`ProviderRetryKind`](ProviderRetryKind.md)

***

### max

> **max**: `number` \| `null`

***

### type

> **type**: *typeof* [`PROVIDER_RETRY`](../variables/PROVIDER_RETRY.md)
