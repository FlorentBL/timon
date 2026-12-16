
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginGoogleAccount

> **PluginGoogleAccount** = `Readonly`\<\{ `email`: `string`; `grantedScopes`: readonly [`PluginGoogleScope`](PluginGoogleScope.md)[]; `id`: `string`; `scopes`: readonly [`PluginGoogleScope`](PluginGoogleScope.md)[]; `services`: readonly [`PluginGoogleService`](PluginGoogleService.md)[]; `state`: [`PluginGoogleAccountState`](PluginGoogleAccountState.md); \}\>

A Google account this plugin was granted. An account the person never
granted to this plugin is not listed: its address stays unknown to it.
