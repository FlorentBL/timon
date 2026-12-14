
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderCredentialStore

> **ProviderCredentialStore** = `object`

A release-owned opaque credential. Values never enter an HTTP response.

## Methods

### clear()

> **clear**(): `boolean`

#### Returns

`boolean`

***

### parseBody()

> **parseBody**(`body`): `string` \| `null`

Strict zod HTTP body validation; null means malformed.

#### Parameters

##### body

`unknown`

#### Returns

`string` \| `null`

***

### read()

> **read**(): `string` \| `null`

#### Returns

`string` \| `null`

***

### status()

> **status**(): `object`

#### Returns

`object`

##### configured

> **configured**: `boolean`

##### readable

> **readable**: `boolean`

***

### syncMarker()

> **syncMarker**(): `void`

#### Returns

`void`

***

### write()

> **write**(`value`): `void`

#### Parameters

##### value

`string`

#### Returns

`void`
