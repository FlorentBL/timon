
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountLinkRequest

> **PluginAccountLinkRequest** = `object`

`ctx.accountLinks.request` input: what the holder is asked to accept.

## Properties

### actions

> **actions**: readonly [`PluginAccountLinkAction`](PluginAccountLinkAction.md)[]

At least one action, each once.

***

### agents?

> `optional` **agents?**: readonly `string`[]

API 35 — with `messages.send`, and only then: the exact names of the agents
the link may write to, 1 to 20, without duplicates, each one the account
can see. The holder is shown this list; changing it takes a new request.
Not combinable with `remote`.

***

### days

> **days**: `number`

Lifetime in whole days, 1 to 90, counted from the acceptance.

***

### limits?

> `optional` **limits?**: [`PluginAccountLinkLimits`](PluginAccountLinkLimits.md)

Ceilings of this link; each may only lower Timon's own (see `PluginAccountLinkLimits`).

***

### reason?

> `optional` **reason?**: `string`

One sentence shown to the holder, 1 to 300 printable characters. Timon
shows it as a quote of the plugin, never as the description of an action:
the actions are worded by Timon.

***

### remote?

> `optional` **remote?**: [`PluginRemoteOrigin`](PluginRemoteOrigin.md)

The link serves another machine (API 32). Every mission and task it
starts is then a remote one: Timon refuses it with
`remote_execution_refused` where this machine cannot fence it strictly.
The caller of an action can neither drop nor change it.

***

### subject

> **subject**: `string`

What the link stands for in the plugin, for instance a peer key and a
remote account: 1 to 200 printable characters, never a secret. One active
link per account and subject: accepting a new request replaces the active
one with a new id, and the previous one answers `link_revoked`.

***

### userId

> **userId**: `string`

The local account the link would act for.
