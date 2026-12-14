
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderCachedModel

> **ProviderCachedModel** = `object`

One model as the CLI's own cache describes it for the signed-in account (`ProviderModelCache.models`).

## Properties

### contextWindow?

> `readonly` `optional` **contextWindow?**: `number`

Context window in tokens, when the cache gives one.

***

### isDefault?

> `readonly` `optional` **isDefault?**: `boolean`

The model the CLI picks when none is named. The lowest rank serves when no model says so.

***

### label?

> `readonly` `optional` **label?**: `string`

The name the CLI shows; the slug serves when absent.

***

### rank?

> `readonly` `optional` **rank?**: `number`

Position in the CLI's own list, lowest first. Models without one follow the ranked ones, in list order.

***

### slug

> `readonly` **slug**: `string`
