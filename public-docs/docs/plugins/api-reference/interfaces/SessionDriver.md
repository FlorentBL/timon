
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Interface: SessionDriver

Backends with no local process (`transport: 'remote'`); exported in API 7.

## Properties

### info

> `readonly` **info**: [`SessionInfo`](../type-aliases/SessionInfo.md) \| `null`

Null until `start` resolved. Read it to adapt, instead of testing a name.

## Methods

### cancel()

> **cancel**(): `Promise`\<`void`\>

Stop the running turn. The turn still resolves, with `cancelled`.

#### Returns

`Promise`\<`void`\>

***

### close()

> **close**(): `void`

Release listeners and reject what is pending. The runner owns the process
 and kills it; the driver never does.

#### Returns

`void`

***

### prompt()

> **prompt**(`text`, `images?`): `Promise`\<[`TurnOutcome`](../type-aliases/TurnOutcome.md)\>

One turn. Resolves when the agent finished it; rejects when the process
 died or the stream closed under it (pending requests never hang).

#### Parameters

##### text

`string`

##### images?

[`ImageAttachment`](../type-aliases/ImageAttachment.md)[]

#### Returns

`Promise`\<[`TurnOutcome`](../type-aliases/TurnOutcome.md)\>

***

### setModel()?

> `optional` **setModel**(`model`): `Promise`\<`boolean`\>

Cf. `Backend.setModel`, but for the session this driver holds. Absent =
 no live switch. NEVER during a turn.

#### Parameters

##### model

`string`

#### Returns

`Promise`\<`boolean`\>

***

### start()

> **start**(): `Promise`\<[`SessionInfo`](../type-aliases/SessionInfo.md)\>

Handshake, then open (or reopen) the session. Rejects when the agent
 cannot speak the protocol or refuses to authenticate; the message is safe
 to show.

#### Returns

`Promise`\<[`SessionInfo`](../type-aliases/SessionInfo.md)\>

***

### steer()?

> `optional` **steer**(`text`): `Promise`\<`boolean`\>

Redirect the turn that is running: an instruction the agent takes into
 account before it finishes, instead of waiting for the turn's end. Resolves
 `true` when the agent took it, `false` when there is no running turn to
 steer (nothing was sent). Absent = the runner steers by stopping the turn
 (`cancel`) and sending the instruction as the next prompt of the same
 session: the agent loses the step it was in, never the conversation.

#### Parameters

##### text

`string`

#### Returns

`Promise`\<`boolean`\>
