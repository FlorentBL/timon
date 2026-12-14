
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginIntegrationReceipt

> **PluginIntegrationReceipt** = `object`

A receipt as its owner may see it. Never the raw message, the reply, the
reply context or the delivery checkpoint: only a masked text preview.

## Properties

### attempts

> `readonly` **attempts**: `number`

***

### createdAt

> `readonly` **createdAt**: `number`

***

### externalId

> `readonly` **externalId**: `string`

The provider's id, with anything that looks like a credential masked.

***

### failedAt

> `readonly` **failedAt**: `number` \| `null`

***

### id

> `readonly` **id**: `string`

***

### lastError

> `readonly` **lastError**: `string` \| `null`

Scrubbed reason of the last failure.

***

### missionId

> `readonly` **missionId**: `string` \| `null`

***

### nextAt

> `readonly` **nextAt**: `number` \| `null`

Next retry while retrying; `null` once failed.

***

### preview

> `readonly` **preview**: `string`

First 200 characters of the message text, masked.

***

### stage

> `readonly` **stage**: `"inbox"` \| `"reply"`

`inbox`: the mission is not created yet; `reply`: the answer is not delivered yet.

***

### status

> `readonly` **status**: [`PluginIntegrationReceiptStatus`](PluginIntegrationReceiptStatus.md)
