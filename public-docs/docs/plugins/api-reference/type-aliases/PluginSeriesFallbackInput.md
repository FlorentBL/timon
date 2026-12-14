
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginSeriesFallbackInput

> **PluginSeriesFallbackInput** = `object`

## Properties

### apply?

> `optional` **apply?**: `boolean`

Apply the rule at once to the PENDING/BLOCKED tasks of the scope. Default true.

***

### backend

> **backend**: `string` \| `null`

`null` = this scope never falls back (not the same as setting nothing).

***

### group?

> `optional` **group?**: `string` \| `null`

Plan group the rule governs (≤ 60 chars); absent = the whole series.
 Never on `orchestrator`.

***

### model?

> `optional` **model?**: `string`

***

### scope

> **scope**: `string`
