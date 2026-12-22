
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: BuildSpawnOpts

> **BuildSpawnOpts** = `object`

## Properties

### agentCommand?

> `optional` **agentCommand?**: `boolean`

The message of this turn is a command of the agent itself, not text for
 the model (native compaction, `ProviderDefinition.session.compact`): a
 dialect that escapes a leading `/` by default lets this one through.
 Absent = an ordinary turn.

***

### agentName

> **agentName**: `string`

***

### cfg

> **cfg**: [`ProviderAgentConfig`](ProviderAgentConfig.md)

***

### extraDirs?

> `optional` **extraDirs?**: `ReadonlyArray`\<\{ `mode`: `"read"` \| `"write"`; `path`: `string`; \}\>

Folders outside the working directory a person gave the agent,
 each checked by the daemon at this launch:
 `read` to read, `write` to read and write. The fence enforces both when
 it applies; a dialect tells its CLI (Claude and Copilot `--add-dir`, Codex
 `writable_roots` for `write`) and must never make a `read` one writable.
 Absent = none.

***

### images?

> `optional` **images?**: [`ImageAttachment`](ImageAttachment.md)[]

Optional image attachments for the first turn.

***

### maxOutputTokensPerRequest?

> `optional` **maxOutputTokensPerRequest?**: `number`

Per-model-request output limit for a minimal launch. Only dialects with a native limit use it.

***

### memoryDir?

> `optional` **memoryDir?**: `string`

Resolved memory directory to inject via --add-dir, or undefined if
 memory_scope is NONE or not set.

***

### message

> **message**: `string`

First user message of the turn. Backends that pass the prompt as argv
 (codex) use this; backends that write to stdin (claude) ignore it here
 and rely on `writeUserInput` after spawn.

***

### minimalContext?

> `optional` **minimalContext?**: `boolean`

Fresh subscription-only launch without project instructions or session history.

***

### missionId

> **missionId**: `string`

***

### oneShot?

> `optional` **oneShot?**: `boolean`

This launch is one of the daemon's own one-shot prompts (summary,
 compaction, title, memory pass), whose input may carry text
 a third party wrote. A provider whose agent arbitrates its own tool uses
 confines it here (ACP `AcpAgentSpec.oneShotEnv`): the daemon's refusal of
 every permission request never reaches such an agent. Absent = a mission.

***

### outputSchema?

> `optional` **outputSchema?**: `Record`\<`string`, `unknown`\>

Validated JSON Schema a minimal launch can hand to its CLI.

***

### promptSuggestions?

> `optional` **promptSuggestions?**: `boolean`

The person turned on next-prompt suggestions (setting
 `TIMON_PROMPT_SUGGESTIONS`, off by default: each turn costs one more short
 request): a dialect whose CLI can predict the next prompt asks for it and
 reports it as a `prompt_suggestion` event. Others ignore it. Absent = off.

***

### readOnlyTools?

> `optional` **readOnlyTools?**: `boolean`

This mission must run no shell command and read or write no file (the
 conversion mission of a browser recording): the dialect
 removes or disables every tool of its CLI that runs a command, reads or
 writes a file, or reaches a server the daemon did not hand it (an account
 connector), whatever `cfg` says; only the mission's MCP servers stay. The
 daemon sets it only on a dialect the product declares able to honour it;
 absent = the agent's own tools.

***

### resumeAt?

> `optional` **resumeAt?**: `string`

A rewind (`SessionStrategy.rewind`): resume `resumeSession` only up to
 this provider message, into a new session that leaves the original whole.
 Absent = resume all of it.

***

### resumeSession

> **resumeSession**: `string` \| `null`

Provider session id to resume, or null for a fresh start.

***

### systemPrompt

> **systemPrompt**: `string`

***

### timonMcp?

> `optional` **timonMcp?**: `boolean`

`false` when the backend declares `capabilities.timonMcp: false`: the
 dialect declares none of Timon's own MCP servers (`timon`, `timon_ask`)
 to the agent. Absent = declare them, as always.

***

### tmpDir?

> `optional` **tmpDir?**: `string`

The mission's own temporary folder, its `TMPDIR` (`TEMP` and `TMP` on
 Windows), which the daemon removes once the mission is over. A dialect
 may tell its CLI it is part of the workspace (Claude `--add-dir`), so a
 scratch file there asks nothing. Absent when it could not be created.

***

### unixSocketsDenied?

> `optional` **unixSocketsDenied?**: `boolean`

This launch runs inside a fence that refuses Unix sockets: a store the
 CLI reaches over one (a keychain behind the D-Bus session bus, an
 ssh-agent) is out of its reach, and a provider may point it at another
 (ACP `AcpAgentSpec.env`). Absent = nothing refuses them: no fence on this
 launch, an unguarded mission, a sockets exception, a one-shot.

***

### userContext?

> `optional` **userContext?**: `boolean`

`false`: the CLI must load on its own none of the context it would find
 outside what the daemon hands it — the user's and the project's
 instruction files (`CLAUDE.md`, `AGENTS.md` and their imports), its own
 memory, hooks, skills and settings files. Only the launch's system
 prompt, its `--settings`-like arguments and its MCP configuration count.
 Set for a read-only mission, whose brief may carry text nobody vouches
 for: the user's private instructions must not be there to echo back.
 Absent = the CLI's usual loading.
