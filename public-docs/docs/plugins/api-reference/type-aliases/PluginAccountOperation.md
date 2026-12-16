
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountOperation

> **PluginAccountOperation** = `object`

API 31 — the administrative gesture a call belongs to. One gesture (an
invitation issued then accepted, a member moved between groups) writes
several audit lines, in the core and in the plugin's own database: the same
`operationId` on each tells which belong together and whether an
interrupted gesture finished. 1 to 64 letters, digits, `.`, `_`, `:` or `-`,
chosen by the plugin (the id of its invitation, of its job). Never a secret
nor something derived from one: the invitation's token or its hash are not
an operation id. Ignored by an older host, where the argument does not exist.

## Properties

### operationId?

> `optional` **operationId?**: `string`
