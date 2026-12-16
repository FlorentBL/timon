
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTask

> **PluginTask** = `object`

A task as a plugin reads it: the board's row, plus its links to other systems.

## Properties

### agent\_name

> **agent\_name**: `string`

***

### attachment\_count

> **attachment\_count**: `number`

Files attached to the task, its verification root's included (an
 iteration works with them). The files themselves stay behind the HTTP
 routes `/api/tasks/:id/attachments`.

***

### base\_branch

> **base\_branch**: `string` \| `null`

***

### blocked\_reason

> **blocked\_reason**: `string` \| `null`

***

### created\_at

> **created\_at**: `number`

***

### deps

> **deps**: `string`

JSON array of task ids, as the board stores it.

***

### description

> **description**: `string` \| `null`

***

### done\_comment

> **done\_comment**: `string` \| `null`

***

### done\_summary

> **done\_summary**: `string` \| `null`

***

### group\_id

> **group\_id**: `string` \| `null`

***

### id

> **id**: `string`

***

### iteration

> **iteration**: `number`

Review iteration, 1-based.

***

### links

> **links**: [`PluginTaskLink`](PluginTaskLink.md)[]

***

### merged\_commit\_sha

> **merged\_commit\_sha**: `string` \| `null`

***

### mirror

> **mirror**: `boolean`

Inert image of an external ticket: never dispatched.

***

### owner\_user\_id

> **owner\_user\_id**: `string` \| `null`

Account the task belongs to; `plugin:<id>` when a plugin job created it.

***

### parent\_task\_id

> **parent\_task\_id**: `string` \| `null`

Task this one was created for (a review or merge points at its code task); `null` for a root.

***

### pipeline

> **pipeline**: `string` \| `null`

***

### plan\_group

> **plan\_group**: `string` \| `null`

Group of the series plan this task belongs to; `null` = none.

***

### priority

> **priority**: `number`

***

### project

> **project**: `string` \| `null`

Explicit project slug; `null` = derived from the agent.

***

### scheduled\_at

> **scheduled\_at**: `number` \| `null`

***

### status

> **status**: `"PENDING"` \| `"IN_PROGRESS"` \| `"DONE"` \| `"BLOCKED"`

***

### title

> **title**: `string`

***

### todo\_id

> **todo\_id**: `number` \| `null`

***

### type

> **type**: `string`

***

### updated\_at

> **updated\_at**: `number`

***

### verification\_root\_id

> **verification\_root\_id**: `string` \| `null`

Head of the verification chain this task belongs to; `null` when it heads none.
