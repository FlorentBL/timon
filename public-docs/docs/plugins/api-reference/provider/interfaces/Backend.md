
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Interface: Backend

## Properties

### browserToolsHint?

> `readonly` `optional` **browserToolsHint?**: `string`

Cf. `Dialect.browserToolsHint`.

***

### finishMissionOnExit

> `readonly` **finishMissionOnExit**: `boolean`

Whether the orchestrator should mark the TIMON mission as finished
 when the subprocess exits. Claude: yes (its process exits = chat
 ended). Codex: no (each turn is its own process; mission outlives
 the process and is closed only on explicit kill or new turn).

***

### hostedConnectors

> `readonly` **hostedConnectors**: `boolean`

Hosted-account connectors available on top of TIMON MCPs.

***

### maxPromptBytes?

> `readonly` `optional` **maxPromptBytes?**: `number`

Maximum size, in UTF-8 BYTES, of the kickoff message this backend
accepts in ONE invocation. Absent = no known ceiling (the message goes
through stdin, which has none).

Concerns dialects that pass the prompt via argv: Linux refuses any
argument exceeding MAX_ARG_STRLEN (128 KiB) with E2BIG, and the spawn
fails BEFORE the CLI starts. A caller that builds a large kickoff
(cf. `switchMissionBackend`) must therefore bound its context to this.

***

### name

> `readonly` **name**: `string`

***

### nativeCompact?

> `readonly` `optional` **nativeCompact?**: [`NativeCompact`](../type-aliases/NativeCompact.md)

Cf. `Dialect.nativeCompact`. Absent = the agent cannot compact its own
 session: a compaction summarizes and forks.

***

### permissionModel

> `readonly` **permissionModel**: `"none"` \| `"mcp-bridge"` \| `"sandbox"` \| `"protocol"`

CLI permission model (cf. `PermissionModel`). Every permission
 decision on the orchestrator or UI side is read HERE, never from `name`.

***

### permissionsHint?

> `readonly` `optional` **permissionsHint?**: `string`

Cf. `Dialect.permissionsHint`.

***

### persistentProcess

> `readonly` **persistentProcess**: `boolean`

True for backends that keep a single process alive across user turns
 (Claude). False for one-shot per-turn backends (Codex). Controls
 whether `sendToAgent` writes to stdin or re-spawns.

***

### rateLimitReporting

> `readonly` **rateLimitReporting**: `"none"` \| `"structured"` \| `"textual"`

What the stream says about a usage limit (cf. `RateLimitReporting`).

***

### sessionResumable

> `readonly` **sessionResumable**: `boolean`

Does the session survive process death, so that a `--resume` in a NEW
process finds the thread again?

Do not confuse with `persistentProcess`, which only says whether the CLI
keeps a process alive between two turns. The two properties used to be
conflated: the wake-loop refused to wake IN PLACE any one-shot mission,
so grok missions — whose per-mission GROK_HOME survives and whose `-r`
does find the thread (verified) — always restarted on a new mission,
without the in-progress plan's context.

`true` for codex: its per-mission CODEX_HOME outlives a kill
until the retention purge, and a resume that misses the rollout is replayed
on a fresh thread by `session.notFound`.

Says nothing about whether the backend reports a session at all: a one-shot
declared `false` still resumes within its mission when it reports one. What
decides a context replay is what the backend did (`owesContextReplay`).

***

### sessionStore

> `readonly` **sessionStore**: `"global"` \| `"per-mission"`

WHERE the session lives: in a CLI-global store (`global`, cf. claude,
whose `~/.claude` survives everything and knows ALL sessions) or in the
per-mission scratch TIMON builds for it (`per-mission`, cf. grok and its
GROK_HOME, codex and its CODEX_HOME).

What this decides: can we resume ANOTHER mission's session? Wake-by-spawn
(a new mission started on the agent's latest session) only makes sense
in `global` — in `per-mission`, the new mission gets an empty scratch,
`--resume` finds nothing and the turn restarts from scratch after a
wasted round-trip. Resume INSIDE the same mission depends only on
`sessionResumable`.

## Methods

### accountUsage()?

> `optional` **accountUsage**(`options?`): `Promise`\<[`AccountUsage`](../type-aliases/AccountUsage.md) \| `null`\>

Account consumption, or `null` if the probe does not apply to the
 profile. Absent = backend with no exposed usage (cf. `Dialect.accountUsage`).

#### Parameters

##### options?

[`UsageProbeOptions`](../type-aliases/UsageProbeOptions.md)

#### Returns

`Promise`\<[`AccountUsage`](../type-aliases/AccountUsage.md) \| `null`\>

***

### answerHostRequest()?

> `optional` **answerHostRequest**(`proc`, `requestId`, `answer`): `void`

Answers a `host_request` the live process emitted and waits on, by
`requestId`. Must not throw, and must do nothing once the process's stdin
is closed: the daemon also answers `cancel` to a process that is dying.

OPTIONAL: absent ⇒ the backend cannot answer, and the daemon declines the
request without asking anyone (nobody could hear the answer).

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

> **buildSpawn**(`opts`): `Promise`\<[`SpawnResult`](../type-aliases/SpawnResult.md)\>

Build the spawn command, args, env and any initial stdin payload.

#### Parameters

##### opts

[`BuildSpawnOpts`](../type-aliases/BuildSpawnOpts.md)

#### Returns

`Promise`\<[`SpawnResult`](../type-aliases/SpawnResult.md)\>

***

### dispose()?

> `optional` **dispose**(`missionId`): `void`

Cleanup of per-mission resources created by the backend (scratch dir,
 sockets…), called when the mission is explicitly killed. Optional:
 backends with no on-disk state do not implement it.

#### Parameters

##### missionId

`string`

#### Returns

`void`

***

### enrichEvent()?

> `optional` **enrichEvent**(`ev`, `missionId`): [`NormalizedEvent`](../type-aliases/NormalizedEvent.md)

Completes a parsed event with what only the mission's on-disk state
 knows, before it is persisted (codex: the context-window snapshot, which
 its stdout never carries). Must not throw; absent = events pass as-is.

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

Extract a session/thread id from a normalized event, if present.
 Returned values are persisted on the mission row and used for the
 next spawn's `resumeSession`. Null for events that don't carry one.

#### Parameters

##### ev

[`NormalizedEvent`](../type-aliases/NormalizedEvent.md)

#### Returns

`string` \| `null`

***

### isSessionNotFoundError()?

> `optional` **isSessionNotFoundError**(`stderr`): `boolean`

True if a chunk of the CLI's stderr signals that the session we tried
 to `--resume` no longer exists (pruned, or created under a different
 cwd so the provider's local store can't find it). When the orchestrator
 sees this on a resuming spawn, it retries the same turn fresh (without
 resume) instead of letting the mission die exit 1. Backends that have no
 such error (or where resume can't mismatch) leave this undefined → no
 fallback ever fires for them.

#### Parameters

##### stderr

`string`

#### Returns

`boolean`

***

### openRemoteSession()?

> `optional` **openRemoteSession**(`args`): [`SessionDriver`](SessionDriver.md)

Present on a backend with no process (`RemoteDialect`): the runner opens
the session here instead of spawning anything, and every process-only
member above (`buildSpawn`, `writeUserInput`, `parseLine`) refuses to run.
Credentials are resolved at `start()`, so a missing key surfaces in the
mission's thread like any session that could not open.

#### Parameters

##### args

`Omit`\<[`RemoteSessionOpenArgs`](../type-aliases/RemoteSessionOpenArgs.md), `"profileId"` \| `"env"` \| `"launch"`\>

#### Returns

[`SessionDriver`](SessionDriver.md)

***

### openSession()?

> `optional` **openSession**(`args`): [`SessionDriver`](SessionDriver.md)

Bidirectional session over the process's stdio, for an agent that sends
requests of its own (ACP). Present ⇒ the runner hands the spawned process
to the driver INSTEAD of reading lines through `parseLine` and writing
through `writeUserInput`; the driver's `info.capabilities` then say what
the session can do. Absent ⇒ the line-oriented path, unchanged.

The test for "does this backend speak a session protocol" is the presence
of this member, never a name. `profileId` is bound here, so a caller
cannot pass one that is not the backend's own.

#### Parameters

##### args

`Omit`\<[`SessionOpenArgs`](../type-aliases/SessionOpenArgs.md), `"profileId"` \| `"launch"`\>

#### Returns

[`SessionDriver`](SessionDriver.md)

***

### parseLine()

> **parseLine**(`line`): [`NormalizedEvent`](../type-aliases/NormalizedEvent.md)[]

Parse one JSONL line into 0..N normalized TIMON events. Returns an
 empty array for lines we want to drop (banners, no-op events).
 On a persistent process, an `assistant` after a `result` opens a new turn
 (the CLI went back to work by itself): the words of a closed turn come
 before its `result`. Only a recording can show it: the conformance bench
 checks it, `dialectProblems` cannot.

#### Parameters

##### line

`string`

#### Returns

[`NormalizedEvent`](../type-aliases/NormalizedEvent.md)[]

***

### runNativeCompact()?

> `optional` **runNativeCompact**(`opts`): `Promise`\<`void` \| [`NativeCompactResult`](../type-aliases/NativeCompactResult.md)\>

Bound programmatic compaction runner, present when `nativeCompact` uses
`{ run }`. Resolves the profile runtime, journals injected secrets, and
applies declared `passthroughEnv` before invoking `nativeCompact.run`.

#### Parameters

##### opts

[`RunNativeCompactOpts`](../type-aliases/RunNativeCompactOpts.md)

#### Returns

`Promise`\<`void` \| [`NativeCompactResult`](../type-aliases/NativeCompactResult.md)\>

***

### setModel()?

> `optional` **setModel**(`proc`, `model`): `Promise`\<`boolean`\>

Changes the model of the IN-FLIGHT conversation process, with no respawn
and no loss of context. Resolves `true` if the CLI confirmed the change,
`false` if it refused, did not answer in time, or if stdin is closed.

OPTIONAL: absent ⇒ this backend cannot switch live. The only recourse is
then to persist the override and wait for a respawn — that is the
caller's job, not the backend's.

NEVER call during an active turn: the CLI applies the change on the next
turn, but the in-flight turn is already committed to the old model and
`result.modelUsage` would mix the two. Queuing is handled on the
orchestrator side (cf. `setMissionModel`).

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

Cf. `Dialect.spans`. Absent ⇒ no span is ever written for this backend.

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

Push a follow-up user turn. For persistent backends, write to stdin
 of the running process. For one-shot backends, this is a no-op (the
 caller re-spawns via buildSpawn with `resumeSession` set).

 `images` carries any inline attachments for this turn. Backends
 that don't support multimodal stdin input ignore them.

#### Parameters

##### proc

`ChildProcessWithoutNullStreams`

##### text

`string`

##### images?

[`ImageAttachment`](../type-aliases/ImageAttachment.md)[]

#### Returns

`void`
