
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginMissionSpawnOverrides

> **PluginMissionSpawnOverrides** = `object`

Overrides a plugin may ask `missions.spawn` for, beyond agent and brief.

## Properties

### allow?

> `optional` **allow?**: `string`[]

***

### backend?

> `optional` **backend?**: `string`

***

### extraMcp?

> `optional` **extraMcp?**: `string`[]

***

### extraSkills?

> `optional` **extraSkills?**: `string`[]

***

### model?

> `optional` **model?**: `string`

***

### newConversation?

> `optional` **newConversation?**: `boolean`

API 36 — `true` starts the mission in a conversation of its own. By
default a mission resumes the latest conversation its agent had for the
same owner, and every job of a plugin shares one owner: two unrelated
requests handled by the same agent would then read each other. Set it
whenever a mission answers someone who must not see what came before. A
later `ctx.missions.send` still continues this conversation, and a
`readOnly` mission always starts a new one. Anything but a boolean is
refused (`invalid`).

***

### readOnly?

> `optional` **readOnly?**: `boolean` \| [`PluginReadOnlyMissionOptions`](PluginReadOnlyMissionOptions.md)

API 31 — the mission reads, it never writes: it runs in the agent's
read-only permission mode (`plan`: Claude Code's plan mode, Codex's
read-only sandbox) at every turn, whatever its agent, a person or a quota
fallback asks later, with no MCP server, no connector and no pre-allowed
tool. A backend that cannot guarantee it (a CLI that runs every tool
unguarded, a remote agent, a third-party dialect) is refused with
`override_denied`, never run writable instead. Not combinable with
`extraMcp` or `allow` (`invalid`). Meant for a mission that reads text
nobody vouches for. The object form exposes only the exceptions it names,
as structured tools: the listed GitHub issue operations (API 32), a
message to one of the listed agents (API 35). Other commands and file
writes remain unavailable. A backend without support for these exceptions
refuses the spawn, and so does a mission another machine causes
(`invalid`).
