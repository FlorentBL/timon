
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTodoAttachment

> **PluginTodoAttachment** = `object`

A file attached to an idea, as `ctx.kanban.todos.attachments` returns it.
 Never a path: the bytes are read through `attachments.read`. API 15.

## Properties

### created\_at

> **created\_at**: `number`

***

### id

> **id**: `string`

UUID of the attachment.

***

### kind

> **kind**: `"image"` \| `"document"`

***

### mime

> **mime**: `string`

Decided by the daemon from the extension, never by the caller.

***

### name

> **name**: `string`

File name as stored: separators, `..` and odd characters neutralised.

***

### size

> **size**: `number`

***

### todo\_id

> **todo\_id**: `number`
