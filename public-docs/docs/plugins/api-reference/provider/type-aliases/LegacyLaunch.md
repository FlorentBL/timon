
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: LegacyLaunch

> **LegacyLaunch** = `object`

## Properties

### proc?

> `readonly` `optional` **proc?**: `ChildProcessWithoutNullStreams`

The process the daemon spawned for this launch. Required by a
 line-oriented backend, absent for a remote one.

***

### timonMcp?

> `readonly` `optional` **timonMcp?**: `boolean`

Whether Timon's MCP servers can be handed to the backend
 (`backendCapabilities(name).timonMcp`). Default: yes, as before.
