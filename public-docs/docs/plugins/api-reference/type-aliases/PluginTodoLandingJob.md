
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTodoLandingJob

> **PluginTodoLandingJob** = `object`

One job (integration branch) of an idea.

## Properties

### branch

> **branch**: `string`

***

### jobId?

> `optional` **jobId?**: `string`

Id of the job, the same in `/api/kanban/landings/:id`. Absent from an
 older host.

***

### prNumber

> **prNumber**: `number` \| `null`

***

### prUrl

> **prUrl**: `string` \| `null`

***

### state

> **state**: [`PluginTodoLandingState`](PluginTodoLandingState.md)
