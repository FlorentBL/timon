
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountProvider

> **PluginAccountProvider** = `object`

API 15 — the account provider (`ctx.accountProvider`, sensitive permission
`accounts:provision`, signed or bundled plugins only). The way an account other
than the first superadmin comes to exist: the core runs the creation (licence
quota, unique e-mail, its own password hash) and opens the session (its own
cookie). One plugin at a time holds it: the first to call it, until unloaded.

## Methods

### audit()

> **audit**(`action`, `target?`, `detail?`): `void`

Writes an audit line in the plugin's name (`plugin:<id>`), for the account of
the current request when there is one. An action and a target.

API 31 — `detail` adds the gesture's `operationId` and what changed
(`before` / `after`, e.g. `{ groups: [...] }`), never a secret: see
`PluginAuditDetail`. A detail that breaks its rules refuses the whole call
(`invalid`), so nothing half-written reaches the log.

#### Parameters

##### action

`string`

##### target?

`string` \| `null`

##### detail?

[`PluginAuditDetail`](PluginAuditDetail.md)

#### Returns

`void`

***

### auditLog()

> **auditLog**(`query?`): [`PluginAuditEntry`](PluginAuditEntry.md)[]

The latest lines of the install's audit log, newest first (1 to 1000, default 200).
API 31 — a `PluginAuditQuery` narrows them to one operation or one target;
a number is still the limit.

#### Parameters

##### query?

`number` \| [`PluginAuditQuery`](PluginAuditQuery.md)

#### Returns

[`PluginAuditEntry`](PluginAuditEntry.md)[]

***

### confirmEmail()

> **confirmEmail**(`userId`, `options?`): [`PluginProviderAccount`](PluginProviderAccount.md)

API 27 — confirms the address of an account that is not a superadmin, for when its
mailed code cannot arrive (an offline install, the mail service down): the
account's sessions stop being limited to confirming it. Offer it to a
superadmin only, as a person's gesture. Already confirmed: nothing changes.
Timon's mail service is not told, so a password reset by email stays refused
for that address until its owner confirms it with a code. Audited as
`user.email_confirmed_by_admin`. Absent on an older host: test `typeof` or declare 27.
API 31 — `options.operationId` is written on that line.

#### Parameters

##### userId

`string`

##### options?

[`PluginAccountOperation`](PluginAccountOperation.md)

#### Returns

[`PluginProviderAccount`](PluginProviderAccount.md)

***

### findByEmail()

> **findByEmail**(`email`): [`PluginProviderAccount`](PluginProviderAccount.md) \| `undefined`

The e-mail is compared the way the core stores it: trimmed, lower case.

#### Parameters

##### email

`string`

#### Returns

[`PluginProviderAccount`](PluginProviderAccount.md) \| `undefined`

***

### get()

> **get**(`userId`): [`PluginProviderAccount`](PluginProviderAccount.md) \| `undefined`

#### Parameters

##### userId

`string`

#### Returns

[`PluginProviderAccount`](PluginProviderAccount.md) \| `undefined`

***

### list()

> **list**(): [`PluginProviderAccount`](PluginProviderAccount.md)[]

Every account of the install, superadmins included, oldest first.

#### Returns

[`PluginProviderAccount`](PluginProviderAccount.md)[]

***

### onAccountChanged()

> **onAccountChanged**(`fn`): () => `void`

Called when an account's status changes (disabled, enabled again). Returns the unsubscribe.

#### Parameters

##### fn

(`change`) => `void`

#### Returns

() => `void`

***

### openSession()

> **openSession**(`userId`, `req`, `res`, `options?`): `void`

Opens a browser session for an active account that is not a superadmin, as a login would.
An account whose address was never confirmed by its mailed code (every account
`provision` creates) gets a session limited to confirming it: until the code is in,
that account reaches only the core's email-verification routes, even after a new sign-in.
Audited as `session.open`; from API 31 the line says whether the session is
limited (`after.emailConfirmationRequired`) and carries `options.operationId`.

#### Parameters

##### userId

`string`

##### req

[`PluginSessionRequest`](PluginSessionRequest.md)

##### res

[`PluginSessionResponse`](PluginSessionResponse.md)

##### options?

[`PluginAccountOperation`](PluginAccountOperation.md)

#### Returns

`void`

***

### provision()

> **provision**(`input`, `options?`): [`PluginProvisionedAccount`](PluginProvisionedAccount.md)

Creates an account. Never a superadmin. Refused beyond what the licence allows.
Audited as `user.create`, with the person behind the request when there is one.

API 31 — `options.operationId` ties the creation to its gesture. Called
again with the same operation for the same e-mail, while nobody ever signed
in to that account, it finishes the creation instead of refusing a
duplicate: the name, password and status given now replace the first ones,
the account's sessions close, the line is `user.create.resume`, and the
result says `resumed: true`. That is how a gesture cut after the account
existed (the plugin's own write failed) is retried. Any other existing
e-mail is still a `duplicate`.

#### Parameters

##### input

[`PluginProvisionInput`](PluginProvisionInput.md)

##### options?

[`PluginAccountOperation`](PluginAccountOperation.md)

#### Returns

[`PluginProvisionedAccount`](PluginProvisionedAccount.md)

***

### readLegacy()

> **readLegacy**(`table`): `Record`\<`string`, `unknown`\>[]

Reads one of the core's former account tables, whole, to migrate it into the
plugin's own database: a closed list, read only, for the holder only. The rows
come from the file the core wrote them to when they left its schema; `[]` on
an install that never had them.

#### Parameters

##### table

[`PluginLegacyAccountTable`](PluginLegacyAccountTable.md)

#### Returns

`Record`\<`string`, `unknown`\>[]

***

### serveDirectory()

> **serveDirectory**(`fn`): () => `void`

API 20 — serves the people directory (`GET /api/users/directory`): who a
superadmin can name as the owner of a shared subscription account, or share
it with. Absent on an older host: test `typeof` or declare 20.

The core keeps the route and its access check (a superadmin, or the daemon
token), calls `fn` synchronously on each request, then keeps only the entries
whose `id` is an existing account, once each, as `{ id, name }`: a name that
is not a non-empty string of at most 200 characters is replaced by the
account's own. The core answers from its accounts table when `fn` throws,
returns something other than an array, or when no directory is served.
A new call replaces the previous one; the returned function stops serving it.
Released with the provider when the plugin unloads.

#### Parameters

##### fn

(`viewer`) => readonly [`PluginDirectoryEntry`](PluginDirectoryEntry.md)[]

#### Returns

() => `void`

***

### update()

> **update**(`userId`, `patch`, `options?`): [`PluginProviderAccount`](PluginProviderAccount.md)

Changes an account that is not a superadmin; a superadmin is refused whole.
Each change is one audit line: `user.rename` and `user.enable` / `user.disable`
keep the value before and after (API 31), `user.set_password` only says it changed.
API 31 — `options.operationId` is written on those lines.

#### Parameters

##### userId

`string`

##### patch

[`PluginProviderAccountPatch`](PluginProviderAccountPatch.md)

##### options?

[`PluginAccountOperation`](PluginAccountOperation.md)

#### Returns

[`PluginProviderAccount`](PluginProviderAccount.md)
