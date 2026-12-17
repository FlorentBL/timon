
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountLinkEvent

> **PluginAccountLinkEvent** = `object`

Acting for a local account that accepted it, API 33 — `ctx.accountLinks`
(`accounts:act-for`, sensitive, signed plugins only): the plugin requests a
link to one account, its holder accepts it in Timon; the plugin then
answers, stops, talks to and starts work for that account only, with its
rights and on its own rows.

## Properties

### kind

> **kind**: [`PluginAccountLinkEventKind`](PluginAccountLinkEventKind.md)

***

### linkId

> **linkId**: `string`

***

### reasonCode

> **reasonCode**: [`PluginAccountLinkEndReason`](PluginAccountLinkEndReason.md) \| `null`

Why it was revoked or suspended; `null` for an acceptance or a resumption.

***

### subject

> **subject**: `string`

***

### userId

> **userId**: `string`
