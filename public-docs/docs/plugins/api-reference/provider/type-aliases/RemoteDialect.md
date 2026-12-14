
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: RemoteDialect

> **RemoteDialect** = `Omit`\<[`Dialect`](../interfaces/Dialect.md), `"persistentProcess"` \| `"finishMissionOnExit"` \| `"defaultCmd"` \| `"buildSpawn"` \| `"writeUserInput"` \| `"parseLine"` \| `"openSession"` \| `"isSessionNotFoundError"` \| `"setModel"` \| `"maxPromptBytes"`\> & `object`

A dialect that reaches its agent over the network (HTTP, WebSocket…) with no
local process: no binary to resolve or to allow, nothing to spawn, no line
stream. Its `openSession` holds the whole conversation, as a session driver
does over a process's pipes (cf. "Bidirectional session drivers"), and the
runner treats the mission like any other — events, permissions, stop, reaper,
end of turn, mission return.

Everything the runner reads off a process is decided here instead: the
session outlives its turns (`persistentProcess` is implied), and its end ends
the mission (`finishMissionOnExit` is implied).

## Type Declaration

### transport

> `readonly` **transport**: `"remote"`

### openSession()

> **openSession**(`args`): [`SessionDriver`](../interfaces/SessionDriver.md)

Called at every launch of a mission, once its credentials are resolved.
 Must not open a connection before `start()`; must not throw — a failure
 belongs to `start()`, where the runner shows it.

#### Parameters

##### args

[`RemoteSessionOpenArgs`](RemoteSessionOpenArgs.md)

#### Returns

[`SessionDriver`](../interfaces/SessionDriver.md)
