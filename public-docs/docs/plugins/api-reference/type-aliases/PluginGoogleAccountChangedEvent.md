
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginGoogleAccountChangedEvent

> **PluginGoogleAccountChangedEvent** = `Readonly`\<\{ `account`: `string`; `change`: [`PluginGoogleAccountChange`](PluginGoogleAccountChange.md); `kind`: `"google.account.changed"`; \}\>

Google accounts, API 22 — host half. `ctx.google` (`google:use`, sensitive,
scopes declared in the manifest's `google` block) lists the accounts the
person granted to the plugin and calls Gmail, Calendar and Drive tools of
Google's remote MCP servers; the token never leaves the daemon. Every result
is marked Google content with its expiry. Errors carry a `code`.
