
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ElicitationHostRequest

> **ElicitationHostRequest** = `object`

An MCP server asks the user to confirm or fill something in
(`elicitation/create`): `form` shows `message` and the fields of
`requestedSchema` (a flat JSON Schema object of primitive properties), `url`
sends the user to `url` and only asks whether they went through with it.
`requestedSchema` is the server's, as sent: the daemon reads it defensively.

## Properties

### elicitationId?

> `optional` **elicitationId?**: `string`

`url` mode: the server's id for this elicitation, which its later
 completion notification (`HOST_REQUEST_COMPLETE`) names.

***

### kind

> **kind**: `"elicitation"`

***

### message

> **message**: `string`

***

### mode

> **mode**: `"form"` \| `"url"`

***

### requestedSchema

> **requestedSchema**: \{\[`key`: `string`\]: `unknown`; \} \| `null`

***

### requestId

> **requestId**: `string`

The CLI's id for this request, handed back to `answerHostRequest`.

***

### serverName

> **serverName**: `string`

The MCP server asking, as the agent's configuration names it.

***

### type

> **type**: *typeof* [`HOST_REQUEST`](../variables/HOST_REQUEST.md)

***

### url?

> `optional` **url?**: `string`
