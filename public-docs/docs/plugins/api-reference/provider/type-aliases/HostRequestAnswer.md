
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: HostRequestAnswer

> **HostRequestAnswer** = `object`

The host's answer, the same three actions for every kind: `accept` (with the
values entered, for a form), `decline` (the user, or Timon on their behalf,
said no), `cancel` (nobody answered: dismissed, timed out, turn stopped).

## Properties

### action

> **action**: `"accept"` \| `"decline"` \| `"cancel"`

***

### content?

> `optional` **content?**: `object`

#### Index Signature

\[`field`: `string`\]: [`HostRequestValue`](HostRequestValue.md)
