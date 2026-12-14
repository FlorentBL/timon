
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: SessionOpenArgs

> **SessionOpenArgs** = `object`

What `Dialect.openSession` receives: the same spawn opts the dialect saw in
 `buildSpawn` (system prompt, first message, images, resume id, cfg — and so
 the MCP servers to declare), plus the pipes and the host.

## Properties

### host

> `readonly` **host**: [`SessionHost`](SessionHost.md)

***

### io

> `readonly` **io**: [`SessionStdio`](SessionStdio.md)

***

### launch?

> `readonly` `optional` **launch?**: [`BackendLaunchContext`](BackendLaunchContext.md)

For whom this session is opened — the same context the profile's `env`
 resolver received for this launch. Always set by the daemon; optional in
 the type so a driver's own tests, written before it existed, still build.

***

### mcpEnv?

> `readonly` `optional` **mcpEnv?**: `Readonly`\<`Record`\<`string`, `string`\>\>

Identity variables (`TIMON_API_TOKEN`) for the MCP servers the driver
 declares to the agent. An agent may not hand its own environment on to a
 server it starts; the pipes carry only what the runner lists here, and the
 driver never logs it. Absent = the servers get the non-secret identity
 only. A dialect a PLUGIN registered gets `TIMON_API_TOKEN` as a reference,
 not the token: write it where the token belongs and the daemon swaps it on
 the way to the process.

***

### profileId

> `readonly` **profileId**: `string`

The profile's id, for an agent's quirks. Never its env: credentials were
 resolved for the spawn, and nothing here needs them.

***

### spawn

> `readonly` **spawn**: [`BuildSpawnOpts`](BuildSpawnOpts.md)
