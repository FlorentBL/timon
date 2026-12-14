
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginWorkflowTriggerDefinition

> **PluginWorkflowTriggerDefinition** = [`PluginIntegrationDefinition`](PluginIntegrationDefinition.md) & `object`

Integration contracts and facades, available from apiVersion 3.

## Type Declaration

### configSchema

> **configSchema**: [`PluginIntegrationSchema`](PluginIntegrationSchema.md)

### timeoutMs?

> `optional` **timeoutMs?**: `number`

Bounds setup, not the lifetime of the armed trigger.

### start()

> **start**(`context`): [`PluginIntegrationDisposer`](PluginIntegrationDisposer.md) \| `Promise`\<[`PluginIntegrationDisposer`](PluginIntegrationDisposer.md)\>

#### Parameters

##### context

[`PluginWorkflowTriggerContext`](PluginWorkflowTriggerContext.md)

#### Returns

[`PluginIntegrationDisposer`](PluginIntegrationDisposer.md) \| `Promise`\<[`PluginIntegrationDisposer`](PluginIntegrationDisposer.md)\>
