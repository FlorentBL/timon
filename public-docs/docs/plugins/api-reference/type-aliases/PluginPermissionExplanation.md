
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginPermissionExplanation

> **PluginPermissionExplanation** = `object`

API 31 — why a list of rights allows a request or not, as the core's own
evaluator reads it (`ctx.permissionSource.explain`).

## Properties

### allowed

> **allowed**: `boolean`

What the core answers for an account that holds exactly this list (not a superadmin).

***

### deniedBy

> **deniedBy**: `string`[]

Denies of the list that block it, with their leading `-`, once each, in list order. Any one of them refuses the request.

***

### grantedBy

> **grantedBy**: `string`[]

Grants of the list that cover the request (`*`, `plugins:*`, `missions:read:all` for `missions:read`), trimmed, once each, in list order.

***

### ignored

> **ignored**: `string`[]

Entries of the list the core skips because they are not rights.

***

### request

> **request**: `string`

The request, as given.
