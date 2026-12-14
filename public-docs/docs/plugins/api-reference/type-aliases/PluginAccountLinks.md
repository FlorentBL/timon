
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountLinks

> **PluginAccountLinks** = `object`

`ctx.accountLinks` (see `PluginContext`).

## Methods

### actFor()

> **actFor**(`linkId`): [`PluginAccountActions`](PluginAccountActions.md)

#### Parameters

##### linkId

`string`

#### Returns

[`PluginAccountActions`](PluginAccountActions.md)

***

### confirm()

> **confirm**(`input`): `Promise`\<[`PluginAccountLink`](PluginAccountLink.md)\>

#### Parameters

##### input

[`PluginAccountLinkInput`](PluginAccountLinkInput.md)

#### Returns

`Promise`\<[`PluginAccountLink`](PluginAccountLink.md)\>

***

### get()

> **get**(`linkId`): `Promise`\<[`PluginAccountLink`](PluginAccountLink.md) \| `undefined`\>

#### Parameters

##### linkId

`string`

#### Returns

`Promise`\<[`PluginAccountLink`](PluginAccountLink.md) \| `undefined`\>

***

### list()

> **list**(): `Promise`\<[`PluginAccountLink`](PluginAccountLink.md)[]\>

This plugin's links, newest first, at most 500.

#### Returns

`Promise`\<[`PluginAccountLink`](PluginAccountLink.md)[]\>

***

### revoke()

> **revoke**(`linkId`): `Promise`\<`boolean`\>

`true` when the link was active and is now revoked.

#### Parameters

##### linkId

`string`

#### Returns

`Promise`\<`boolean`\>
