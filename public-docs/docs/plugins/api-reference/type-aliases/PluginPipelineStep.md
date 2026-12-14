
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginPipelineStep

> **PluginPipelineStep** = `object`

A step as a plugin writes it.

## Properties

### agent

> **agent**: `string`

An existing agent.

***

### deps\_on?

> `optional` **deps\_on?**: `string`[]

Ids of the steps that must be done first.

***

### id

> **id**: `string`

Lower-case letters, digits, `.`, `_`, `-`; unique in the pipeline.

***

### priority?

> `optional` **priority?**: `number`

1 to 5, default 3.

***

### prompt

> **prompt**: `string`

The task's description; `{{input.key}}` is replaced by the run's input.

***

### type?

> `optional` **type?**: `TaskType`

Default `chore`.
