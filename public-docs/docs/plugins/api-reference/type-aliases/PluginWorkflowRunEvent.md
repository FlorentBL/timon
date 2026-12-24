
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginWorkflowRunEvent

> **PluginWorkflowRunEvent** = `Readonly`\<\{ `kind`: `"workflow_run_started"` \| `"workflow_run_cancelled"`; `origin`: `AutomationOrigin`; `run`: `Readonly`\<[`PluginWorkflowRun`](PluginWorkflowRun.md)\>; `runId`: `string`; `workflowId`: `string`; \}\>

Automations, API 10: routines (`routines:read` / `routines:write`),
pipelines (`pipelines:read` / `pipelines:write` / `pipelines:run`), workflow
runs (`workflows:read` / `workflows:run`), and the lifecycle events of all
four (`ctx.events.on`, with `events:subscribe` + a read permission), each with
its `origin`. What a plugin creates is owned by `plugin:<id>`. Errors carry a
`PluginAutomationErrorCode`.

The pipelines part (`ctx.pipelines`, the `pipelines:*` permissions and the
`pipeline_*` events) is deprecated: it keeps working, and Kanban pipelines
(`ctx.kanban.pipelines`) replace it.
