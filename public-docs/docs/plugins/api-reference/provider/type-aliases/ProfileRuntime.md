
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProfileRuntime

> **ProfileRuntime** = `object`

What a dialect receives from a profile when building a spawn.
Built for that one spawn: `env` is resolved then, and nothing keeps it.

## Properties

### cmd

> **cmd**: `string`

***

### env

> **env**: `Record`\<`string`, `string`\>

Already-resolved env (`process.env`, vault, plugin resolver), to merge
 into `SpawnResult.env`. Empty for first-party profiles.

***

### id

> **id**: `string`

= `profile.id`, i.e. the exposed `Backend.name`.

***

### knownModels?

> `optional` **knownModels?**: readonly `string`[]

Slugs the profile itself lists. A discovery bounding its answer must not
 cut these: the catalogue keeps a static entry only if upstream lists it.

***

### minCliVersion?

> `optional` **minCliVersion?**: `string`

See `BackendProfile.minCliVersion`.

***

### providerConfig?

> `optional` **providerConfig?**: [`ProviderConfig`](ProviderConfig.md)
