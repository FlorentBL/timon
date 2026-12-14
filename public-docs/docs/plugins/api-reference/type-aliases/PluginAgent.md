
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAgent

> **PluginAgent** = `object`

An agent as a plugin sees it: who it is, not how it runs.

## Properties

### avatar

> **avatar**: [`PluginAgentAvatarMode`](PluginAgentAvatarMode.md) \| `null`

The head it shows, `null` when none was picked (picture, project logo, emoji, initial, in that order).

***

### backend

> **backend**: `string`

***

### createdBy

> **createdBy**: `string` \| `null`

`plugin:<id>` when a plugin created it, `null` for any other agent.

***

### displayName

> **displayName**: `string` \| `null`

The name people read on screen instead of the identifier (API 23): free
text, not unique, `null` when the agent only has its identifier. Show
`displayName ?? name`; never address an agent by it.

***

### hasSystemPrompt

> **hasSystemPrompt**: `boolean`

***

### look

> **look**: [`PluginAgentLook`](PluginAgentLook.md) \| `null`

Its mascot look, `null` when none is set (the app then draws a default one).

***

### mine

> **mine**: `boolean`

Created by THIS plugin: `update` accepts it.

***

### model

> **model**: `string` \| `null`

***

### name

> **name**: `string`

Its identifier: what `update`, `rename`, messages and missions address.

***

### project

> **project**: `string` \| `null`

Project slug, explicit or derived from the agent's directory.

***

### reportsTo

> **reportsTo**: `string` \| `null`

The agent it reports to, as written; `null` when none is set (the app then derives one: project lead, pole lead, main agent).

***

### role

> **role**: `string` \| `null`
