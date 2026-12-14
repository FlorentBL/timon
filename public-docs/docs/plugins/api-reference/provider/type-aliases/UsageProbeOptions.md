
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: UsageProbeOptions

> **UsageProbeOptions** = `object`

How a usage probe is asked. `force` is a person's explicit refresh (the ↻ of
a gauge): the probe skips its own cache, a cached failure included, and asks
the provider again. Polling never sets it — the cache is what keeps a
provider's usage endpoint from answering 429. A probe that ignores the
option stays correct, only slower to show a fresh figure.

## Properties

### force?

> `optional` **force?**: `boolean`
