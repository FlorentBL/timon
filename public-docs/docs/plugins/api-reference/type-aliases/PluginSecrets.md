
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginSecrets

> **PluginSecrets** = `object`

Read access to the secrets vault. Asynchronous although the local provider is
synchronous: an external provider (Doppler, Vault)
would need the network, and widening the signature later would mean a new
`apiVersion`.

## Methods

### get()

> **get**(`name`): `Promise`\<`string` \| `undefined`\>

The value granted to this plugin under `name`, or `undefined` when no grant
matches. Only a grant that names the plugin (`agent:plugin:<id>`) matches:
a `global` one is meant for agents and does not reach plugins. A `broker`
secret is never returned: its value does not leave the daemon, by name or
otherwise.

#### Parameters

##### name

`string`

#### Returns

`Promise`\<`string` \| `undefined`\>

***

### grant()

> **grant**(`name`, `scope`): `Promise`\<[`PluginSecretInfo`](PluginSecretInfo.md)\>

API 10, `secrets:manage`, a superadmin's request only. `scope` is
`project:<slug>` or `agent:<name>`; never `global`, never `agent:plugin:*`,
never `backend:*` (a reservation is the operator's).

#### Parameters

##### name

`string`

##### scope

`string`

#### Returns

`Promise`\<[`PluginSecretInfo`](PluginSecretInfo.md)\>

***

### httpCall()

> **httpCall**(`request`): `Promise`\<`BrokerHttpResult`\>

API 10, `secrets:broker` and `http:outbound`. An HTTP call under a
brokered identity granted to `agent:plugin:<id>`: the target must be both
among the identity's hosts and in the operator's `pluginPolicy.http.allow`
(refusal reason `policy-denied`), redirects are returned, never followed,
the value never comes back, every call is journalled.

#### Parameters

##### request

[`PluginHttpCallInput`](PluginHttpCallInput.md)

#### Returns

`Promise`\<`BrokerHttpResult`\>

***

### list()

> **list**(): `Promise`\<[`PluginSecretInfo`](PluginSecretInfo.md)[]\>

API 10, `secrets:list`: names, modes and grants of the vault, never a
value. A request needs the `secrets:manage` right and sees all of it; a
job sees what this plugin deposited and what it was granted.

#### Returns

`Promise`\<[`PluginSecretInfo`](PluginSecretInfo.md)[]\>

***

### revoke()

> **revoke**(`name`, `scope`): `Promise`\<[`PluginSecretInfo`](PluginSecretInfo.md)\>

API 10, `secrets:manage`, a superadmin's request only. Never `backend:*`:
 lifting a reservation would widen the key.

#### Parameters

##### name

`string`

##### scope

`string`

#### Returns

`Promise`\<[`PluginSecretInfo`](PluginSecretInfo.md)\>

***

### set()

> **set**(`input`): `Promise`\<[`PluginSecretInfo`](PluginSecretInfo.md)\>

API 10, `secrets:manage`. Creates a secret nobody else can read (no grant)
or, for a superadmin's request or a secret this plugin deposited, replaces
its value. Errors carry a `code` (`PluginAdminErrorCode`).

#### Parameters

##### input

[`PluginSecretInput`](PluginSecretInput.md)

#### Returns

`Promise`\<[`PluginSecretInfo`](PluginSecretInfo.md)\>
