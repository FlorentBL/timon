
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderModelCache

> **ProviderModelCache** = `object`

The models a CLI itself lists for the account that is signed in, read from a local file it keeps (no
network: the catalogue is read synchronously, on the dispatch path). Slugs the profile does not name
yet, and the thinking levels each model accepts for THIS account. Null = the CLI has left nothing usable,
and the profile's own list serves. Only read for a profile that runs the CLI's own account, never for a
custom endpoint behind the same CLI.

`models()` is optional. When it returns a list, that list is the account's truth: it decides which models
exist (a model of the profile it does not name is dropped), their order, the default, their label and
context window; the profile only lends what Timon adds by slug (tier, preset label, thinking control). The
models the user added by hand, and the user's order, default and removals, still win. Without it, or when
it returns null, `slugs()` only appends what the profile does not name.

## Methods

### levels()

> **levels**(): `ReadonlyMap`\<`string`, readonly `string`[]\> \| `null`

#### Returns

`ReadonlyMap`\<`string`, readonly `string`[]\> \| `null`

***

### models()?

> `optional` **models**(): readonly [`ProviderCachedModel`](ProviderCachedModel.md)[] \| `null`

#### Returns

readonly [`ProviderCachedModel`](ProviderCachedModel.md)[] \| `null`

***

### slugs()

> **slugs**(): readonly `string`[] \| `null`

#### Returns

readonly `string`[] \| `null`
