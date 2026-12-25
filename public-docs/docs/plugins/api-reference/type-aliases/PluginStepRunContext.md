
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginStepRunContext

> **PluginStepRunContext** = `object`

What a step's `run` receives beside the job.

## Properties

### config

> **config**: `Record`\<`string`, [`PluginPipelineConfigValue`](PluginPipelineConfigValue.md)\>

The step's settings, as the pipeline sets them.

***

### signal

> **signal**: `AbortSignal`

Aborted when the step's time is up: stop and return.

***

### stepId

> **stepId**: `string`
