
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: LineSessionOptions

> **LineSessionOptions** = `object`

## Properties

### codec

> `readonly` **codec**: [`LinesCodec`](LinesCodec.md)

***

### host

> `readonly` **host**: `Pick`\<[`SessionHost`](SessionHost.md), `"emit"`\>

***

### initialStdin

> `readonly` **initialStdin**: `string` \| `null`

What the launch put on stdin ahead of any prompt (`SpawnResult.initialStdin`):
 the first message travels in the launch, not through `prompt`.

***

### io

> `readonly` **io**: [`SessionStdio`](SessionStdio.md)

***

### transport

> `readonly` **transport**: `"stdio-persistent"` \| `"process-per-turn"`

## Methods

### onActivity()?

> `optional` **onActivity**(): `void`

Any line the process printed, parsed or dropped: it is still the agent at
 work, and the runner's reaper reads that to tell a hung turn from a long one.

#### Returns

`void`

***

### onCodecError()?

> `optional` **onCodecError**(`error`, `line`): `void`

The provider's codec threw on a line. The line is dropped and the stream
 goes on: a provider is third-party code reading a third-party program's
 output, and one malformed line must not take the daemon down with it.
 Default: a single warning per driver.

#### Parameters

##### error

`unknown`

##### line

`string`

#### Returns

`void`

***

### onOverflow()?

> `optional` **onOverflow**(): `void`

A line past the ceiling was dropped whole.

#### Returns

`void`
