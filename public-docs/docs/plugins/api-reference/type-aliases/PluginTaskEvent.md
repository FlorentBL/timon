
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTaskEvent

> **PluginTaskEvent** = [`PluginTaskCreatedEvent`](PluginTaskCreatedEvent.md) \| [`PluginTaskUpdatedEvent`](PluginTaskUpdatedEvent.md) \| [`PluginTaskAssignedEvent`](PluginTaskAssignedEvent.md) \| [`PluginTaskUnblockedEvent`](PluginTaskUnblockedEvent.md) \| [`PluginTaskDeletedEvent`](PluginTaskDeletedEvent.md)

Kanban sync contract, API 10 (`ctx.kanban.get/ensure/done/block/delete/refs`,
`ctx.events.on('task_created' | 'task_updated' | 'task_assigned' |
'task_deleted' | 'task_unblocked')`): host half only, each event carrying the
`origin` of the write.
