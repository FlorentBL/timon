
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginGoogleScopeRequest

> **PluginGoogleScopeRequest** = `object`

Asks for a consent: to connect an account, to complete its scopes, or to
grant it to this plugin. `scopes` defaults to every scope the manifest
declares and may only name declared ones.

## Properties

### email?

> `optional` **email?**: `string`

The account to connect or complete; Google preselects it. Omitted, the person picks one.

***

### scopes?

> `optional` **scopes?**: [`PluginGoogleScope`](PluginGoogleScope.md)[]
