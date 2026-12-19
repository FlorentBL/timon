
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginBackendAccount

> **PluginBackendAccount** = `object`

Administration and system, API 10 — every permission is sensitive:
`ctx.secrets` (`secrets:list` / `secrets:manage` / `secrets:broker`),
`ctx.users`, `backendAccounts` (`accounts:*`, a superadmin's
request), `ctx.plugins` and `ctx.modules` (`plugins:*`), `ctx.system`
(`system:read` / `system:logs`), `ctx.backup`, `ctx.browser`,
`ctx.docs`, `ctx.license` (edition, and from API 32 the licence features
the manifest declares). Refusals carry a
`PluginAdminErrorCode`.

## Properties

### backend

> **backend**: `string`

***

### grantedTo

> **grantedTo**: `string`[]

Accounts the owner shared it with.

***

### id

> **id**: `string`

***

### instance

> **instance**: `string`

What `agents` and tasks name: `<backend>@<account>`.

***

### name

> **name**: `string`

***

### ownerUserId

> **ownerUserId**: `string` \| `null`

***

### state

> **state**: `AccountState`
