
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderScratchDir

> **ProviderScratchDir** = `object`

## Properties

### path

> `readonly` **path**: `string`

Absolute path of the folder: what to hand a CLI (`GROK_HOME`, `--prompt-file`).

## Methods

### has()

> **has**(`name`): `boolean`

Whether `name` exists inside the folder (a link counts, even a dangling one).

#### Parameters

##### name

`string`

#### Returns

`boolean`

***

### link()

> **link**(`source`, `name`): [`ScratchLinkMethod`](ScratchLinkMethod.md)

Exposes `source` — a file under one of the credential folders this provider
declared (`declares.credentialDirs`) — at `name`: a symbolic link, else a hard
link, else a copy. Returns which. A source anywhere else is refused.

#### Parameters

##### source

`string`

##### name

`string`

#### Returns

[`ScratchLinkMethod`](ScratchLinkMethod.md)

***

### remove()

> **remove**(`name`): `void`

Removes `name` (a file or a folder) if it exists.

#### Parameters

##### name

`string`

#### Returns

`void`

***

### resolve()

> **resolve**(`name`): `string`

Absolute path of `name` inside the folder; throws if it would leave it. Creates nothing.

#### Parameters

##### name

`string`

#### Returns

`string`

***

### writeFile()

> **writeFile**(`name`, `content`, `options?`): `string`

Writes `content` (text, or bytes untouched) at `name`, folders included, 0600. Returns the absolute path.

#### Parameters

##### name

`string`

##### content

`string` \| `Uint8Array`\<`ArrayBufferLike`\>

##### options?

[`ScratchWriteOptions`](ScratchWriteOptions.md)

#### Returns

`string`
