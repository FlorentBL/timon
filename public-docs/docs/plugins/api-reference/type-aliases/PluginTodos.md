
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTodos

> **PluginTodos** = `object`

`ctx.kanban.todos`: the notebook as the CALLER sees it (see `PluginContext`).

## Properties

### attachments

> **attachments**: `object`

The files attached to an idea the caller sees (`not_found` otherwise):
`list` and `read` need `todos:read`, `add` and `remove` `todos:write`. They
go with the idea when it is deleted, and a promotion copies them into the
task. API 15.

#### add()

> **add**(`todoId`, `file`): `Promise`\<[`PluginTodoAttachment`](PluginTodoAttachment.md)\>

##### Parameters

###### todoId

`number`

###### file

[`PluginTodoAttachmentInput`](PluginTodoAttachmentInput.md)

##### Returns

`Promise`\<[`PluginTodoAttachment`](PluginTodoAttachment.md)\>

#### list()

> **list**(`todoId`): `Promise`\<[`PluginTodoAttachment`](PluginTodoAttachment.md)[]\>

Oldest first.

##### Parameters

###### todoId

`number`

##### Returns

`Promise`\<[`PluginTodoAttachment`](PluginTodoAttachment.md)[]\>

#### read()

> **read**(`todoId`, `attachmentId`): `Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

The file's bytes; `not_found` when there is no such file.

##### Parameters

###### todoId

`number`

###### attachmentId

`string`

##### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

#### remove()

> **remove**(`todoId`, `attachmentId`): `Promise`\<`boolean`\>

`false` when there was no such file.

##### Parameters

###### todoId

`number`

###### attachmentId

`string`

##### Returns

`Promise`\<`boolean`\>

***

### links

> **links**: `object`

#### findByRef()

> **findByRef**(`provider`, `ref`): `Promise`\<[`PluginTodo`](PluginTodo.md) \| `undefined`\>

The idea a ticket points at, `undefined` when none or not visible.

##### Parameters

###### provider

`string`

###### ref

`string`

##### Returns

`Promise`\<[`PluginTodo`](PluginTodo.md) \| `undefined`\>

#### list()

> **list**(`todoId`): `Promise`\<[`PluginTodoLink`](PluginTodoLink.md)[]\>

##### Parameters

###### todoId

`number`

##### Returns

`Promise`\<[`PluginTodoLink`](PluginTodoLink.md)[]\>

#### remove()

> **remove**(`todoId`, `provider`, `ref`): `Promise`\<`boolean`\>

##### Parameters

###### todoId

`number`

###### provider

`string`

###### ref

`string`

##### Returns

`Promise`\<`boolean`\>

#### set()

> **set**(`todoId`, `link`): `Promise`\<[`PluginTodoLink`](PluginTodoLink.md)\>

Ties the idea to a ticket, or refreshes url/label of that tie.

##### Parameters

###### todoId

`number`

###### link

[`PluginTodoLinkInput`](PluginTodoLinkInput.md)

##### Returns

`Promise`\<[`PluginTodoLink`](PluginTodoLink.md)\>

## Methods

### close()

> **close**(`id`): `Promise`\<[`PluginTodo`](PluginTodo.md)\>

Progress `done`. A promoted idea comes back unchanged: its chain closes it.

#### Parameters

##### id

`number`

#### Returns

`Promise`\<[`PluginTodo`](PluginTodo.md)\>

***

### create()

> **create**(`input`, `links?`): `Promise`\<\{ `created`: `boolean`; `item`: [`PluginTodo`](PluginTodo.md); \}\>

New idea with its links, in one transaction. A link already tied to an
 idea the caller sees returns that idea with `created: false`; tied to an
 idea it cannot see, `conflict`.

#### Parameters

##### input

[`PluginTodoInput`](PluginTodoInput.md)

##### links?

readonly [`PluginTodoLinkInput`](PluginTodoLinkInput.md)[]

#### Returns

`Promise`\<\{ `created`: `boolean`; `item`: [`PluginTodo`](PluginTodo.md); \}\>

***

### delete()

> **delete**(`id`): `Promise`\<`void`\>

Deletes the idea and its links. `todo_deleted` follows, with this plugin
 as `origin`. `not_found` when the caller does not see it.

#### Parameters

##### id

`number`

#### Returns

`Promise`\<`void`\>

***

### get()

> **get**(`id`): `Promise`\<[`PluginTodo`](PluginTodo.md) \| `undefined`\>

#### Parameters

##### id

`number`

#### Returns

`Promise`\<[`PluginTodo`](PluginTodo.md) \| `undefined`\>

***

### list()

> **list**(`filter?`): `Promise`\<[`PluginTodo`](PluginTodo.md)[]\>

The ideas the caller sees (in a job: the ones this plugin created), open
 first, with their links.

#### Parameters

##### filter?

[`PluginTodoListFilter`](PluginTodoListFilter.md)

#### Returns

`Promise`\<[`PluginTodo`](PluginTodo.md)[]\>

***

### promote()

> **promote**(`id`, `input`): `Promise`\<\{ `item`: [`PluginTodo`](PluginTodo.md); `task`: `unknown`; \}\>

Turns the idea into a `PENDING` task and marks it promoted, as the TO DO
detail does. Needs `todos:write` AND `kanban:write`: a promotion spawns
work for an agent. The task carries the idea, so its chain closes it.
`conflict` when the idea was promoted already, `invalid` on a refused
input (`base`, `pipeline`, `type`, a project that no longer exists).
With nobody in front (a job, a webhook delivery, an event handler) the
task that runs is a spawn: `forbidden` with `reason: 'spawn_policy'` until
the operator approves the plugin in `pluginPolicy.spawn`.

#### Parameters

##### id

`number`

##### input

[`PluginTodoPromoteInput`](PluginTodoPromoteInput.md)

#### Returns

`Promise`\<\{ `item`: [`PluginTodo`](PluginTodo.md); `task`: `unknown`; \}\>

***

### update()

> **update**(`id`, `patch`): `Promise`\<[`PluginTodo`](PluginTodo.md)\>

Edits the idea through the same path as the PATCH route, extensions
 included. The events it causes carry `origin: { kind: 'plugin', id }`.

#### Parameters

##### id

`number`

##### patch

[`PluginTodoPatch`](PluginTodoPatch.md)

#### Returns

`Promise`\<[`PluginTodo`](PluginTodo.md)\>
