
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginBackendCatalog

> **PluginBackendCatalog** = `object`

The catalogue of backends, accounts and models, as the Providers page and the
agents' tools read it.

## Properties

### backends

> **backends**: `object`[]

#### account?

> `optional` **account?**: `object`

##### account.id

> **id**: `string`

##### account.name

> **name**: `string`

#### accountUsage

> **accountUsage**: `boolean`

#### brand?

> `optional` **brand?**: `string`

#### capabilities

> **capabilities**: [`BackendCapabilities`](BackendCapabilities.md)

#### custom?

> `optional` **custom?**: `boolean`

#### defaultModel

> **defaultModel**: `string` \| `null`

#### icon?

> `optional` **icon?**: `string`

#### id

> **id**: `string`

#### instanceOf?

> `optional` **instanceOf?**: `string`

#### label

> **label**: `string`

#### models

> **models**: [`CatalogModel`](CatalogModel.md)[]

#### modeUnavailable?

> `optional` **modeUnavailable?**: `object`

Modes left out of `supportedPermissionModes` on this machine, and why: `fenced` = Timon's isolation turns their judge off.

##### Index Signature

\[`mode`: `string`\]: `"fenced"`

#### nativeCompact?

> `optional` **nativeCompact?**: `boolean`

#### permissionModeApplied?

> `optional` **permissionModeApplied?**: `boolean`

#### permissionModel

> **permissionModel**: [`PermissionModel`](PermissionModel.md)

#### rateLimitReporting

> **rateLimitReporting**: [`RateLimitReporting`](RateLimitReporting.md)

#### remote?

> `optional` **remote?**: `boolean`

#### selfManagedPermissions?

> `optional` **selfManagedPermissions?**: `boolean`

#### sessionResumable

> **sessionResumable**: `boolean`

#### signedIn

> **signedIn**: `boolean` \| `null`

#### signInCommand?

> `optional` **signInCommand?**: `string`

#### signInThen?

> `optional` **signInThen?**: `string`

#### slugPrefixes?

> `optional` **slugPrefixes?**: `string`[]

#### subscription?

> `optional` **subscription?**: `object`

##### subscription.note

> **note**: `string`

##### subscription.planMaxToggle?

> `optional` **planMaxToggle?**: `boolean`

#### supportedPermissionModes?

> `optional` **supportedPermissionModes?**: `string`[]

#### thinkingControls?

> `optional` **thinkingControls?**: [`ReasoningControl`](ReasoningControl.md)\[`"type"`\][]

#### unverified?

> `optional` **unverified?**: `PluginBackendUnverified`[]

#### vendor?

> `optional` **vendor?**: `string`

***

### defaultBackend

> **defaultBackend**: `string` \| `null`

***

### modelBrands

> **modelBrands**: `object`[]

#### brand

> **brand**: `string`

#### match

> **match**: `string`
