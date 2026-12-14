
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTransportContext

> **PluginTransportContext** = [`PluginIntegrationCallContext`](PluginIntegrationCallContext.md) & `object`

Integration contracts and facades, available from apiVersion 3.

## Type Declaration

### connection

> `readonly` **connection**: [`PluginConnection`](PluginConnection.md)

### secret()

> **secret**(`name`): `Promise`\<`string` \| `undefined`\>

Resolves only a secret granted to this plugin and declared by the connection.

#### Parameters

##### name

`string`

#### Returns

`Promise`\<`string` \| `undefined`\>
