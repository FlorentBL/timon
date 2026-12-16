
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginConnections

> **PluginConnections** = `object`

Integration contracts and facades, available from apiVersion 3.

## Methods

### create()

> **create**(`input`): `Promise`\<[`PluginMessagingConnection`](PluginMessagingConnection.md)\>

#### Parameters

##### input

[`PluginConnectionInput`](PluginConnectionInput.md)

#### Returns

`Promise`\<[`PluginMessagingConnection`](PluginMessagingConnection.md)\>

***

### createOwn()

> **createOwn**(`type`, `input`): `Promise`\<[`PluginUserConnection`](PluginUserConnection.md)\>

Create an approved, enabled connection of a type this plugin registered.
API 33, sensitive `connections:users:write`. Built-in and signed plugins
can use all three writes, as can unsigned plugins loaded in developer mode.
Each write requires a superadmin's browser session and affects only that account.
The returned connection lists secret names only.

#### Parameters

##### type

`string`

##### input

[`PluginUserConnectionInput`](PluginUserConnectionInput.md)

#### Returns

`Promise`\<[`PluginUserConnection`](PluginUserConnection.md)\>

***

### forUser()

> **forUser**(`ownerUserId`): `Promise`\<[`PluginUserConnection`](PluginUserConnection.md)[]\>

The connections of this plugin's types that one account registered.
`connections:users:read`; inside a request, only the caller's own.

#### Parameters

##### ownerUserId

`string`

#### Returns

`Promise`\<[`PluginUserConnection`](PluginUserConnection.md)[]\>

***

### get()

> **get**(`id`): `Promise`\<[`PluginMessagingConnection`](PluginMessagingConnection.md) \| `undefined`\>

#### Parameters

##### id

`string`

#### Returns

`Promise`\<[`PluginMessagingConnection`](PluginMessagingConnection.md) \| `undefined`\>

***

### inboundPath()

> **inboundPath**(`id`): `Promise`\<`string`\>

Relative daemon path; the transport authenticates requests to this endpoint.

#### Parameters

##### id

`string`

#### Returns

`Promise`\<`string`\>

***

### list()

> **list**(): `Promise`\<[`PluginMessagingConnection`](PluginMessagingConnection.md)[]\>

#### Returns

`Promise`\<[`PluginMessagingConnection`](PluginMessagingConnection.md)[]\>

***

### receipts()

> **receipts**(`connectionId`, `options?`): `Promise`\<[`PluginConnectionReceipts`](PluginConnectionReceipts.md)\>

Read-only follow-up of one of this plugin's messaging connections: queue
counts and the receipts in trouble. `connections:read`, apiVersion 14. Only
the current owner's connection (the plugin's own in a job); another one
reads as "not found". Replaying stays in Timon's settings.

#### Parameters

##### connectionId

`string`

##### options?

[`PluginConnectionReceiptsOptions`](PluginConnectionReceiptsOptions.md)

#### Returns

`Promise`\<[`PluginConnectionReceipts`](PluginConnectionReceipts.md)\>

***

### registerType()

> **registerType**(`definition`): () => `void`

Declare a connection type users fill in themselves (URL + config + vault
secrets), with no messaging transport. `connections:register`, apiVersion 7.

#### Parameters

##### definition

[`PluginConnectionTypeDefinition`](PluginConnectionTypeDefinition.md)

#### Returns

() => `void`

***

### removeOwn()

> **removeOwn**(`id`): `Promise`\<`void`\>

Delete the connection and its vault keys, under the same rules as `updateOwn`.

#### Parameters

##### id

`string`

#### Returns

`Promise`\<`void`\>

***

### update()

> **update**(`id`, `patch`): `Promise`\<[`PluginMessagingConnection`](PluginMessagingConnection.md)\>

#### Parameters

##### id

`string`

##### patch

[`PluginConnectionPatch`](PluginConnectionPatch.md)

#### Returns

`Promise`\<[`PluginMessagingConnection`](PluginMessagingConnection.md)\>

***

### updateOwn()

> **updateOwn**(`id`, `patch`): `Promise`\<[`PluginUserConnection`](PluginUserConnection.md)\>

Edit one of this account's connections of a currently registered type of this plugin.

#### Parameters

##### id

`string`

##### patch

[`PluginUserConnectionPatch`](PluginUserConnectionPatch.md)

#### Returns

`Promise`\<[`PluginUserConnection`](PluginUserConnection.md)\>

***

### userSecret()

> **userSecret**(`ownerUserId`, `connectionId`, `name`): `Promise`\<`string` \| `undefined`\>

A secret of an approved, enabled connection of that account, or `undefined`.

#### Parameters

##### ownerUserId

`string`

##### connectionId

`string`

##### name

`string`

#### Returns

`Promise`\<`string` \| `undefined`\>
