
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginMcpTokenInput

> **PluginMcpTokenInput** = `object`

`ctx.mcp.issueToken` input. `ttl` in milliseconds, 60 s to 24 h, default 1 h.

## Properties

### missionId

> **missionId**: `string`

***

### scopes

> **scopes**: readonly `string`[]

Tool names (`kanban_add`) or families (`kanban_*`); at least one, nothing broader.

***

### ttl?

> `optional` **ttl?**: `number`
