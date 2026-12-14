
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginBusinessEvents

> **PluginBusinessEvents** = `object`

Additive public facades, available from apiVersion 3.

## Methods

### on()

> **on**(`type`, `handler`): () => `void`

Listens to a business event of another plugin, by its full name, which the
manifest lists in `listens`. `events:listen`. Works before the publisher
registers the event. Returns the function that stops listening.

#### Parameters

##### type

`string`

##### handler

[`PluginBusinessEventHandler`](PluginBusinessEventHandler.md)

#### Returns

() => `void`

***

### publish()

> **publish**(`type`, `input`, `options?`): `Promise`\<`string`[]\>

An explicit owner requires events:publish:users. Requests can only name their own account.

#### Parameters

##### type

`string`

##### input

[`PluginBusinessEventInput`](PluginBusinessEventInput.md)

##### options?

###### connectionId?

`string`

###### ownerUserId?

`string`

#### Returns

`Promise`\<`string`[]\>

***

### register()

> **register**(`definition`): () => `void`

#### Parameters

##### definition

[`PluginBusinessEventDefinition`](PluginBusinessEventDefinition.md)

#### Returns

() => `void`
