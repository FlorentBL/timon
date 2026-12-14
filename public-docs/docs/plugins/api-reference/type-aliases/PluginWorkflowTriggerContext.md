
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginWorkflowTriggerContext

> **PluginWorkflowTriggerContext** = [`PluginIntegrationCallContext`](PluginIntegrationCallContext.md) & `object`

Integration contracts and facades, available from apiVersion 3.

## Type Declaration

### config

> `readonly` **config**: [`PluginJsonValue`](PluginJsonValue.md)

### nodeId

> `readonly` **nodeId**: `string`

### workflowId

> `readonly` **workflowId**: `string`

### emit()

> **emit**(`event`): `Promise`\<`void`\>

The host stamps the workflow identity and enforces the overlap policy.

#### Parameters

##### event

[`PluginBusinessEventInput`](PluginBusinessEventInput.md)

#### Returns

`Promise`\<`void`\>
