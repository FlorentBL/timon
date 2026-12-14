
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTaskEventMap

> **PluginTaskEventMap** = `object`

Kanban sync contract, API 10 (`ctx.kanban.get/ensure/done/block/delete/refs`,
`ctx.events.on('task_created' | 'task_updated' | 'task_assigned' |
'task_deleted' | 'task_unblocked')`): host half only, each event carrying the
`origin` of the write.

## Properties

### task\_assigned

> **task\_assigned**: [`PluginTaskAssignedEvent`](PluginTaskAssignedEvent.md)

***

### task\_created

> **task\_created**: [`PluginTaskCreatedEvent`](PluginTaskCreatedEvent.md)

***

### task\_deleted

> **task\_deleted**: [`PluginTaskDeletedEvent`](PluginTaskDeletedEvent.md)

***

### task\_unblocked

> **task\_unblocked**: [`PluginTaskUnblockedEvent`](PluginTaskUnblockedEvent.md)

***

### task\_updated

> **task\_updated**: [`PluginTaskUpdatedEvent`](PluginTaskUpdatedEvent.md)
