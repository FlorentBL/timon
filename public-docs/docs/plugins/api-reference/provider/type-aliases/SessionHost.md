
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: SessionHost

> **SessionHost** = `object`

What the runner lends the driver.

## Methods

### ask()?

> `optional` **ask**(`req`, `wait?`): `Promise`\<[`SessionAskOutcome`](SessionAskOutcome.md)\>

A question the agent asks outside a tool use (an ACP agent's own blocking
request): the same card as the `question` tool, under the same rules — a
mission nobody watches never asks the person, a developer account is never
answered in their place. Absent on a host nobody can answer (a daemon
one-shot): the driver answers the agent "no answer" at once. `wait.signal`
retires the card when the agent no longer waits. Never rejects.

#### Parameters

##### req

[`SessionAskRequest`](SessionAskRequest.md)

##### wait?

[`PermissionWait`](PermissionWait.md)

#### Returns

`Promise`\<[`SessionAskOutcome`](SessionAskOutcome.md)\>

***

### emit()

> **emit**(`ev`): `void`

Same vocabulary as `parseLine`'s output (system:init, assistant,
 assistant_delta, user, result): everything downstream is unchanged. The
 driver emits the turn's `result` itself, before `prompt` resolves.

#### Parameters

##### ev

[`NormalizedEvent`](NormalizedEvent.md)

#### Returns

`void`

***

### requestPermission()

> **requestPermission**(`req`, `wait?`): `Promise`\<[`PermissionDecision`](PermissionDecision.md)\>

Only ever called under `permissionModel: 'protocol'`. Rejects → the
 driver must answer the agent with a denial, never leave it hanging.

#### Parameters

##### req

[`PermissionRequest`](PermissionRequest.md)

##### wait?

[`PermissionWait`](PermissionWait.md)

#### Returns

`Promise`\<[`PermissionDecision`](PermissionDecision.md)\>
