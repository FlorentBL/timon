
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTodo

> **PluginTodo** = `object`

An idea of the TO DO notebook, as `ctx.kanban.todos` returns it.

## Properties

### attachment\_count

> **attachment\_count**: `number`

Number of files attached to the idea (`attachments.list` gives them). API 15.

***

### author

> **author**: `string` \| `null`

***

### created\_at

> **created\_at**: `number`

***

### done\_at

> **done\_at**: `number` \| `null`

***

### id

> **id**: `number`

***

### landing?

> `optional` **landing?**: [`PluginTodoLanding`](PluginTodoLanding.md) \| `null`

Where the branch of the idea's jobs stands, read-only: `null` when no job
 of the idea has an integration branch. Absent from an older host.

***

### links

> **links**: [`PluginTodoLink`](PluginTodoLink.md)[]

***

### notes

> **notes**: `string` \| `null`

***

### owner\_user\_id

> **owner\_user\_id**: `string` \| `null`

Account the idea belongs to; `plugin:<id>` when a plugin job created it.

***

### progress

> **progress**: `TodoProgress` \| `null`

***

### project

> **project**: `string` \| `null`

***

### promoted\_task\_id

> **promoted\_task\_id**: `string` \| `null`

***

### status

> **status**: `string`

`open`, `done` or `promoted` (a task was made from it).

***

### text

> **text**: `string`

***

### updated\_at

> **updated\_at**: `number`

***

### urgency

> **urgency**: `TodoUrgency` \| `null`
