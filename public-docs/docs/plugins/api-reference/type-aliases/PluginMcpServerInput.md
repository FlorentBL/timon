
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginMcpServerInput

> **PluginMcpServerInput** = `object`

## Properties

### description?

> `optional` **description?**: `string`

***

### name?

> `optional` **name?**: `string`

***

### transport

> **transport**: \{ `headers?`: `Record`\<`string`, `string`\>; `type`: `"http"`; `url`: `string`; \} \| \{ `path`: `string`; `plugin_id?`: `string`; `type`: `"plugin"`; \} \| \{ `args?`: `string`[]; `command`: `string`; `env?`: `Record`\<`string`, `string`\>; `type`: `"stdio"`; \}

`http`; `plugin` (API 22) for a route of this plugin's own; `stdio` only
for a superadmin's request. A `plugin` transport names no plugin: the
daemon takes the caller's id (a `plugin_id` read back from `get` is
accepted only when it is the caller's).
