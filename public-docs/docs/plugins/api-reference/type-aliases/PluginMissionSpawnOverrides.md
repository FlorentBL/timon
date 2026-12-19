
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
nobody vouches for. From API 32, the object form exposes only the listed
GitHub issue operations as structured tools. Other commands and file
writes remain unavailable. A backend without support for this exception
refuses the spawn, and so does a mission another machine causes
(`invalid`).
