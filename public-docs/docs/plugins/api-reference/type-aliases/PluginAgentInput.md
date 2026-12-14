
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAgentInput

> **PluginAgentInput** = `object`

A new agent. `role` is required: an agent without one would default to
`orchestrator`, which may delegate to the whole fleet. `orchestrator` itself
is refused unless the caller is a superadmin.

## Properties

### avatar?

> `optional` **avatar?**: [`PluginAgentAvatarMode`](PluginAgentAvatarMode.md) \| `null`

The head it shows (API 15); `null` clears the choice. Never erases the picture, emoji or look.

***

### backend?

> `optional` **backend?**: `string`

A backend registered right now (built-in or provided by a plugin).

***

### cwd?

> `optional` **cwd?**: `string`

Existing directory inside a project's working directory (secu-4).

***

### directives?

> `optional` **directives?**: `string` \| `null`

***

### displayName?

> `optional` **displayName?**: `string` \| `null`

The name people read on screen (API 23): free text of 64 characters at
most, on one line, without bidirectional formatting; `null` or a blank
text clears it. Anything else is refused with `invalid`.

***

### look?

> `optional` **look?**: [`PluginAgentLookInput`](PluginAgentLookInput.md) \| `null`

Its mascot look (API 15); `null` clears it. Same lists as the Agents page.

***

### mcpServers?

> `optional` **mcpServers?**: `string`[]

Timon MCP server ids attached to the agent, the whole set. Each must
exist; unless the caller is a superadmin, only the servers THIS plugin
declared (`ctx.mcpServers.put`), so a plugin never hands out a server an
administrator configured.

***

### memoryScope?

> `optional` **memoryScope?**: `"NONE"` \| `"SESSION"` \| `"AGENT"` \| `"GLOBAL"`

What the agent remembers across missions; see the Memory page.

***

### model?

> `optional` **model?**: `string`

***

### name

> **name**: `string`

***

### project?

> `optional` **project?**: `string` \| `null`

***

### reportsTo?

> `optional` **reportsTo?**: `string` \| `null`

The existing agent it reports to (the orchestrator of its project, or any
agent): its place in the hierarchy, and the manager it may always message.
An unknown agent, the agent itself, or a manager that already reports to
it is `invalid`; a job may only name agents its plugin created. `null`
clears it, back to the derived default.

***

### role

> **role**: `string`

***

### skills?

> `optional` **skills?**: `string`[]

Skill ids the agent holds itself (its checked skills, catalogue mode):
the whole set, so `update` removes the ones it no longer names. Each must
exist. A skill whose frontmatter pre-authorises tools (`allowed-tools`)
needs a superadmin caller: it would widen what the agent may run.

***

### systemPrompt

> **systemPrompt**: `string`

***

### team?

> `optional` **team?**: `string` \| `null`

Team id (`ctx.agents.teams`); `null` takes the agent out of any team.
