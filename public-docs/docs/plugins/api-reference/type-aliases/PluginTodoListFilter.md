
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTodoListFilter

> **PluginTodoListFilter** = `object`

Filter of `ctx.kanban.todos.list`. `limit` is 200 at most, and 200 by default.

## Properties

### landing?

> `optional` **landing?**: [`PluginTodoLandingState`](PluginTodoLandingState.md)

Ideas whose `landing.state` is this one. Ignored by an older host.

***

### limit?

> `optional` **limit?**: `number`

***

### progress?

> `optional` **progress?**: `TodoProgress`

***

### project?

> `optional` **project?**: `string`

***

### status?

> `optional` **status?**: `"open"` \| `"done"` \| `"promoted"`

***

### urgency?

> `optional` **urgency?**: `TodoUrgency`
