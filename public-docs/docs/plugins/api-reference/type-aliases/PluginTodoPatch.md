
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTodoPatch

> **PluginTodoPatch** = `object`

An edit of an idea, as `PATCH /api/project-todo/:id` takes it: the core
fields below, plus the fields of the plugins extending the notebook — e.g.
`resolution`, `public_note`, `duplicate_of` of `@timon/todo-outcomes`. A key
no one owns is refused (`invalid`).

## Indexable

> \[`extensionField`: `string`\]: `unknown`

## Properties

### author?

> `optional` **author?**: `string` \| `null`

***

### notes?

> `optional` **notes?**: `string` \| `null`

***

### progress?

> `optional` **progress?**: `TodoProgress`

***

### project?

> `optional` **project?**: `string` \| `null`

***

### status?

> `optional` **status?**: `"open"` \| `"done"`

`promoted` is not settable: an idea is promoted with its task.

***

### text?

> `optional` **text?**: `string`

***

### urgency?

> `optional` **urgency?**: `TodoUrgency` \| `null`
