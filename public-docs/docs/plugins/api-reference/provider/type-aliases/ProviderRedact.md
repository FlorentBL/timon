
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderRedact

> **ProviderRedact** = `object`

Masks, in what a provider emits, the values only the daemon knows.

## Methods

### deep()

> **deep**\<`T`\>(`value`): `T`

The same for every string inside `value`, arrays and objects included; the input is not modified.

#### Type Parameters

##### T

`T`

#### Parameters

##### value

`T`

#### Returns

`T`

***

### text()

> **text**(`text`): `string`

`text` with every vault value of 12 characters or more replaced by `***`.

#### Parameters

##### text

`string`

#### Returns

`string`
