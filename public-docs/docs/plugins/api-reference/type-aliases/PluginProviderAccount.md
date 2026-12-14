
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginProviderAccount

> **PluginProviderAccount** = `object`

An account as the account provider reads it: never a credential.

## Properties

### createdAt

> **createdAt**: `number`

***

### email

> **email**: `string`

***

### emailUnverified?

> `optional` **emailUnverified?**: `boolean`

API 27 — the address still waits for its mailed code: nobody proved they
read it. Absent on an older host.

***

### id

> **id**: `string`

***

### isSuperadmin

> **isSuperadmin**: `boolean`

***

### lastLoginAt

> **lastLoginAt**: `number` \| `null`

***

### name

> **name**: `string`

***

### status

> **status**: `"active"` \| `"disabled"` \| `"invited"`
