
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAuditQuery

> **PluginAuditQuery** = `object`

API 31 — which lines `auditLog` returns, newest first.

## Properties

### limit?

> `optional` **limit?**: `number`

1 to 1000, default 200; applied after the filters.

***

### operationId?

> `optional` **operationId?**: `string`

Only the lines of this operation.

***

### target?

> `optional` **target?**: `string`

Only the lines about this target (`user:<id>`), as written.
