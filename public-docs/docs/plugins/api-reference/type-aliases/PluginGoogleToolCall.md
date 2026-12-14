
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginGoogleToolCall

> **PluginGoogleToolCall** = `object`

Google accounts, API 22 — host half. `ctx.google` (`google:use`, sensitive,
scopes declared in the manifest's `google` block) lists the accounts the
person granted to the plugin and calls Gmail, Calendar and Drive tools of
Google's remote MCP servers; the token never leaves the daemon. Every result
is marked Google content with its expiry. Errors carry a `code`.

## Properties

### account

> **account**: `string`

`PluginGoogleAccount.id`.

***

### args?

> `optional` **args?**: `Record`\<`string`, `unknown`\>

***

### endpoint?

> `optional` **endpoint?**: [`PluginGoogleEndpoint`](PluginGoogleEndpoint.md)

Default `v1self`. `v1` needs a person able to confirm (see `callTool`).

***

### missionId?

> `optional` **missionId?**: `string`

The mission this call serves, when an agent asked for it: the retention purge follows it.

***

### onElicitation?

> `optional` **onElicitation?**: [`PluginGoogleElicitationHandler`](PluginGoogleElicitationHandler.md)

Shows Google's confirmations to the person (`v1` only).

***

### server

> **server**: [`PluginGoogleService`](PluginGoogleService.md)

***

### signal?

> `optional` **signal?**: `AbortSignal`

***

### tool

> **tool**: `string`

A tool of Google's MCP server, by its name (`search_threads`, `create_draft`…).
