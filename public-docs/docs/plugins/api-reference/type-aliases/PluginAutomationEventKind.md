
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAutomationEventKind

> **PluginAutomationEventKind** = `"routine_created"` \| `"routine_updated"` \| `"routine_deleted"` \| `"trigger_created"` \| `"trigger_updated"` \| `"trigger_removed"` \| `"pipeline_created"` \| `"pipeline_updated"` \| `"pipeline_deleted"` \| `"pipeline_run_started"` \| `"workflow_run_started"` \| `"workflow_run_cancelled"`

Automations, API 10: routines (`routines:read` / `routines:write`),
pipelines (`pipelines:read` / `pipelines:write` / `pipelines:run`), workflow
runs (`workflows:read` / `workflows:run`), and the lifecycle events of all
four (`ctx.events.on`, with `events:subscribe` + a read permission), each with
its `origin`. What a plugin creates is owned by `plugin:<id>`. Errors carry a
`PluginAutomationErrorCode`.
