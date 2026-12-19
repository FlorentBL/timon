
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTaskInput

> **PluginTaskInput** = `object`

A new task, aligned on `kanban_add`. `agent` is required unless `mirror`.
`scheduledAt` is a Unix timestamp in MILLISECONDS.

## Properties

### agent?

> `optional` **agent?**: `string`

Agent that will run it. Optional for a mirror task (a label is stored).

***

### backend?

> `optional` **backend?**: `string` \| `null`

***

### base?

> `optional` **base?**: `string` \| `null`

Git branch a `code` task's worktree starts from.

***

### deps?

> `optional` **deps?**: `string`[]

***

### description?

> `optional` **description?**: `string` \| `null`

***

### extraAllowedTools?

> `optional` **extraAllowedTools?**: `string`[]

Tools the agent already holds; none it lacks.

***

### extraMcp?

> `optional` **extraMcp?**: `string`[]

MCP servers the agent already declares; none the agent lacks.

***

### extraSkills?

> `optional` **extraSkills?**: `string`[]

***

### fallbackBackend?

> `optional` **fallbackBackend?**: `string` \| `null`

Explicit fallback for THIS task; `none` refuses any automatic fallback.

***

### fallbackModel?

> `optional` **fallbackModel?**: `string` \| `null`

***

### groupId?

> `optional` **groupId?**: `string` \| `null`

***

### mirror?

> `optional` **mirror?**: `boolean`

Make the task the inert image of an external ticket: never dispatched, its
closure chains no review, doc or wake-up. Set at creation, never changed.
Not combinable with `groupId`, `todoId`, `pipeline`, `base` or overrides.

***

### model?

> `optional` **model?**: `string` \| `null`

LLM for this task; the backend must be registered, the model fit it.

***

### permissionMode?

> `optional` **permissionMode?**: `string` \| `null`

Judged against the assigned agent's own mode: never above it.

***

### pipeline?

> `optional` **pipeline?**: `string` \| `null`

`full` (default), `code-self` or `code-group`.

***

### planGroup?

> `optional` **planGroup?**: `string` \| `null`

Group of the series plan (≤ 60 chars): the task and the chain
 after it resolve their LLM and fallback on the group's rules first.

***

### priority?

> `optional` **priority?**: `number`

***

### project?

> `optional` **project?**: `string` \| `null`

***

### remote?

> `optional` **remote?**: [`PluginRemoteOrigin`](PluginRemoteOrigin.md)

API 32 — the task is placed by another machine (`PluginRemoteOrigin`).
Its missions, and those of the review, merge and iterations chained after
it, run as remote missions (see `PluginMissionInput.remote`). A launch
this machine cannot fence fully blocks the task with the cause, rather
than running it unfenced. Set at creation, never changed; not on a mirror.

***

### scheduledAt?

> `optional` **scheduledAt?**: `number` \| `null`

***

### silentReturn?

> `optional` **silentReturn?**: `boolean`

The work return never goes up to the orchestrator.

***

### strictAgent?

> `optional` **strictAgent?**: `boolean`

The task runs on `agent` or not at all: never handed to the role's holder,
no agent created for it, and its review, merge, doc and iterations only go
to agents the project already has. Always on for a task a job creates; set
it to get the same from an account's call. Fixed at creation. Not on a
mirror task.

***

### title

> **title**: `string`

***

### todoId?

> `optional` **todoId?**: `number`

TO DO idea this task works on; only an idea the caller owns.

***

### type?

> `optional` **type?**: `string`
