
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderLoginDriver

> **ProviderLoginDriver** = `object`

How a CLI signs an account in, as a PURE description the daemon plays: the CLI runs on the daemon's machine while the
person is in a browser, maybe on another one, so a callback to `localhost` would
never reach it. The CLI signs in in a staging folder; only once the identity is
checked (not a duplicate, the one expected on a reconnect) does `install` move the
credential into the account's folder. The daemon owns the process, the timers,
the staging folder, the rights and the audit trail; the provider owns what is
specific to its CLI.

## Properties

### inPlace?

> `readonly` `optional` **inPlace?**: (`platform`) => `boolean`

Whether the CLI keeps its sign-in outside the folder it is given (the macOS
keychain, under a name derived from that folder's path): the daemon then
signs in in the account's own folder, since a move would lose it. Default no.

#### Parameters

##### platform

`NodeJS.Platform`

#### Returns

`boolean`

***

### promptKind

> `readonly` **promptKind**: [`ProviderLoginPrompt`](ProviderLoginPrompt.md)\[`"kind"`\]

`paste-code`: the person pastes a code, the CLI reads it on its stdin. `device-code`: the person types a code on a page and the CLI polls.

***

### ttlMs?

> `readonly` `optional` **ttlMs?**: `number`

How long a flow waits for the person. Default 10 minutes.

## Methods

### args()

> **args**(`expectedLabel`): `string`[]

The CLI's arguments; `expectedLabel` is who a reconnect expects (an e-mail), or null.

#### Parameters

##### expectedLabel

`string` \| `null`

#### Returns

`string`[]

***

### env()

> **env**(`dir`, `base`): `Record`\<`string`, `string`\>

The environment that points the CLI at `dir`; `base` is the system whitelist, to extend.

#### Parameters

##### dir

`string`

##### base

`Readonly`\<`Record`\<`string`, `string`\>\>

#### Returns

`Record`\<`string`, `string`\>

***

### identity()

> **identity**(`dir`, `run`): `Promise`\<[`ProviderLoginIdentity`](ProviderLoginIdentity.md) \| `null`\>

Who `dir` is signed in as, or null when it is not.

#### Parameters

##### dir

`string`

##### run

[`ProviderLoginRun`](ProviderLoginRun.md)

#### Returns

`Promise`\<[`ProviderLoginIdentity`](ProviderLoginIdentity.md) \| `null`\>

***

### install()

> **install**(`staging`, `dest`): `void`

Moves the credential from `staging` into `dest` (the account's folder). Throws if there is none.

#### Parameters

##### staging

`string`

##### dest

`string`

#### Returns

`void`

***

### parse()

> **parse**(`output`): [`ProviderLoginPrompt`](ProviderLoginPrompt.md) \| `null`

The prompt, once the CLI printed enough of it.

#### Parameters

##### output

`string`

#### Returns

[`ProviderLoginPrompt`](ProviderLoginPrompt.md) \| `null`

***

### signOut()

> **signOut**(`dir`, `run`): `Promise`\<`void`\>

Signs `dir` out (only for a CLI that signs in in place).

#### Parameters

##### dir

`string`

##### run

[`ProviderLoginRun`](ProviderLoginRun.md)

#### Returns

`Promise`\<`void`\>
