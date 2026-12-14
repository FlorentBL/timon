
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: NativeCompactContext

> **NativeCompactContext** = `object`

Context passed to a provider's programmatic native compaction hook (`NativeCompact.run`).

## Properties

### cwd?

> `readonly` `optional` **cwd?**: `string`

Agent working directory, when available.

***

### env?

> `readonly` `optional` **env?**: `Readonly`\<`Record`\<`string`, `string`\>\>

Mission environment (system whitelist, vault slice when trusted, and declared passthroughEnv).

***

### launch?

> `readonly` `optional` **launch?**: [`BackendLaunchContext`](BackendLaunchContext.md)

Launch context identifying the mission, owner, agent, and project.

***

### missionId

> `readonly` **missionId**: `string`

***

### model?

> `readonly` `optional` **model?**: `string`

Effective model slug for the mission, when known.

***

### profile?

> `readonly` `optional` **profile?**: [`ProfileRuntime`](ProfileRuntime.md)

Resolved profile runtime (env, account, provider config) for this mission.

***

### scratch?

> `readonly` `optional` **scratch?**: `string`

Per-mission private scratch directory (e.g. `CODEX_HOME`), when present on disk.

***

### sessionId

> `readonly` **sessionId**: `string`

Resumable provider session / thread id (`mission.session_id`).

***

### signal?

> `readonly` `optional` **signal?**: `AbortSignal`

Aborted if the mission is killed or the compaction times out.

***

### timeoutMs

> `readonly` **timeoutMs**: `number`

Maximum time the compaction may run before timing out, in milliseconds.
