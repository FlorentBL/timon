
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginWebhookRequest

> **PluginWebhookRequest** = `object`

What the handler of a plugin webhook receives.

## Properties

### headers

> `readonly` **headers**: `Readonly`\<`Record`\<`string`, `string`\>\>

Request headers, lowercase, proofs removed (the format's signature header, `authorization`…).

***

### id

> `readonly` **id**: `string`

The delivery's id: the signed `webhook-id` (`standard`), else the
service's delivery header (`x-github-delivery`…), else `sha256:<hex>` of
the body. The same across the sender's retries.

***

### name

> `readonly` **name**: `string`

The manifest name the call was addressed to.

***

### text

> `readonly` **text**: `string`

The body exactly as signed, decoded as UTF-8.

***

### timestamp

> `readonly` **timestamp**: `number`

The signed timestamp in milliseconds; the time of receipt when the format signs none.

## Methods

### json()

> **json**\<`T`\>(): `T`

`JSON.parse(text)`; throws on a body that is not JSON.

#### Type Parameters

##### T

`T` = `unknown`

#### Returns

`T`
