
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Interface: Dialect

## Properties

### appliesPermissionMode?

> `readonly` `optional` **appliesPermissionMode?**: `boolean`

The provider applies the agent's `permission_mode` before it asks
(`PermissionStrategy.appliesMode`): the catalogue tells the UI, which then
does not say the agent's own rules decide. Absent = false.

***

### browserToolsHint?

> `readonly` `optional` **browserToolsHint?**: `string`

Line of the backend block telling the model how THIS CLI exposes Timon's
 browser, when the preamble's wording does not match what it sees.
 Absent = the preamble is enough.

***

### capabilities?

> `readonly` `optional` **capabilities?**: `Partial`\<[`BackendCapabilities`](../type-aliases/BackendCapabilities.md)\>

Cf. `BackendCapabilities`. A key left out = true; `false` = this agent
 cannot, whatever profile runs it.

***

### defaultCmd

> `readonly` **defaultCmd**: `string`

Default binary when the profile does not impose one.

***

### fenceUnixSockets?

> `readonly` `optional` **fenceUnixSockets?**: () => `boolean`

Whether the fence opens Unix sockets to the next launch
(`PermissionStrategy.fenceUnixSockets`). Absent = the fence's own rule.

#### Returns

`boolean`

***

### finishMissionOnExit

> `readonly` **finishMissionOnExit**: `boolean`

***

### hostedConnectors

> `readonly` **hostedConnectors**: `boolean`

Does the CLI bring the hosted-account connectors (claude.ai) ON TOP OF
 the MCPs TIMON declares to it? Determines what the agent has without
 configuration — notably semantic search of the vault.

***

### id

> `readonly` **id**: `string`

***

### localEnv?

> `readonly` `optional` **localEnv?**: [`LocalEnvPolicy`](../type-aliases/LocalEnvPolicy.md)

Cf. `LocalEnvPolicy`. Absent = a data file may set NO variable on this
 dialect — the safe default for a dialect that never needed one.

***

### maxPromptBytes?

> `readonly` `optional` **maxPromptBytes?**: `number`

Cf. `Backend.maxPromptBytes`.

***

### nativeCompact?

> `readonly` `optional` **nativeCompact?**: [`NativeCompact`](../type-aliases/NativeCompact.md)

Cf. `SessionStrategy.compact`: how the agent compacts its own session
 in place (slash command or programmatic hook). Absent = no native compaction.

***

### nativeRewind?

> `readonly` `optional` **nativeRewind?**: (`ctx`) => `Promise`\<\{ `resume`: `string` \| `null`; `resumeAt?`: `string`; \}\>

Cf. `SessionStrategy.rewind`. Absent = summary mode.

#### Parameters

##### ctx

###### events

readonly `object`[]

###### missionId

`string`

###### scratch

`string` \| `null`

###### sessionId

`string`

#### Returns

`Promise`\<\{ `resume`: `string` \| `null`; `resumeAt?`: `string`; \}\>

***

### nestedSandbox?

> `readonly` `optional` **nestedSandbox?**: [`NestedSandboxDeclaration`](../type-aliases/NestedSandboxDeclaration.md)

How a fenced launch turns the CLI's own sandbox off
(`PermissionStrategy.nestedSandbox`). Absent = nothing to turn off.

***

### permissionModel

> `readonly` **permissionModel**: `"none"` \| `"mcp-bridge"` \| `"sandbox"` \| `"protocol"`

Cf. `PermissionModel`. REQUIRED: a dialect must say how it
 arbitrates tool uses, otherwise the caller would have to guess.

***

### permissionsHint?

> `readonly` `optional` **permissionsHint?**: `string`

Line of the backend block telling the model how THIS CLI words a
 refused tool use, when its own message would send it the wrong way.
 Absent = the generic permissions line is enough.

***

### persistentProcess

> `readonly` **persistentProcess**: `boolean`

***

### rateLimitReporting

> `readonly` **rateLimitReporting**: `"none"` \| `"structured"` \| `"textual"`

Cf. `RateLimitReporting`. REQUIRED for the same reason: this is what
 distinguishes "no limit hit" from "we have no idea".

***

### sessionResumable

> `readonly` **sessionResumable**: `boolean`

Cf. `Backend.sessionResumable`.

***

### sessionStore

> `readonly` **sessionStore**: `"global"` \| `"per-mission"`

Cf. `Backend.sessionStore`.

***

### supportedPermissionModes?

> `readonly` `optional` **supportedPermissionModes?**: readonly `string`[]

The only permission modes the provider honours (`PermissionStrategy.supportedModes`):
`auto` left out (or an unset mode) runs in `acceptEdits` when listed, every
other one runs in `plan` (`resolveSupportedPermissionMode`). Absent = every
mode is honoured.

***

### thinkingControls?

> `readonly` `optional` **thinkingControls?**: readonly (`"levels"` \| `"budget"` \| `"toggle"`)[]

Kinds of thinking control this dialect can send for a CUSTOM provider's
model, read from the model's resolved `reasoning`. Absent = levels only:
`reasoningEffort` goes to the CLI as a level, so a budget or a switch must
not be offered for it.

***

### unfencedOnlyModes?

> `readonly` `optional` **unfencedOnlyModes?**: readonly `string`[]

Modes honoured only outside Timon's mission fence
(`PermissionStrategy.unfencedOnlyModes`): where the fence applies, they
leave the supported list. Absent = none.

## Methods

### accountUsage()?

> `optional` **accountUsage**(`profile`, `options?`): `Promise`\<[`AccountUsage`](../type-aliases/AccountUsage.md) \| `null`\>

Account-consumption probe. Absent = the CLI exposes no usage → the
caller returns "unknown", NEVER zero. When present, it may still
return `null` when the current profile is outside the frame where the
probe is true (third-party endpoint behind the same dialect, cf.
`kimi` profile).
It throws `UsageNotSignedInError` when there is no CLI session, and a
generic error on network / provider failure: "supported but disconnected"
and "supported but unavailable" are not "unsupported".

#### Parameters

##### profile

[`ProfileRuntime`](../type-aliases/ProfileRuntime.md)

##### options?

[`UsageProbeOptions`](../type-aliases/UsageProbeOptions.md)

#### Returns

`Promise`\<[`AccountUsage`](../type-aliases/AccountUsage.md) \| `null`\>

***

### answerHostRequest()?

> `optional` **answerHostRequest**(`proc`, `requestId`, `answer`): `void`

Cf. `Backend.answerHostRequest`.

#### Parameters

##### proc

`ChildProcessWithoutNullStreams`

##### requestId

`string`

##### answer

[`HostRequestAnswer`](../type-aliases/HostRequestAnswer.md)

#### Returns

`void`

***

### buildSpawn()

> **buildSpawn**(`opts`, `profile`): `Promise`\<[`SpawnResult`](../type-aliases/SpawnResult.md)\>

#### Parameters

##### opts

[`BuildSpawnOpts`](../type-aliases/BuildSpawnOpts.md)

##### profile

[`ProfileRuntime`](../type-aliases/ProfileRuntime.md)

#### Returns

`Promise`\<[`SpawnResult`](../type-aliases/SpawnResult.md)\>

***

### discoverModels()?

> `optional` **discoverModels**(`profile`): `Promise`\<(`string` \| [`DiscoveredModel`](../type-aliases/DiscoveredModel.md))[]\>

Model ids the CLI itself says this account may use, for a provider whose
offer depends on the account (an organisation's Copilot policy) and that
exposes no public HTTP enumeration (`BackendProfile.modelsEndpoint`).
Rejects when it cannot tell; the catalogue then keeps `profile.models`.
Absent = the profile's list is all there is.

#### Parameters

##### profile

[`ProfileRuntime`](../type-aliases/ProfileRuntime.md)

#### Returns

`Promise`\<(`string` \| [`DiscoveredModel`](../type-aliases/DiscoveredModel.md))[]\>

***

### dispose()?

> `optional` **dispose**(`missionId`): `void`

#### Parameters

##### missionId

`string`

#### Returns

`void`

***

### enrichEvent()?

> `optional` **enrichEvent**(`ev`, `missionId`): [`NormalizedEvent`](../type-aliases/NormalizedEvent.md)

Cf. `Backend.enrichEvent`.

#### Parameters

##### ev

[`NormalizedEvent`](../type-aliases/NormalizedEvent.md)

##### missionId

`string`

#### Returns

[`NormalizedEvent`](../type-aliases/NormalizedEvent.md)

***

### extractSessionId()

> **extractSessionId**(`ev`): `string` \| `null`

#### Parameters

##### ev

[`NormalizedEvent`](../type-aliases/NormalizedEvent.md)

#### Returns

`string` \| `null`

***

### hostedConnectorsFor()?

> `optional` **hostedConnectorsFor**(`env`): `boolean`

Does THIS profile get the hosted-account connectors? Read once, when the
 profile is bound, with the variables the profile itself declares (`env`,
 and `envFrom` resolved from the daemon's environment; a vault reference
 is not among them). For a CLI that cuts the connectors on a profile
 pointed at another vendor's endpoint, so the preamble does not announce
 what the model will not have. Absent = `hostedConnectors`, for every
 profile.

#### Parameters

##### env

`Readonly`\<`Record`\<`string`, `string`\>\>

#### Returns

`boolean`

***

### isSessionNotFoundError()?

> `optional` **isSessionNotFoundError**(`stderr`): `boolean`

#### Parameters

##### stderr

`string`

#### Returns

`boolean`

***

### openSession()?

> `optional` **openSession**(`args`): [`SessionDriver`](SessionDriver.md)

Cf. `Backend.openSession`. Absent = line-oriented dialect (every dialect
 before ACP). Present = the contract described at "Bidirectional session
 drivers". Must not touch the process's streams before `start()`.

#### Parameters

##### args

[`SessionOpenArgs`](../type-aliases/SessionOpenArgs.md)

#### Returns

[`SessionDriver`](SessionDriver.md)

***

### parseLine()

> **parseLine**(`line`): [`NormalizedEvent`](../type-aliases/NormalizedEvent.md)[]

#### Parameters

##### line

`string`

#### Returns

[`NormalizedEvent`](../type-aliases/NormalizedEvent.md)[]

***

### permissionsByAgent()?

> `optional` **permissionsByAgent**(`profileId`): `boolean`

Does the agent behind THIS profile arbitrate its own tool uses and never
ask TIMON (cf. `SessionCapabilities.permissionsByAgent`)? Known before any
session opens, so the catalogue can say so: the UI shows "permissions
handled by the agent" instead of promising a card that will never come.
Absent = false.

#### Parameters

##### profileId

`string`

#### Returns

`boolean`

***

### setModel()?

> `optional` **setModel**(`proc`, `model`): `Promise`\<`boolean`\>

Cf. `Backend.setModel`. Absent = the dialect cannot switch live;
 the caller falls back to persisting the override.

#### Parameters

##### proc

`ChildProcessWithoutNullStreams`

##### model

`string`

#### Returns

`Promise`\<`boolean`\>

***

### spans()?

> `optional` **spans**(`ev`, `state`, `eventId`): [`SpanOp`](../type-aliases/SpanOp.md)[]

Trace spans this event opens or closes. `state` is the
mission's open-span bookkeeping, mutated in place; `eventId` is the
`events.id` of the persisted line (span `seq` / `event_id_*`). Absent =
the dialect is not traced: the caller records nothing, never guesses.
Must not throw on an unexpected payload — return `[]` instead.

#### Parameters

##### ev

[`NormalizedEvent`](../type-aliases/NormalizedEvent.md)

##### state

[`SpanState`](../type-aliases/SpanState.md)

##### eventId

`number`

#### Returns

[`SpanOp`](../type-aliases/SpanOp.md)[]

***

### writeUserInput()

> **writeUserInput**(`proc`, `text`, `images?`): `void`

#### Parameters

##### proc

`ChildProcessWithoutNullStreams`

##### text

`string`

##### images?

[`ImageAttachment`](../type-aliases/ImageAttachment.md)[]

#### Returns

`void`
