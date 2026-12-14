
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginPipelineEvent

> **PluginPipelineEvent** = `Readonly`\<\{ `kind`: `"pipeline_created"` \| `"pipeline_updated"` \| `"pipeline_deleted"`; `origin`: `AutomationOrigin`; `pipeline`: `Readonly`\<[`PluginPipeline`](PluginPipeline.md) \| [`PluginOwnPipeline`](PluginOwnPipeline.md)\>; `pipelineId`: `string`; \}\>

Automations, API 10: routines (`routines:read` / `routines:write`),
pipelines (`pipelines:read` / `pipelines:write` / `pipelines:run`), workflow
runs (`workflows:read` / `workflows:run`), and the lifecycle events of all
four (`ctx.events.on`, with `events:subscribe` + a read permission), each with
its `origin`. What a plugin creates is owned by `plugin:<id>`. Errors carry a
`PluginAutomationErrorCode`.
