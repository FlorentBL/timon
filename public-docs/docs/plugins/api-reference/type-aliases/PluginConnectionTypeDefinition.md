
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginConnectionTypeDefinition

> **PluginConnectionTypeDefinition** = [`PluginIntegrationDefinition`](PluginIntegrationDefinition.md) & `object`

Per-user connections of a plugin-declared type, available from apiVersion 7.

## Type Declaration

### configSchema

> **configSchema**: [`PluginIntegrationSchema`](PluginIntegrationSchema.md)

Validates `config`; a Zod schema fits.

### description?

> `optional` **description?**: `string`

### fields?

> `optional` **fields?**: readonly [`PluginConnectionField`](PluginConnectionField.md)[]

### label

> **label**: `string`

### secrets?

> `optional` **secrets?**: readonly [`PluginConnectionSecretField`](PluginConnectionSecretField.md)[]

### timeoutMs?

> `optional` **timeoutMs?**: `number`

### test()?

> `optional` **test**(`context`): [`PluginConnectionTestResult`](PluginConnectionTestResult.md) \| `Promise`\<[`PluginConnectionTestResult`](PluginConnectionTestResult.md)\>

The "Test" button. Absent: the daemon checks the URL answers over HTTP.

#### Parameters

##### context

[`PluginConnectionTestContext`](PluginConnectionTestContext.md)

#### Returns

[`PluginConnectionTestResult`](PluginConnectionTestResult.md) \| `Promise`\<[`PluginConnectionTestResult`](PluginConnectionTestResult.md)\>
