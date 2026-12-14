
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTodoPromoteInput

> **PluginTodoPromoteInput** = `object`

What a plugin asks of a promotion: who runs the task, and a few of the knobs
of `POST /api/project-todo/:id/promote`. Nothing about the LLM or the
permission level, and the task's project is the idea's own.

## Properties

### agent

> **agent**: `string`

***

### base?

> `optional` **base?**: `string` \| `null`

Starting branch of a `code` task's worktree.

***

### pipeline?

> `optional` **pipeline?**: `"full"` \| `"code-self"` \| `"code-group"` \| `null`

***

### priority?

> `optional` **priority?**: `number`

***

### type?

> `optional` **type?**: `string`
