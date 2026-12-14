
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginPermissionCatalog

> **PluginPermissionCatalog** = `object`

Every right of this install: the core's checks, then the surfaces and plugins that are active.

## Properties

### actions

> **actions**: [`PluginPermissionAction`](PluginPermissionAction.md)[]

***

### choices

> **choices**: [`PluginPermissionChoice`](PluginPermissionChoice.md)[]

API 16. Absent from an older host: an editor then shows the actions as checkboxes.

***

### plugins

> **plugins**: `object`[]

#### id

> **id**: `string`

#### kind

> **kind**: `string`[]

#### name

> **name**: `string`

#### tier

> **tier**: `string` \| `null`
