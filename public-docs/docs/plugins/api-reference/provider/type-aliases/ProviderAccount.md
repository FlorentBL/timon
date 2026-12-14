
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderAccount

> **ProviderAccount** = `object`

Which account a launch is for. Who may use which account is the core's; the sign-in flow is `declares.accounts`.

## Methods

### of()

> **of**(`profile`): [`ProviderAccountContext`](ProviderAccountContext.md) \| `undefined`

The account the profile of this launch runs on, or undefined for the host's own
sign-in. A provider that declared `accounts` MUST honour it: ignoring it would run
the mission on the host's subscription without a word. Only for a profile this plugin
registered.

#### Parameters

##### profile

[`ProfileRuntime`](ProfileRuntime.md)

#### Returns

[`ProviderAccountContext`](ProviderAccountContext.md) \| `undefined`

***

### osCredential()

> **osCredential**(`profile`, `service`, `missionId`): [`ProviderAccountOsCredential`](ProviderAccountOsCredential.md) \| `undefined`

API 18 — the OS credential-store entry (macOS keychain) the CLI keeps for the account
this profile runs on, for the launch of `missionId` being built, or undefined when it runs
on no account. `service` is a name the manifest declared in `provider.osCredentials`,
followed by `-` and the first 8 hex of sha256 of the account's folder (`configDir`, NFC),
the name Claude Code gives it. The daemon computes that suffix itself: any other name is
refused, the declared name alone (the host's own sign-in) and another account's included.
Meant for a CLI the mission's fence keeps from updating the keychain: copy the entry into
`configDir`, then remove it, so the folder is the only place the CLI keeps that sign-in.

#### Parameters

##### profile

[`ProfileRuntime`](ProfileRuntime.md)

##### service

`string`

##### missionId

`string`

#### Returns

[`ProviderAccountOsCredential`](ProviderAccountOsCredential.md) \| `undefined`

***

### readOsCredential()

> **readOsCredential**(`profile`, `service`, `options?`): `Promise`\<`string` \| `null`\>

API 20 — reads the same entry as `osCredential`, outside any launch: what a usage gauge
needs before the first mission on the account, or once the token a launch saw has expired.
Read-only: no hold to ask, nothing to remove, and the entry stays where it is. Same name
rule (a declared service followed by this account's suffix, computed by the daemon). Null
when the profile runs on no account, off macOS, when the entry is absent, or when the store
would not answer (locked, a prompt refused, a background service with no keychain); such a
miss is remembered for a minute so a polling gauge does not stack prompts. `fresh: true`
asks the store now, past that minute: for a person's explicit refresh only.

#### Parameters

##### profile

[`ProfileRuntime`](ProfileRuntime.md)

##### service

`string`

##### options?

###### fresh?

`boolean`

#### Returns

`Promise`\<`string` \| `null`\>
