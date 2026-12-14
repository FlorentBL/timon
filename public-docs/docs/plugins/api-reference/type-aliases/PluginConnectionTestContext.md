
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginConnectionTestContext

> **PluginConnectionTestContext** = [`PluginIntegrationCallContext`](PluginIntegrationCallContext.md) & `object`

Per-user connections of a plugin-declared type, available from apiVersion 7.

## Type Declaration

### connection

> `readonly` **connection**: [`PluginUserConnection`](PluginUserConnection.md)

### fetch

> **fetch**: *typeof* `globalThis.fetch`

`fetch` limited to this connection's origin, through the daemon's SSRF guard.

### secret()

> **secret**(`name`): `Promise`\<`string` \| `undefined`\>

#### Parameters

##### name

`string`

#### Returns

`Promise`\<`string` \| `undefined`\>
