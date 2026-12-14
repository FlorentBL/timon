
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginWorkflowExecutorContext

> **PluginWorkflowExecutorContext** = [`PluginIntegrationCallContext`](PluginIntegrationCallContext.md) & `object`

Integration contracts and facades, available from apiVersion 3.

## Type Declaration

### config

> `readonly` **config**: [`PluginJsonValue`](PluginJsonValue.md)

### idempotencyKey

> `readonly` **idempotencyKey**: `string`

Stable for retries of this node within this run; a new pass of a loop edge is a new operation with its own key.

### input

> `readonly` **input**: [`PluginJsonValue`](PluginJsonValue.md)

### nodeId

> `readonly` **nodeId**: `string`

### runId

> `readonly` **runId**: `string`
