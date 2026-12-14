
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginUserConnection

> **PluginUserConnection** = `object`

A per-user connection (apiVersion 7). Holds secret NAMES, never their values.

## Properties

### allowPrivateNetwork

> `readonly` **allowPrivateNetwork**: `boolean`

Loopback, LAN and Tailscale addresses are refused unless this is true.

***

### approval

> `readonly` **approval**: [`PluginConnectionApproval`](PluginConnectionApproval.md)

Only an approved connection opens its origin to `ctx.fetch`.

***

### config

> `readonly` **config**: [`PluginJsonObject`](PluginJsonObject.md)

***

### enabled

> `readonly` **enabled**: `boolean`

***

### id

> `readonly` **id**: `string`

***

### identity

> `readonly` **identity**: [`PluginIntegrationIdentity`](PluginIntegrationIdentity.md)

***

### label

> `readonly` **label**: `string`

***

### pluginId

> `readonly` **pluginId**: `string`

***

### revision

> `readonly` **revision**: `number`

***

### secrets

> `readonly` **secrets**: readonly `string`[]

Names of the secrets deposited for this connection.

***

### type

> `readonly` **type**: `string`

Qualified type id: `<plugin>:<name>@<version>`.

***

### url

> `readonly` **url**: `string`
