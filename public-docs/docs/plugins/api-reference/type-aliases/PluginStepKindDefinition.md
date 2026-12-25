
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginStepKindDefinition

> **PluginStepKindDefinition** = `object`

A step kind a plugin contributes (`kanban-pipelines:extend`): a job step the
daemon runs once the job's parts are complete, named `<plugin-id>:<id>`.
`run` is bounded by `timeoutMs` (default 60 s, at most 10 min); a throw, a
timeout or an output off `outputFields` is a `fail`.

## Properties

### configFields?

> `optional` **configFields?**: `Record`\<`string`, [`PluginStepField`](PluginStepField.md)\>

***

### description?

> `optional` **description?**: `string`

***

### id

> **id**: `string`

Local to the plugin: lowercase letters, digits, `-`, `_`.

***

### label

> **label**: `string`

***

### outputFields?

> `optional` **outputFields?**: `Record`\<`string`, [`PluginStepField`](PluginStepField.md)\>

***

### proofs?

> `optional` **proofs?**: `object`[]

The proofs a new step of this kind starts with in the editor; a local id is this plugin's.

#### field

> **field**: `string`

#### id

> **id**: `string`

***

### scope

> **scope**: `"job"`

Only `job` today.

***

### timeoutMs?

> `optional` **timeoutMs?**: `number`

***

### writesRemote?

> `optional` **writesRemote?**: `boolean`

The kind writes on a remote system. Only a person allows that, step by
step, by saving the pipeline in the editor: a plugin's own write of a
pipeline that adds or changes such a step is refused (`denied`), and a
step no person allowed fails instead of running.

## Methods

### run()

> **run**(`ctx`, `job`): [`PluginStepResult`](PluginStepResult.md) \| `Promise`\<[`PluginStepResult`](PluginStepResult.md)\>

#### Parameters

##### ctx

[`PluginStepRunContext`](PluginStepRunContext.md)

##### job

[`PluginStepJob`](PluginStepJob.md)

#### Returns

[`PluginStepResult`](PluginStepResult.md) \| `Promise`\<[`PluginStepResult`](PluginStepResult.md)\>
