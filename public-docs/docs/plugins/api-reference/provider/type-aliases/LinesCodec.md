
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: LinesCodec

> **LinesCodec** = `object`

A line-oriented CLI: it talks, one JSON object per line, and listens on
 stdin (or, per turn, on its argv).

## Properties

### kind

> `readonly` **kind**: `"lines"`

## Methods

### answerHostRequest()?

> `optional` **answerHostRequest**(`io`, `requestId`, `answer`): `void`

Answers a `host_request` event `parseLine` produced (an MCP elicitation…),
on the process that emitted it. Must not throw, and must write nothing once
stdin is closed. Absent = the CLI never waits on its host, or this codec
cannot answer: the daemon then declines every request at once.

#### Parameters

##### io

[`SessionStdio`](SessionStdio.md)

##### requestId

`string`

##### answer

[`HostRequestAnswer`](HostRequestAnswer.md)

#### Returns

`void`

***

### extractSessionId()

> **extractSessionId**(`ev`): `string` \| `null`

The provider's session id carried by an event, if any. Must be pure.

#### Parameters

##### ev

[`NormalizedEvent`](NormalizedEvent.md)

#### Returns

`string` \| `null`

***

### parseLine()

> **parseLine**(`line`): [`NormalizedEvent`](NormalizedEvent.md)[]

One stdout line into 0..N normalized events; `[]` drops the line.

#### Parameters

##### line

`string`

#### Returns

[`NormalizedEvent`](NormalizedEvent.md)[]

***

### writeUserInput()

> **writeUserInput**(`io`, `text`, `images?`): `void`

A follow-up turn onto the persistent process. Never called for a
 `process-per-turn` provider: its next turn is a new launch.

#### Parameters

##### io

[`SessionStdio`](SessionStdio.md)

##### text

`string`

##### images?

[`ImageAttachment`](ImageAttachment.md)[]

#### Returns

`void`
