
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginConnectionReceipts

> **PluginConnectionReceipts** = `object`

Read-only follow-up of a messaging connection's receipts (`ctx.connections.receipts`), available from apiVersion 14.

## Properties

### counts

> `readonly` **counts**: [`PluginIntegrationReceiptCounts`](PluginIntegrationReceiptCounts.md)

***

### receipts

> `readonly` **receipts**: [`PluginIntegrationReceipt`](PluginIntegrationReceipt.md)[]

Newest first, failed ones before retrying ones.
