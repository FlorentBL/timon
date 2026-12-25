
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginWorkflow

> **PluginWorkflow** = `object`

Automations, API 10: routines (`routines:read` / `routines:write`),
pipelines (`pipelines:read` / `pipelines:write` / `pipelines:run`), workflow
runs (`workflows:read` / `workflows:run`), and the lifecycle events of all
four (`ctx.events.on`, with `events:subscribe` + a read permission), each with
its `origin`. What a plugin creates is owned by `plugin:<id>`. Errors carry a
`PluginAutomationErrorCode`.

The pipelines part (`ctx.pipelines`, the `pipelines:*` permissions and the
`pipeline_*` events) is deprecated: it keeps working, and Kanban pipelines
(`ctx.kanban.pipelines`) replace it.

## Properties

### agentName

> **agentName**: `string` \| `null`

The agent woken as the pilot of every run; `null` on a workflow nobody has assigned yet.

***

### createdAt

> **createdAt**: `number`

***

### description

> **description**: `string` \| `null`

***

### enabled

> **enabled**: `boolean`

***

### id

> **id**: `string`

***

### lastRun

> **lastRun**: [`PluginWorkflowRunSummary`](PluginWorkflowRunSummary.md) \| `null`

***

### name

> **name**: `string`

***

### project

> **project**: `string` \| `null`

***

### publishedVersion

> **publishedVersion**: `number` \| `null`

`null` until a version is published: such a workflow cannot be run.

***

### runCount

> **runCount**: `number`

***

### slug

> **slug**: `string`

***

### updatedAt

> **updatedAt**: `number`
