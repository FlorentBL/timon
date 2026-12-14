
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: RemoteDriverCodec

> **RemoteDriverCodec** = `object`

A provider with no process (HTTP, WebSocket…).

## Properties

### kind

> `readonly` **kind**: `"driver"`

## Methods

### extractSessionId()?

> `optional` **extractSessionId**(`ev`): `string` \| `null`

Cf. `ProcessDriverCodec.extractSessionId`.

#### Parameters

##### ev

[`NormalizedEvent`](NormalizedEvent.md)

#### Returns

`string` \| `null`

***

### openSession()

> **openSession**(`args`): [`SessionDriver`](../interfaces/SessionDriver.md)

`profileId`, `env` and `launch` are there for a provider registered natively; a definition built from a legacy dialect never has them.

#### Parameters

##### args

`Omit`\<[`RemoteSessionOpenArgs`](RemoteSessionOpenArgs.md), `"profileId"` \| `"launch"` \| `"env"`\> & `Partial`\<`Pick`\<[`RemoteSessionOpenArgs`](RemoteSessionOpenArgs.md), `"profileId"` \| `"launch"` \| `"env"`\>\>

#### Returns

[`SessionDriver`](../interfaces/SessionDriver.md)
