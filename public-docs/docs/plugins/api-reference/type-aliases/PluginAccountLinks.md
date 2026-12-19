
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

### request()

> **request**(`input`): `Promise`\<[`PluginAccountLink`](PluginAccountLink.md)\>

Asks the holder of `userId` to accept a link; returns it `pending`. Only
in a request a person made from a browser session of this machine, for
their own account, or by an administrator for another account (the holder
still accepts). A job, a public route, a paired device, a mission's token
and the daemon token are refused with `forbidden`. At most 20 requests of
a plugin, and 3 for one account, wait at once (`quota_exceeded`); a new
request for the same account and subject replaces the one still waiting.

#### Parameters

##### input

[`PluginAccountLinkRequest`](PluginAccountLinkRequest.md)

#### Returns

`Promise`\<[`PluginAccountLink`](PluginAccountLink.md)\>

***

### revoke()

> **revoke**(`linkId`): `Promise`\<`boolean`\>

`true` when the link was pending or accepted and is now revoked.

#### Parameters

##### linkId

`string`

#### Returns

`Promise`\<`boolean`\>
