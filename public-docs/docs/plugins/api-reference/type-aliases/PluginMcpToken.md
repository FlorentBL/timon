
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginMcpToken

> **PluginMcpToken** = `object`

A remote MCP token. `token` is the only copy of the secret: hand it to the
remote agent in an `Authorization: Bearer` header, never in a URL, never in
a log. `path` is the endpoint on the daemon (`/api/remote-mcp`).

## Properties

### expiresAt

> **expiresAt**: `number`

***

### id

> **id**: `string`

***

### path

> **path**: `string`

***

### scopes

> **scopes**: `string`[]

***

### token

> **token**: `string`
