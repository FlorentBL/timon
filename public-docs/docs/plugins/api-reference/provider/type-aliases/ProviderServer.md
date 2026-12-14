
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderServer

> **ProviderServer** = `object`

A headless server a provider started (`opencode serve`): the daemon owns the process and ends it with its tree.

## Properties

### exited

> `readonly` **exited**: `Promise`\<\{ `code`: `number` \| `null`; `signal`: `NodeJS.Signals` \| `null`; \}\>

Resolves when the process is gone, however it went.

***

### match

> `readonly` **match**: `string` \| `null`

The first capture group of `ready`, or the whole match; null when `ready` was not given.

***

### pid

> `readonly` **pid**: `number` \| `null`

## Methods

### output()

> **output**(): `string`

The last output the process printed, secrets masked.

#### Returns

`string`

***

### stop()

> **stop**(): `Promise`\<`void`\>

Stops the process and what it started. Safe to call twice.

#### Returns

`Promise`\<`void`\>
