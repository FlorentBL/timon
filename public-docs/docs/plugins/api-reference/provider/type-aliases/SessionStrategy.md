
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: SessionStrategy

> **SessionStrategy** = `object`

How the provider keeps and finds its conversation again.

## Properties

### compact?

> `readonly` `optional` **compact?**: [`NativeCompact`](NativeCompact.md)

How the agent compacts its OWN session in place: either by receiving
`command` as the message of a turn (Claude Code's `/compact`), or by
running a provider-specific protocol hook (`run`, e.g. Codex App Server
`thread/compact/start`). The conversation goes on in the same mission and
session, with a shorter context. Absent = no native compaction; Timon then
summarizes the transcript and forks a new mission.
A `process-per-turn` launch sees a command turn with
`BuildSpawnOpts.agentCommand: true`, so a CLI that reads a leading `/` as
plain text by default (Grok's `--verbatim`) can let the command through.

***

### maxPromptBytes?

> `readonly` `optional` **maxPromptBytes?**: `number`

Ceiling, in UTF-8 bytes, of the kickoff message (argv-borne prompts).

***

### resumable

> `readonly` **resumable**: `boolean`

Does a new process find the thread again? Cf. `Backend.sessionResumable`.

***

### rewind?

> `readonly` `optional` **rewind?**: (`ctx`) => `Promise`\<\{ `resume`: `string` \| `null`; `resumeAt?`: `string`; \}\>

Cuts the provider session where a chat rewind cut the thread, at the
mission's next spawn, before its prompt is sent. `sessionId` is the session
the cut part was spoken in; `events` is the thread as it stands after the
cut; `scratch` is the mission's private folder the provider's launches
opened (`ctx.provider.scratch.mission`), where a per-mission session store
lives, or null when none exists. Resolves the session the turn resumes, or
null for a fresh one, and optionally the provider message to resume it at
(`BuildSpawnOpts.resumeAt`). Absent, on any throw, or when that launch
cannot find the session (`notFound`), Timon starts a fresh session seeded
with a summary of the visible thread.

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

### store

> `readonly` **store**: [`SessionStore`](SessionStore.md)

## Methods

### notFound()?

> `optional` **notFound**(`stderr`): `boolean`

Does this stderr chunk say the session to resume no longer exists?

#### Parameters

##### stderr

`string`

#### Returns

`boolean`

***

### setModel()?

> `optional` **setModel**(`io`, `model`): `Promise`\<`boolean`\>

Switches the model of the live process, with no respawn. Only a process that
outlives a turn has anything to switch (`stdio-persistent`); resolves `true`
when the CLI confirmed. Absent = no live switch.

#### Parameters

##### io

[`SessionStdio`](SessionStdio.md)

##### model

`string`

#### Returns

`Promise`\<`boolean`\>
