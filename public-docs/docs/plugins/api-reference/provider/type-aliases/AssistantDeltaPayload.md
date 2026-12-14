
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: AssistantDeltaPayload

> **AssistantDeltaPayload** = `object`

`mode` exists because dialects do not stream the same way: claude emits
increments (`append`); a CLI that re-emitted the accumulated text on every
update would declare `replace`. The UI applies the mode without knowing
which backend is running.

## Properties

### mode

> **mode**: `"append"` \| `"replace"`

***

### text

> **text**: `string`
