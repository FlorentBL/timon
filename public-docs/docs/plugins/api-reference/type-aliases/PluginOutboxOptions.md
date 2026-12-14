
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginOutboxOptions

> **PluginOutboxOptions** = `object`

## Properties

### auth?

> `optional` **auth?**: `object`

A header built from a granted vault entry: `Authorization: Bearer <value>` by default;
 `scheme: ''` sends the value alone (`X-Api-Key: <value>`, the default off `Authorization`).

#### header?

> `optional` **header?**: `string`

#### scheme?

> `optional` **scheme?**: `string`

#### secret

> **secret**: `string`

***

### headers?

> `optional` **headers?**: `Record`\<`string`, `string`\>

Non-secret headers. Credentials go through `auth`, never here.

***

### key?

> `optional` **key?**: `string`

Calls sharing a key leave in order (e.g. `todo:42`: outcome, then closure).

***

### method?

> `optional` **method?**: [`PluginOutboxMethod`](PluginOutboxMethod.md)

***

### sign?

> `optional` **sign?**: `object`

Standard Webhooks signature with this granted vault entry (`whsec_…` or raw).

#### secret

> **secret**: `string`
