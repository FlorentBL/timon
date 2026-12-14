
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginMessage

> **PluginMessage** = `object`

A message as a plugin reads it.

## Properties

### createdAt

> **createdAt**: `number`

***

### from

> **from**: `string`

The agent that wrote it, or `plugin:<id>`.

***

### id

> **id**: `string`

***

### inReplyTo

> **inReplyTo**: `string` \| `null`

***

### kind

> **kind**: `MessageKind`

***

### payload

> **payload**: `string`

The text; a JSON object travels as its JSON.

***

### pickedAt

> **pickedAt**: `number` \| `null`

***

### status

> **status**: `MessageStatus`

***

### to

> **to**: `string`
