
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

### register()

> **register**(`fn`): [`PluginPermissionSourceHandle`](PluginPermissionSourceHandle.md)

#### Parameters

##### fn

(`userId`) => readonly `string`[]

#### Returns

[`PluginPermissionSourceHandle`](PluginPermissionSourceHandle.md)
