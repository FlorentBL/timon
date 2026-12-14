
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginRoutineInput

> **PluginRoutineInput** = `object`

Automations, API 10: routines (`routines:read` / `routines:write`),
pipelines (`pipelines:read` / `pipelines:write` / `pipelines:run`), workflow
runs (`workflows:read` / `workflows:run`), and the lifecycle events of all
four (`ctx.events.on`, with `events:subscribe` + a read permission), each with
its `origin`. What a plugin creates is owned by `plugin:<id>`. Errors carry a
`PluginAutomationErrorCode`.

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

### taskType?

> `optional` **taskType?**: `TaskType`

Default `chore`.
