
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAuditEntry

> **PluginAuditEntry** = `object`

One line of the install's audit log. `actor` names a non-human caller (`plugin:<id>`, `daemon`).

## Properties

### action

> **action**: `string`

***

### actor

> **actor**: `string` \| `null`

***

### after?

> `optional` **after?**: `Record`\<`string`, [`PluginAuditValue`](PluginAuditValue.md)\>

API 31 — the values after the change, when the line kept them.

***

### at

> **at**: `number`

***

### before?

> `optional` **before?**: `Record`\<`string`, [`PluginAuditValue`](PluginAuditValue.md)\>

API 31 — the values before the change, when the line kept them.

***

### id

> **id**: `string`

***

### operationId?

> `optional` **operationId?**: `string` \| `null`

API 31 — the gesture the line belongs to; `null` when none was given. Absent on an older host.

***

### target

> **target**: `string` \| `null`

***

### userId

> **userId**: `string` \| `null`
