
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginOutbox

> **PluginOutbox** = `object`

`ctx.outbox`, permission `http:outbound` (and `secrets:read` to name a vault
entry in `target`, `sign` or `auth`). The daemon sends each call, retries it
and signs it, so a plugin never holds the secret.

## Methods

### get()

> **get**(`id`): `Promise`\<[`PluginOutboxEntry`](PluginOutboxEntry.md) \| `undefined`\>

A call of this plugin, `undefined` when unknown or purged (7 days after it finished).

#### Parameters

##### id

`string`

#### Returns

`Promise`\<[`PluginOutboxEntry`](PluginOutboxEntry.md) \| `undefined`\>

***

### post()

> **post**(`target`, `body?`, `opts?`): `Promise`\<\{ `id`: `string`; \}\>

Queues one call and returns its id (also its `webhook-id`). The body is
 sent as JSON; `undefined` sends none.

#### Parameters

##### target

[`PluginOutboxTarget`](PluginOutboxTarget.md)

##### body?

`unknown`

##### opts?

[`PluginOutboxOptions`](PluginOutboxOptions.md)

#### Returns

`Promise`\<\{ `id`: `string`; \}\>
