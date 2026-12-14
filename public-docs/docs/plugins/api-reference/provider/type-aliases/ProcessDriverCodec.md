
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProcessDriverCodec

> **ProcessDriverCodec** = `object`

A provider that speaks a session protocol over the process's pipes (ACP):
 it supplies the whole `SessionDriver`.

## Properties

### kind

> `readonly` **kind**: `"driver"`

## Methods

### extractSessionId()?

> `optional` **extractSessionId**(`ev`): `string` \| `null`

The provider's session id carried by an event. Default: the one `system:init` carries (`runtime.events.extractInitSessionId`).

#### Parameters

##### ev

[`NormalizedEvent`](NormalizedEvent.md)

#### Returns

`string` \| `null`

***

### openSession()

> **openSession**(`args`): [`SessionDriver`](../interfaces/SessionDriver.md)

`profileId` and `launch` are there for a provider registered natively (the profile it serves, for whom); a definition built from a legacy dialect never has them.

#### Parameters

##### args

`Omit`\<[`SessionOpenArgs`](SessionOpenArgs.md), `"profileId"` \| `"launch"`\> & `Partial`\<`Pick`\<[`SessionOpenArgs`](SessionOpenArgs.md), `"profileId"` \| `"launch"`\>\>

#### Returns

[`SessionDriver`](../interfaces/SessionDriver.md)
