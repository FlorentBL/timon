
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginGoogleElicitation

> **PluginGoogleElicitation** = `Readonly`\<\{ `account`: `string`; `expiresAt`: `number`; `id`: `string`; `message`: `string`; `mode`: `"form"` \| `"url"`; `requestedSchema`: `Readonly`\<`Record`\<`string`, `unknown`\>\> \| `null`; `server`: [`PluginGoogleService`](PluginGoogleService.md); `tool`: `string`; `url`: `string` \| `null`; \}\>

A confirmation Google asks the person for during a `v1` call (sending a
mail, deleting an event). Its text comes from Google and names recipients,
subjects, files: show it as it is, never to anyone but the account's owner.
