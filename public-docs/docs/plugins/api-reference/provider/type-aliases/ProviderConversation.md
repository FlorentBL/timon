
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderConversation

> **ProviderConversation** = `object`

A short exchange with a declared program over its pipes (a JSON-RPC question a CLI answers on stdin / stdout).

## Properties

### cwd

> `readonly` **cwd**: `string`

The folder the process runs in: the daemon's own home, where an empty session the CLI keeps will not sit in a project.

***

### exited

> `readonly` **exited**: `Promise`\<\{ `code`: `number` \| `null`; `signal`: `NodeJS.Signals` \| `null`; \}\>

Resolves when the process is gone, however it went.

***

### pid

> `readonly` **pid**: `number` \| `null`

## Methods

### onData()

> **onData**(`listener`): () => `void`

Receives each chunk of stdout, in order, as raw bytes (a framed protocol counts bytes). Returns the way to stop listening.

#### Parameters

##### listener

(`chunk`) => `void`

#### Returns

() => `void`

***

### stderr()

> **stderr**(): `string`

The last output the process printed on stderr, secrets masked.

#### Returns

`string`

***

### stop()

> **stop**(): `Promise`\<`void`\>

Ends stdin and stops the process with its tree. Safe to call twice.

#### Returns

`Promise`\<`void`\>

***

### write()

> **write**(`data`): `void`

Writes to the process's stdin; a closed pipe is reported by `exited`, not thrown.

#### Parameters

##### data

`string` \| `Uint8Array`\<`ArrayBufferLike`\>

#### Returns

`void`
