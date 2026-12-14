
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderTokenDriver

> **ProviderTokenDriver** = `object`

A long-lived token the CLI mints through the same paste-code page (`claude setup-token`),
played by the daemon like a login. The CLI draws a screen and reads the code there, so it runs
in a pseudo-terminal, in a throwaway folder; nothing it prints leaves the daemon but the page's
address, and the token goes from its output to `save` and nowhere else.

## Properties

### ttlMs?

> `readonly` `optional` **ttlMs?**: `number`

How long a flow waits for the person. Default 10 minutes.

## Methods

### args()

> **args**(): `string`[]

The CLI's arguments.

#### Returns

`string`[]

***

### env()

> **env**(`dir`, `base`): `Record`\<`string`, `string`\>

The environment that points the CLI at the throwaway `dir`; `base` is the system whitelist, to extend.

#### Parameters

##### dir

`string`

##### base

`Readonly`\<`Record`\<`string`, `string`\>\>

#### Returns

`Record`\<`string`, `string`\>

***

### parse()

> **parse**(`output`): \{ `kind`: `"paste-code"`; `url`: `string`; \} \| `null`

The page to open, once the CLI printed it (escape sequences included, as the terminal got them).

#### Parameters

##### output

`string`

#### Returns

\{ `kind`: `"paste-code"`; `url`: `string`; \} \| `null`

***

### rejected()

> **rejected**(`output`): `boolean`

The CLI refused the pasted code and waits for another one.

#### Parameters

##### output

`string`

#### Returns

`boolean`

***

### save()

> **save**(`token`): `void`

Keeps the token where the provider's launches read it. Throws when it cannot.

#### Parameters

##### token

`string`

#### Returns

`void`

***

### stored()

> **stored**(): `boolean`

Whether a token is kept now.

#### Returns

`boolean`

***

### token()

> **token**(`output`): `string` \| `null`

The token, once the CLI printed it; null until then.

#### Parameters

##### output

`string`

#### Returns

`string` \| `null`
