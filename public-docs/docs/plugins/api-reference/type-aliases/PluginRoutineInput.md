
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginRoutineInput

> **PluginRoutineInput** = `object`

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

### agent

> **agent**: `string`

An existing agent: the routine opens its tasks for it.

***

### cron

> **cron**: `string`

***

### enabled?

> `optional` **enabled?**: `boolean`

Default `true`.

***

### name

> **name**: `string`

***

### project?

> `optional` **project?**: `string` \| `null`

An existing project slug.

***

### prompt

> **prompt**: `string`

***

### strictAgent?

> `optional` **strictAgent?**: `boolean`

Its tasks run on `agent` or not at all: roles.json never hands them to
the holder of their role. The agent is judged as the dispatcher judges a
strict task (the project's orchestrator is accepted, the holder of another
role is not), at the save and again at each tick. Default `false`.

***

### taskType?

> `optional` **taskType?**: `TaskType`

Default `chore`.
