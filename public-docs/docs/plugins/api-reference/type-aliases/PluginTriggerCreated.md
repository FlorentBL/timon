
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTriggerCreated

> **PluginTriggerCreated** = `object`

What `create` returns: the secrets are in this reply and nowhere else.

## Properties

### outboundSecret?

> `optional` **outboundSecret?**: `string`

A `webhook` action: the secret that signs what the trigger sends.

***

### secret?

> `optional` **secret?**: `string`

Authenticated webhook: the secret the sender signs with.

***

### trigger

> **trigger**: [`PluginOwnTrigger`](PluginOwnTrigger.md)
