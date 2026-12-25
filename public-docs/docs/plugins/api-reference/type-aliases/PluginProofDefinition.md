
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginProofDefinition

> **PluginProofDefinition** = `object`

A proof a plugin contributes (`kanban-pipelines:extend`), named
`<plugin-id>:<id>`: it reads one output field of a plugin step, of
`fieldType`. `check` should be pure and quick: bounded by `timeoutMs`
(default 2 s, at most 10 s); a throw or a timeout means it does not hold.

## Properties

### description?

> `optional` **description?**: `string`

***

### fieldType

> **fieldType**: [`PluginPipelineFieldType`](PluginPipelineFieldType.md)

***

### id

> **id**: `string`

***

### label

> **label**: `string`

***

### settingsFields?

> `optional` **settingsFields?**: `Record`\<`string`, [`PluginStepField`](PluginStepField.md)\>

***

### timeoutMs?

> `optional` **timeoutMs?**: `number`

## Methods

### check()

> **check**(`value`, `settings`): `boolean` \| `Promise`\<`boolean`\>

#### Parameters

##### value

`unknown`

##### settings

`Record`\<`string`, [`PluginPipelineConfigValue`](PluginPipelineConfigValue.md)\>

#### Returns

`boolean` \| `Promise`\<`boolean`\>
