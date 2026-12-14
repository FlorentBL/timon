
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginConnection

> **PluginConnection** = `object`

Stored connection configuration contains secret references, not credentials.

## Properties

### config

> `readonly` **config**: [`PluginJsonObject`](PluginJsonObject.md)

***

### id

> `readonly` **id**: `string`

***

### identity

> `readonly` **identity**: [`PluginIntegrationIdentity`](PluginIntegrationIdentity.md)

***

### pluginId

> `readonly` **pluginId**: `string`

***

### secretRefs

> `readonly` **secretRefs**: `Readonly`\<`Record`\<`string`, `string`\>\>

***

### transport

> `readonly` **transport**: `string`

Qualified transport registration id: `<plugin>:<name>@<version>`.
