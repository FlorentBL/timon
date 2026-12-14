
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginPermissionChoice

> **PluginPermissionChoice** = `object`

API 16 — actions that are levels of one thing (the Providers screen): an
editor offers ONE choice instead of a checkbox per action. Options go from
the widest to the narrowest; the current one is the first whose `grants`
the role holds, the last (no grant) otherwise. Picking one removes the
grants of the others and adds its own. Its actions are in `actions` too.

## Properties

### description

> **description**: `string`

***

### key

> **key**: `string`

Stable: an editor may key its translations on it (`providers`).

***

### label

> **label**: `string`

***

### options

> **options**: `object`[]

#### description

> **description**: `string`

#### grants

> **grants**: `string`[]

#### key

> **key**: `string`

#### label

> **label**: `string`
