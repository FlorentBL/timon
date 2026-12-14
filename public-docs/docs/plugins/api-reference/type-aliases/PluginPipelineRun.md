
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginPipelineRun

> **PluginPipelineRun** = `object`

Automations, API 10: routines (`routines:read` / `routines:write`),
pipelines (`pipelines:read` / `pipelines:write` / `pipelines:run`), workflow
runs (`workflows:read` / `workflows:run`), and the lifecycle events of all
four (`ctx.events.on`, with `events:subscribe` + a read permission), each with
its `origin`. What a plugin creates is owned by `plugin:<id>`. Errors carry a
`PluginAutomationErrorCode`.

## Properties

### pipelineId

> **pipelineId**: `string`

***

### runId

> **runId**: `string`

***

### startedAt

> **startedAt**: `number`

***

### steps

> **steps**: `object`[]

#### stepId

> **stepId**: `string`

#### taskId

> **taskId**: `string`
