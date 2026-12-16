
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountChange

> **PluginAccountChange** = `object`

Administration and system, API 10 — every permission is sensitive:
`ctx.secrets` (`secrets:list` / `secrets:manage` / `secrets:broker`),
`ctx.users`, `backendAccounts` (`accounts:*`, a superadmin's
request), `ctx.plugins` and `ctx.modules` (`plugins:*`), `ctx.system`
(`system:read` / `system:logs`), `ctx.backup`, `ctx.browser`,
`ctx.docs`, `ctx.license` (edition, and from API 32 the licence features
the manifest declares). Refusals carry a
`PluginAdminErrorCode`.

## Properties

### previous

> **previous**: `"active"` \| `"disabled"` \| `"invited"`

***

### status

> **status**: `"active"` \| `"disabled"` \| `"invited"`

***

### userId

> **userId**: `string`
