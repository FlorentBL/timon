
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: LifecycleStrategy

> **LifecycleStrategy** = `object`

Hooks around a mission's life.

## Methods

### dispose()?

> `optional` **dispose**(`missionId`): `void`

#### Parameters

##### missionId

`string`

#### Returns

`void`

***

### enrich()?

> `optional` **enrich**(`ev`, `missionId`): [`NormalizedEvent`](NormalizedEvent.md)

#### Parameters

##### ev

[`NormalizedEvent`](NormalizedEvent.md)

##### missionId

`string`

#### Returns

[`NormalizedEvent`](NormalizedEvent.md)
