
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginUserConnectionPatch

> **PluginUserConnectionPatch** = `object`

Per-user connections of a plugin-declared type, available from apiVersion 7.

## Properties

### allowPrivateNetwork?

> `optional` **allowPrivateNetwork?**: `boolean`

***

### config?

> `optional` **config?**: [`PluginJsonObject`](PluginJsonObject.md)

Replaces the configuration as a whole.

***

### enabled?

> `optional` **enabled?**: `boolean`

***

### label?

> `optional` **label?**: `string`

***

### secrets?

> `optional` **secrets?**: `Record`\<`string`, `string` \| `null`\>

Omit a key to keep it. Use null to clear an optional key.

***

### url?

> `optional` **url?**: `string`
