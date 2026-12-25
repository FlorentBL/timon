
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginKanbanPipeline

> **PluginKanbanPipeline** = `object`

A Kanban pipeline as a plugin reads it: a built-in, or one this plugin owns.
`version` grows with every change; `update` takes the version it was made
from to refuse a silent overwrite.

## Properties

### builtin

> **builtin**: `boolean`

***

### createdAt

> **createdAt**: `number` \| `null`

***

### id

> **id**: `string`

***

### mine

> **mine**: `boolean`

Owned by this plugin: `update`, `duplicate` into and `delete` reach it.

***

### name

> **name**: `string`

***

### plugins?

> `optional` **plugins?**: `Record`\<`string`, \{ `plugin`: `string`; `version`: `string`; \}\>

Which plugin, at which version, provides each plugin kind and proof it names.

***

### remoteWrites?

> `optional` **remoteWrites?**: `object`

Who allowed the pipeline to write on a remote, when a step does, and the
remote-writing steps that decision covers. Always a person (or the
operator): a plugin never allows a remote write.

#### at

> **at**: `number`

#### name

> **name**: `string`

#### steps?

> `optional` **steps?**: `string`[]

#### userId

> **userId**: `string` \| `null`

***

### steps

> **steps**: [`PluginPipelineStepDefinition`](PluginPipelineStepDefinition.md)[]

***

### updatedAt

> **updatedAt**: `number` \| `null`

***

### version

> **version**: `number`
