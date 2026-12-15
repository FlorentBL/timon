
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginProvisionedAccount

> **PluginProvisionedAccount** = `object`

An account created by the account provider, as the core stored it.

## Properties

### email

> **email**: `string`

***

### id

> **id**: `string`

***

### name

> **name**: `string`

***

### resumed?

> `optional` **resumed?**: `boolean`

API 31 — `true` when `provision` finished a creation that an earlier call
of the same operation started (see `PluginAccountOperation`), instead of
creating the account. Absent otherwise, and on an older host.

***

### status

> **status**: `"active"` \| `"invited"`
