
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginGoogle

> **PluginGoogle** = `object`

`ctx.google`, permission `google:use` (sensitive).

## Methods

### account()

> **account**(`email`): `Promise`\<`Readonly`\<\{ `email`: `string`; `grantedScopes`: readonly [`PluginGoogleScope`](PluginGoogleScope.md)[]; `id`: `string`; `scopes`: readonly [`PluginGoogleScope`](PluginGoogleScope.md)[]; `services`: readonly [`PluginGoogleService`](PluginGoogleService.md)[]; `state`: [`PluginGoogleAccountState`](PluginGoogleAccountState.md); \}\> \| `undefined`\>

The granted account with this address (case-insensitive), or `undefined`.

#### Parameters

##### email

`string`

#### Returns

`Promise`\<`Readonly`\<\{ `email`: `string`; `grantedScopes`: readonly [`PluginGoogleScope`](PluginGoogleScope.md)[]; `id`: `string`; `scopes`: readonly [`PluginGoogleScope`](PluginGoogleScope.md)[]; `services`: readonly [`PluginGoogleService`](PluginGoogleService.md)[]; `state`: [`PluginGoogleAccountState`](PluginGoogleAccountState.md); \}\> \| `undefined`\>

***

### accounts()

> **accounts**(): `Promise`\<`Readonly`\<\{ `email`: `string`; `grantedScopes`: readonly [`PluginGoogleScope`](PluginGoogleScope.md)[]; `id`: `string`; `scopes`: readonly [`PluginGoogleScope`](PluginGoogleScope.md)[]; `services`: readonly [`PluginGoogleService`](PluginGoogleService.md)[]; `state`: [`PluginGoogleAccountState`](PluginGoogleAccountState.md); \}\>[]\>

The accounts granted to this plugin, sorted by email.

#### Returns

`Promise`\<`Readonly`\<\{ `email`: `string`; `grantedScopes`: readonly [`PluginGoogleScope`](PluginGoogleScope.md)[]; `id`: `string`; `scopes`: readonly [`PluginGoogleScope`](PluginGoogleScope.md)[]; `services`: readonly [`PluginGoogleService`](PluginGoogleService.md)[]; `state`: [`PluginGoogleAccountState`](PluginGoogleAccountState.md); \}\>[]\>

***

### answerElicitation()

> **answerElicitation**(`id`, `answer`): `Promise`\<`boolean`\>

The person's answer to a confirmation this plugin was shown. `accept`
only counts in a request a signed-in person made (a session, never a
token, a job or a mission), for a confirmation of their own account;
`decline` and `cancel` are always taken. `false` when the confirmation
is closed or unknown.

#### Parameters

##### id

`string`

##### answer

[`PluginGoogleElicitationAnswer`](PluginGoogleElicitationAnswer.md)

#### Returns

`Promise`\<`boolean`\>

***

### callTool()

> **callTool**(`call`): `Promise`\<`Readonly`\<\{ `account`: `string`; `content`: readonly `unknown`[]; `expires_at`: `number`; `isError`: `boolean`; `source`: `"google"`; `structuredContent?`: `Readonly`\<`Record`\<`string`, `unknown`\>\>; \}\>\>

Calls a tool of Google's MCP server with the account's token, which the plugin never sees.

#### Parameters

##### call

[`PluginGoogleToolCall`](PluginGoogleToolCall.md)

#### Returns

`Promise`\<`Readonly`\<\{ `account`: `string`; `content`: readonly `unknown`[]; `expires_at`: `number`; `isError`: `boolean`; `source`: `"google"`; `structuredContent?`: `Readonly`\<`Record`\<`string`, `unknown`\>\>; \}\>\>

***

### requestScopes()

> **requestScopes**(`request?`): `Promise`\<`Readonly`\<\{ `account`: [`PluginGoogleAccount`](PluginGoogleAccount.md) \| `null`; `url`: `string` \| `null`; \}\>\>

A consent that connects, completes or grants an account (see `PluginGoogleConsent`).

#### Parameters

##### request?

[`PluginGoogleScopeRequest`](PluginGoogleScopeRequest.md)

#### Returns

`Promise`\<`Readonly`\<\{ `account`: [`PluginGoogleAccount`](PluginGoogleAccount.md) \| `null`; `url`: `string` \| `null`; \}\>\>
