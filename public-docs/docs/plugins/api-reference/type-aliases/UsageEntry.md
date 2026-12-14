
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: UsageEntry

> **UsageEntry** = `object`

One backend's usage, as a PLUGIN sees it (`ctx.usage`, permission
`usage:read`).

Three states, never confused, in two fields rather than an enum a plugin
would have to keep in sync with the daemon:

  - `available: true`             → `usage` carries real numbers;
  - `available: false`, `connected: false` → probe exists, no CLI session;
  - `available: false`, no `error` → no probe exists for this profile. The
                                     caller displays NOTHING, not a zero;
  - `available: false` + `error`  → a probe exists and failed (network,
                                     5xx). Transient.

Nothing here identifies a credential: no token, no file path, no auth
material — a plugin reads utilisation, never the means of obtaining it.

## Properties

### available

> **available**: `boolean`

***

### backend

> **backend**: `string`

***

### brand

> **brand**: `string` \| `null`

***

### connected?

> `optional` **connected?**: `boolean`

Present when a probe exists but there is no CLI session.

***

### error?

> `optional` **error?**: `string`

***

### label

> **label**: `string`

***

### reason?

> `optional` **reason?**: `string`

***

### usage

> **usage**: [`AccountUsage`](AccountUsage.md) \| `null`

***

### vendor

> **vendor**: `string`
