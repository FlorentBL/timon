
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginKanbanPipelines

> **PluginKanbanPipelines** = `object`

`ctx.kanban.pipelines`.

## Methods

### create()

> **create**(`input`): `Promise`\<[`PluginKanbanPipeline`](PluginKanbanPipeline.md)\>

`kanban-pipelines:write`. Owned by this plugin.

#### Parameters

##### input

[`PluginKanbanPipelineInput`](PluginKanbanPipelineInput.md)

#### Returns

`Promise`\<[`PluginKanbanPipeline`](PluginKanbanPipeline.md)\>

***

### delete()

> **delete**(`id`): `Promise`\<`boolean`\>

`kanban-pipelines:write`. `false` for one this plugin cannot see.

#### Parameters

##### id

`string`

#### Returns

`Promise`\<`boolean`\>

***

### duplicate()

> **duplicate**(`id`, `input?`): `Promise`\<[`PluginKanbanPipeline`](PluginKanbanPipeline.md)\>

`kanban-pipelines:write`. From a built-in or one this plugin owns; the copy is this plugin's.

#### Parameters

##### id

`string`

##### input?

###### id?

`string`

###### name?

`string`

#### Returns

`Promise`\<[`PluginKanbanPipeline`](PluginKanbanPipeline.md)\>

***

### get()

> **get**(`id`): `Promise`\<[`PluginKanbanPipeline`](PluginKanbanPipeline.md) \| `undefined`\>

`kanban-pipelines:read`. `undefined` when unknown or another owner's.

#### Parameters

##### id

`string`

#### Returns

`Promise`\<[`PluginKanbanPipeline`](PluginKanbanPipeline.md) \| `undefined`\>

***

### list()

> **list**(): `Promise`\<[`PluginKanbanPipeline`](PluginKanbanPipeline.md)[]\>

`kanban-pipelines:read`: the built-ins, then this plugin's own.

#### Returns

`Promise`\<[`PluginKanbanPipeline`](PluginKanbanPipeline.md)[]\>

***

### registerProof()

> **registerProof**(`proof`): () => `void`

`kanban-pipelines:extend`. Returns the disposer; the proof also goes when the plugin unloads.

#### Parameters

##### proof

[`PluginProofDefinition`](PluginProofDefinition.md)

#### Returns

() => `void`

***

### registerStepKind()

> **registerStepKind**(`kind`): () => `void`

`kanban-pipelines:extend`. Returns the disposer; the kind also goes when the plugin unloads.

#### Parameters

##### kind

[`PluginStepKindDefinition`](PluginStepKindDefinition.md)

#### Returns

() => `void`

***

### update()

> **update**(`id`, `patch`): `Promise`\<[`PluginKanbanPipeline`](PluginKanbanPipeline.md)\>

`kanban-pipelines:write`. One this plugin owns.

#### Parameters

##### id

`string`

##### patch

[`PluginKanbanPipelinePatch`](PluginKanbanPipelinePatch.md)

#### Returns

`Promise`\<[`PluginKanbanPipeline`](PluginKanbanPipeline.md)\>
