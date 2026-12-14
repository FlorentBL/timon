
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTaskFilter

> **PluginTaskFilter** = `object`

Filter of `list`: all optional, all combined.

## Properties

### limit?

> `optional` **limit?**: `number`

***

### mirror?

> `optional` **mirror?**: `boolean`

***

### project?

> `optional` **project?**: `string`

Project slug, explicit or derived from the task's agent.

***

### status?

> `optional` **status?**: `string` \| `string`[]

One status, or a list: a task matching any of them is returned once. An empty list is `invalid`.
