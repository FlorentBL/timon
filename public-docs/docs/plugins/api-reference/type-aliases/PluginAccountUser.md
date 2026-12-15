
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountUser

> **PluginAccountUser** = `object`

Administration and system, API 10 — every permission is sensitive:
`ctx.secrets` (`secrets:list` / `secrets:manage` / `secrets:broker`),
`ctx.users`, `backendAccounts` (`accounts:*`, a superadmin's
request), `ctx.plugins` and `ctx.modules` (`plugins:*`), `ctx.system`
(`system:read` / `system:logs`), `ctx.backup`, `ctx.browser`,
`ctx.docs`, `ctx.license` (edition, and from API 32 the licence features
the manifest declares). Refusals carry a
`PluginAdminErrorCode`.

## Properties

### createdAt

> **createdAt**: `number`

***

### email

> **email**: `string`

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
