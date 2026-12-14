
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTaskPatch

> **PluginTaskPatch** = `object`

## Properties

### agent?

> `optional` **agent?**: `string`

Assign the task to another agent (a delegation, like the field at creation).

***

### clearScheduledAt?

> `optional` **clearScheduledAt?**: `boolean`

***

### deps?

> `optional` **deps?**: `string`[]

***

### description?

> `optional` **description?**: `string` \| `null`

***

### priority?

> `optional` **priority?**: `number`

***

### scheduledAt?

> `optional` **scheduledAt?**: `number` \| `null`

***

### status?

> `optional` **status?**: `string`

`PENDING`, `IN_PROGRESS`, `DONE` or `BLOCKED` on a mirror task. On a task
that runs: `PENDING` only (re-queue) — closing goes through `done` /
`block`, which ask for the comment or the reason. A re-queue obeys the same
crash-loop rule as an agent's.

***

### title?

> `optional` **title?**: `string`

***

### type?

> `optional` **type?**: `string`
