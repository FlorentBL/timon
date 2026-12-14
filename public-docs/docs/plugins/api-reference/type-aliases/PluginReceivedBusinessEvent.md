
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginReceivedBusinessEvent

> **PluginReceivedBusinessEvent** = `object`

A business event of another plugin, as a listener receives it: the payload
validated by the publisher's `payloadSchema`, in the account it was published
for. A copy per listener; the publisher's connection id is not passed on.

## Properties

### id

> `readonly` **id**: `string`

The publisher's stable id: a retried publication repeats it, dedupe on it.

***

### identity

> `readonly` **identity**: [`PluginIntegrationIdentity`](PluginIntegrationIdentity.md)

***

### occurredAt

> `readonly` **occurredAt**: `number`

***

### payload

> `readonly` **payload**: [`PluginJsonValue`](PluginJsonValue.md)

***

### type

> `readonly` **type**: `string`

Full name, `<plugin>:<name>@<version>`.
