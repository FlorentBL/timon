
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginPipelineRunStartedEvent

> **PluginPipelineRunStartedEvent** = `Readonly`\<\{ `kind`: `"pipeline_run_started"`; `origin`: `AutomationOrigin`; `pipelineId`: `string`; `runId`: `string`; `steps`: `ReadonlyArray`\<`Readonly`\<\{ `stepId`: `string`; `taskId`: `string`; \}\>\>; \}\>

Automations, API 10: routines (`routines:read` / `routines:write`),
pipelines (`pipelines:read` / `pipelines:write` / `pipelines:run`), workflow
runs (`workflows:read` / `workflows:run`), and the lifecycle events of all
four (`ctx.events.on`, with `events:subscribe` + a read permission), each with
its `origin`. What a plugin creates is owned by `plugin:<id>`. Errors carry a
`PluginAutomationErrorCode`.
