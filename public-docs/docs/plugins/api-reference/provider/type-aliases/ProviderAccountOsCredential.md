
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderAccountOsCredential

> **ProviderAccountOsCredential** = `object`

One account's entry in the OS credential store. Off macOS, `read` answers null and `remove`
`removed`. Deleting it is only safe while nothing can write it: the daemon says when that is
(`held`), and checks it again in the very run of the delete.

## Methods

### held()

> **held**(): [`ProviderAccountOsCredentialHold`](ProviderAccountOsCredentialHold.md) \| `null`

Why the entry must stay where it is right now (`ProviderAccountOsCredentialHold`), or null when it may move.

#### Returns

[`ProviderAccountOsCredentialHold`](ProviderAccountOsCredentialHold.md) \| `null`

***

### read()

> **read**(): `Promise`\<`string` \| `null`\>

The secret, or null (absent, locked, refused). Asked now, never cached, never logged.

#### Returns

`Promise`\<`string` \| `null`\>

***

### remove()

> **remove**(`expected`): `Promise`\<[`ProviderAccountOsCredentialRemoval`](ProviderAccountOsCredentialRemoval.md)\>

Deletes the entry if it still holds `expected` (what `read` gave and was copied) and
nothing holds it: `removed` once none is left, `changed` when it holds another value now,
a hold when one appeared meanwhile (both left as they are), `refused` when the store said
no (locked keychain).

#### Parameters

##### expected

`string`

#### Returns

`Promise`\<[`ProviderAccountOsCredentialRemoval`](ProviderAccountOsCredentialRemoval.md)\>
