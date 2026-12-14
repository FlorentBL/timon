
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: RemoteSessionResume

> **RemoteSessionResume** = `object`

What a remote driver receives when the daemon reattaches a mission that was
 alive when it stopped.

## Properties

### state

> `readonly` **state**: [`RemoteResumeState`](RemoteResumeState.md)

The last state the driver saved with `host.saveResume`.

***

### turnActive

> `readonly` **turnActive**: `boolean`

A turn was running and its `result` never reached the thread: after
 `start()`, the driver follows it — emits what the daemon missed, its
 `result` included — instead of waiting for a `prompt`.
