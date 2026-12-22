
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountLink

> **PluginAccountLink** = `object`

A link as the plugin that holds it reads it back.

## Properties

### acceptedAt

> **acceptedAt**: `number` \| `null`

***

### acceptedBy

> **acceptedBy**: `string` \| `null`

The holder, once they accepted; `null` before.

***

### actions

> **actions**: [`PluginAccountLinkAction`](PluginAccountLinkAction.md)[]

***

### agents

> **agents**: `string`[]

API 35 — the agents `messages.send` may write to; empty without that action.

***

### days

> **days**: `number`

Lifetime asked, in days, counted from the acceptance.

***

### expiresAt

> **expiresAt**: `number`

When a `pending` request lapses, or when an accepted link ends.

***

### id

> **id**: `string`

***

### limits

> **limits**: `Required`\<[`PluginAccountLinkLimits`](PluginAccountLinkLimits.md)\>

The ceilings in force, Timon's defaults filled in.

***

### reason

> **reason**: `string` \| `null`

The sentence the plugin gave with its request, or `null`.

***

### reasonCode

> **reasonCode**: [`PluginAccountLinkEndReason`](PluginAccountLinkEndReason.md) \| `null`

Why the link is `revoked` or `suspended`; `null` otherwise.

***

### remote

> **remote**: [`PluginRemoteOrigin`](PluginRemoteOrigin.md) \| `null`

The machine the link serves, or `null` for local work.

***

### requestedAt

> **requestedAt**: `number`

***

### requestedBy

> **requestedBy**: `string`

The account that made the request: the holder, or an administrator for them.

***

### revokedAt

> **revokedAt**: `number` \| `null`

***

### status

> **status**: [`PluginAccountLinkStatus`](PluginAccountLinkStatus.md)

***

### subject

> **subject**: `string`

***

### userId

> **userId**: `string`
