
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginSecretDecl

> **PluginSecretDecl** = `object`

A vault entry the plugin will ask for, by name: `read` for `ctx.secrets.get`
(needs `secrets:read`), `broker` for `ctx.secrets.httpCall` or a git
credential (needs `secrets:broker`). `why` is shown as written at install.
A declaration, not a grant: the operator still grants it.

## Properties

### mode

> **mode**: `"read"` \| `"broker"`

***

### name

> **name**: `string`

***

### why?

> `optional` **why?**: `string`
