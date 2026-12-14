
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PermissionDecision

> **PermissionDecision** = `object`

Backends with no local process (`transport: 'remote'`); exported in API 7.

## Properties

### allow

> `readonly` **allow**: `boolean`

***

### scope?

> `readonly` `optional` **scope?**: [`ApprovalScope`](ApprovalScope.md)

Only with `allow`, and only one the request listed in `scopes`.
