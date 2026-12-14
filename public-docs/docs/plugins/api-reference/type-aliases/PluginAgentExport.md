
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAgentExport

> **PluginAgentExport** = `object`

An agent's portable definition (API 15, `agents:export`): what another
Timon needs to make the same agent, and nothing that only this machine or
this owner holds — no secret, token, log, transcript, memory file, session
or tool permission.

## Properties

### avatar

> **avatar**: \{ `data`: `string`; `mime`: `"image/png"` \| `"image/jpeg"` \| `"image/webp"` \| `"image/gif"`; \} \| `null`

The picture this daemon stores for it, as `setAvatar` takes it.

***

### backend

> **backend**: `string` \| `null`

As configured; `null` = Timon's default.

***

### cwd

> **cwd**: `string` \| `null`

Absolute working directory on THIS machine, `null` when none.

***

### directives

> **directives**: `string` \| `null`

The extra directives added after the role's.

***

### displayName

> **displayName**: `string` \| `null`

The name people read on screen (API 23); `null` when the agent only has its identifier.

***

### docs

> **docs**: `object`[]

The identity documents at the agent's root (`SOUL.md`, `USER.md`…), the system prompt file excepted.

#### content

> **content**: `string`

#### name

> **name**: `string`

***

### id

> **id**: `string`

Stable id of the agent on this Timon: unchanged by a rename, never the
same for two agents. The key of a re-import on the other side.

***

### main

> **main**: `boolean`

It is the main agent here (`mainAgentName()`), whatever its name.

***

### mcpServers

> **mcpServers**: `string`[]

Timon MCP server ids attached to it.

***

### memoryScope

> **memoryScope**: `"NONE"` \| `"SESSION"` \| `"AGENT"` \| `"GLOBAL"` \| `null`

***

### model

> **model**: `string` \| `null`

***

### name

> **name**: `string`

***

### project

> **project**: `string` \| `null`

Explicit project slug; `null` when the agent has none.

***

### role

> **role**: `string` \| `null`

***

### routines

> **routines**: [`PluginAgentExportRoutine`](PluginAgentExportRoutine.md)[]

Its routines the caller's account sees (all of them for a superadmin).

***

### skills

> **skills**: `string`[]

Skill ids the agent holds itself (its checked skills).

***

### systemPrompt

> **systemPrompt**: `string`

The agent's system prompt (its `system-prompt.md` file).

***

### team

> **team**: [`PluginTeam`](PluginTeam.md) \| `null`

Its team, when the caller's account sees it; `null` otherwise.
