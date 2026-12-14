
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderBinary

> **ProviderBinary** = `object`

The programs the manifest declared (`provider.binaries`), and nothing else.

## Methods

### converse()

> **converse**(`name`, `args`, `options?`): `Promise`\<[`ProviderConversation`](ProviderConversation.md)\>

A question asked of the program over its pipes — `copilot --acp`, a headless server that speaks JSON-RPC on stdin / stdout —
with a deadline. The process is the daemon's: stopped with its tree at the deadline, on `stop()`, and with the plugin. At
most four conversations and servers together per plugin.

#### Parameters

##### name

`string`

##### args

readonly `string`[]

##### options?

[`ProviderConverseOptions`](ProviderConverseOptions.md)

#### Returns

`Promise`\<[`ProviderConversation`](ProviderConversation.md)\>

***

### probe()

> **probe**(`name`, `args`, `options?`): `Promise`\<[`ProviderProbeResult`](ProviderProbeResult.md)\>

A short command with a bounded output and a deadline.

#### Parameters

##### name

`string`

##### args

readonly `string`[]

##### options?

[`ProviderProbeOptions`](ProviderProbeOptions.md)

#### Returns

`Promise`\<[`ProviderProbeResult`](ProviderProbeResult.md)\>

***

### resolve()

> **resolve**(`name`): `Promise`\<`string` \| `null`\>

Where `name` resolves on this host (the operator's pins, the PATH, the vendor's known folders and what the provider declared), or null.

#### Parameters

##### name

`string`

#### Returns

`Promise`\<`string` \| `null`\>

***

### serve()

> **serve**(`name`, `args`, `options?`): `Promise`\<[`ProviderServer`](ProviderServer.md)\>

A headless server, watched until it is ready. At most four per plugin; all are stopped when the plugin unloads.

#### Parameters

##### name

`string`

##### args

readonly `string`[]

##### options?

[`ProviderServeOptions`](ProviderServeOptions.md)

#### Returns

`Promise`\<[`ProviderServer`](ProviderServer.md)\>

***

### version()

> **version**(`name`): `Promise`\<`string` \| `null`\>

The first `x.y.z` that `<name> --version` prints, or null (not installed, or unreadable). Never opens a session.

#### Parameters

##### name

`string`

#### Returns

`Promise`\<`string` \| `null`\>
