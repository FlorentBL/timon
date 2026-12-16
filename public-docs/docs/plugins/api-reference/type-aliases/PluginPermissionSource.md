
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginPermissionSource

> **PluginPermissionSource** = `object`

API 15 — the source of the accounts' rights (`ctx.permissionSource`, sensitive
permission `accounts:permissions-source`, signed plugins only). The core keeps
the evaluation; the source only answers "which rights does this account
hold", synchronously, from the plugin's own data. A source that throws grants
nothing. One source at a time; it is released when the plugin unloads.

## Methods

### catalog()

> **catalog**(): [`PluginPermissionCatalog`](PluginPermissionCatalog.md)

The rights a role may grant on this install, read live: a module switched off drops out.

#### Returns

[`PluginPermissionCatalog`](PluginPermissionCatalog.md)

***

### explain()

> **explain**(`grants`, `request`): [`PluginPermissionExplanation`](PluginPermissionExplanation.md)

API 31 — explains how the core's evaluator answers `request` for an
account holding `grants` (the list flattened from its roles and groups):
wildcards, `own` and `:all` scopes, a deny that wins. Pure: it reads no
account and no database, only the list it is given, so a role editor shows
effective rights without copying the evaluator. A superadmin holds every
right without going through it. Needs no registered source.

At most 5000 grants of at most 200 characters each; a request that is not
a right (empty, spaces, a deny `-x`) and any other input are refused with
an `invalid` error. Absent on an older host: test `typeof` or declare 31.

#### Parameters

##### grants

readonly `string`[]

##### request

`string`

#### Returns

[`PluginPermissionExplanation`](PluginPermissionExplanation.md)

***

### explainAll()

> **explainAll**(`grants`, `requests`): [`PluginPermissionExplanation`](PluginPermissionExplanation.md)[]

API 31 — `explain` for up to 1000 requests at once, in their order: one reading of the list.

#### Parameters

##### grants

readonly `string`[]

##### requests

readonly `string`[]

#### Returns

[`PluginPermissionExplanation`](PluginPermissionExplanation.md)[]

***

### register()

> **register**(`fn`): [`PluginPermissionSourceHandle`](PluginPermissionSourceHandle.md)

#### Parameters

##### fn

(`userId`) => readonly `string`[]

#### Returns

[`PluginPermissionSourceHandle`](PluginPermissionSourceHandle.md)
