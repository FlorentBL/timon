
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginConnectionReceiptsOptions

> **PluginConnectionReceiptsOptions** = `object`

Read-only follow-up of a messaging connection's receipts (`ctx.connections.receipts`), available from apiVersion 14.

## Properties

### limit?

> `optional` **limit?**: `number`

1 to 200, default 50.

***

### status?

> `optional` **status?**: [`PluginIntegrationReceiptStatus`](PluginIntegrationReceiptStatus.md)

Only one kind of trouble. Absent: both, failed first.
