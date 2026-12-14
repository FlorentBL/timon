
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginMcpServer

> **PluginMcpServer** = `Omit`\<`McpServer`, `"created_by"`\> & `object`

A server as a plugin reads it: no secret value, `mine` for its own.

## Type Declaration

### createdBy

> **createdBy**: `string` \| `null`

`plugin:<id>` for a plugin, the agent's name for a mission, `null` for a human.

### mine

> **mine**: `boolean`

Declared by THIS plugin: `put` and `rm` accept it.
