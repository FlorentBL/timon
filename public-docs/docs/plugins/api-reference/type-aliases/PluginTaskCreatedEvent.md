
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTaskCreatedEvent

> **PluginTaskCreatedEvent** = `Readonly`\<\{ `kind`: `"task_created"`; `origin`: [`PluginTaskOrigin`](PluginTaskOrigin.md); `task`: `Readonly`\<[`PluginTask`](PluginTask.md)\>; `taskId`: `string`; \}\>

Kanban sync contract, API 10 (`ctx.kanban.get/ensure/done/block/delete/refs`,
`ctx.events.on('task_created' | 'task_updated' | 'task_assigned' |
'task_deleted' | 'task_unblocked')`): host half only, each event carrying the
`origin` of the write.
