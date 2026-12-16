
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginGoogleEventMap

> **PluginGoogleEventMap** = `object`

Google accounts, API 22 — host half. `ctx.google` (`google:use`, sensitive,
scopes declared in the manifest's `google` block) lists the accounts the
person granted to the plugin and calls Gmail, Calendar and Drive tools of
Google's remote MCP servers; the token never leaves the daemon. Every result
is marked Google content with its expiry. Errors carry a `code`.

## Properties

### google.account.changed

> **google.account.changed**: [`PluginGoogleAccountChangedEvent`](PluginGoogleAccountChangedEvent.md)

***

### google.retention.due

> **google.retention.due**: [`PluginGoogleRetentionDueEvent`](PluginGoogleRetentionDueEvent.md)
