
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountLinkInput

> **PluginAccountLinkInput** = `object`

`ctx.accountLinks.confirm` input.

## Properties

### actions

> **actions**: readonly [`PluginAccountLinkAction`](PluginAccountLinkAction.md)[]

At least one action, each once.

***

### days

> **days**: `number`

Lifetime in whole days, 1 to 90. Past it, the link answers `link_expired`.

***

### subject

> **subject**: `string`

What the link stands for in the plugin, for instance a peer key and a
remote account: 1 to 200 printable characters, never a secret. One
active link per account and subject: confirming again replaces it with a
new id, and the previous one answers `link_revoked`.

***

### userId

> **userId**: `string`

The local account the link acts for.
