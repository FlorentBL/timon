
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderOsCredentials

> **ProviderOsCredentials** = `object`

One entry of the OS credential store, read-only.

## Methods

### invalidate()

> **invalidate**(`service`, `account?`): `void`

Forget a cached miss after an explicit sign-in or usage refresh; only a declared entry.

#### Parameters

##### service

`string`

##### account?

`string`

#### Returns

`void`

***

### read()

> **read**(`service`, `account?`): `Promise`\<`string` \| `null`\>

The secret stored under `service` (and `account`, when the manifest named one) in
the macOS login keychain, or null: not macOS, no such entry, locked, refused. Only
an entry the manifest declared in `provider.osCredentials`; never logged. The
secret is the CLI's own sign-in: read it, do not refresh it — a rotated refresh
token would sign the CLI out.

#### Parameters

##### service

`string`

##### account?

`string`

#### Returns

`Promise`\<`string` \| `null`\>
