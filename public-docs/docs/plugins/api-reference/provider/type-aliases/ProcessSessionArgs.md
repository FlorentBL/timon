
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProcessSessionArgs

> **ProcessSessionArgs** = `Omit`\<[`SessionOpenArgs`](SessionOpenArgs.md), `"profileId"` \| `"launch"`\> & `object`

What the daemon hands the engine for a process it spawned.

## Type Declaration

### initialStdin?

> `readonly` `optional` **initialStdin?**: `string` \| `null`

What the launch wrote ahead of any prompt (`SpawnResult.initialStdin`). Only
 a lines codec reads it; a protocol driver writes its own handshake.

### onActivity()?

> `optional` **onActivity**(): `void`

Raw activity on stdout, parsed or not (lines codec).

#### Returns

`void`

### onCodecError()?

> `optional` **onCodecError**(`error`, `line`): `void`

The lines codec threw on a line; it was dropped (lines codec).

#### Parameters

##### error

`unknown`

##### line

`string`

#### Returns

`void`

### onOverflow()?

> `optional` **onOverflow**(): `void`

A stdout line past the ceiling was dropped (lines codec).

#### Returns

`void`
