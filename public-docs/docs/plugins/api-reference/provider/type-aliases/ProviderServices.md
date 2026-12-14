
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderServices

> **ProviderServices** = `object`

`ctx.provider` (API 12, `backends:register`): what the daemon provides to a
provider so that it does not rebuild it. Every member refuses a plugin that
declared an older `apiVersion`.

## Properties

### account

> `readonly` **account**: [`ProviderAccount`](ProviderAccount.md)

The subscription account a launch runs on.

***

### binary

> `readonly` **binary**: [`ProviderBinary`](ProviderBinary.md)

The programs the manifest declares: where they are, which version, a short
question to ask them, a headless server to start. Only a name in `provider.binaries`;
the process gets no credential of the daemon's. A probe never opens a session.

***

### git

> `readonly` **git**: [`ProviderGit`](ProviderGit.md)

The folders a sandboxed CLI must be able to write for git to work in a working directory.

***

### media

> `readonly` **media**: [`ProviderMedia`](ProviderMedia.md)

Adopt into a turn the pictures a CLI produced.

***

### osCredentials

> `readonly` **osCredentials**: [`ProviderOsCredentials`](ProviderOsCredentials.md)

One entry of the OS credential store, read-only, only if the manifest declared it.

***

### redact

> `readonly` **redact**: [`ProviderRedact`](ProviderRedact.md)

The daemon's redaction, applied to what your provider emits.

***

### runtime

> `readonly` **runtime**: [`ProviderRuntime`](ProviderRuntime.md)

The behaviour a provider is written with — codecs, the usage-limit detector,
the MCP serializers, the session drivers, the ACP client — as the DAEMON runs
it. A fix made in the daemon reaches every plugin at once; none carries a copy.

***

### scratch

> `readonly` **scratch**: [`ProviderScratch`](ProviderScratch.md)

A private folder per mission, with the file operations that go wrong by hand.

## Methods

### credentialStore()

> **credentialStore**(`spec`): [`ProviderCredentialStore`](ProviderCredentialStore.md)

Release-owned credential storage: third parties are refused, including official-id copies.

#### Parameters

##### spec

###### key

`string`

###### marker

`string`

###### store

`string`

#### Returns

[`ProviderCredentialStore`](ProviderCredentialStore.md)

***

### env()

> **env**(`spawn`): `Promise`\<[`ProviderEnvPlan`](ProviderEnvPlan.md)\>

The base environment of the mission's process: what a provider that
inspects the environment (to find an API key) must start from, without
rebuilding what the daemon decides. A third-party provider gets no vault
value and none of the daemon's environment.

#### Parameters

##### spawn

[`BuildSpawnOpts`](BuildSpawnOpts.md)

#### Returns

`Promise`\<[`ProviderEnvPlan`](ProviderEnvPlan.md)\>

***

### mcp()

> **mcp**(`spawn`, `options?`): `Promise`\<[`ProviderMcpPlan`](ProviderMcpPlan.md)\>

Timon's MCP servers for the mission being launched, neutral, with the
identity as a reference the daemon swaps for the mission's token where the
data reaches the MCP servers: the stdin payload of the launch, the session's
pipe, a file written with `scratch.writeFile`. Never the command line nor the
environment — the launch fails if a reference is found in `args` or `env`
(any account reads a process list; every child of the CLI inherits its
environment). The token is never returned to the plugin, whoever it is.

#### Parameters

##### spawn

[`BuildSpawnOpts`](BuildSpawnOpts.md)

##### options?

[`ProviderMcpOptions`](ProviderMcpOptions.md)

#### Returns

`Promise`\<[`ProviderMcpPlan`](ProviderMcpPlan.md)\>

***

### modelReasoning()

> **modelReasoning**(`profile`, `model`): `Promise`\<[`ModelReasoning`](ModelReasoning.md) \| `undefined`\>

A custom profile's model controls, resolved by the daemon's catalogue.

#### Parameters

##### profile

[`ProfileRuntime`](ProfileRuntime.md)

##### model

`string` \| `undefined`

#### Returns

`Promise`\<[`ModelReasoning`](ModelReasoning.md) \| `undefined`\>

***

### registerProductProfile()

> **registerProductProfile**(`profile`): () => `void`

Registers a profile of the PRODUCT's own, with what a plugin's profile cannot carry: a reference to a
vault entry (`env: { KEY: { secret: 'NAME' } }`), `envFrom`, `requiredEnv`, a public models endpoint, a
folder of its own to mask (`credentialDirs`). Reserved to a plugin shipped in the release (a third party
naming a vault entry would read it without holding `secrets:read`): anyone else is refused. The profile
sits INACTIVE until the dialect it names is installed — `ollama-cloud` rides on `codex`, whichever plugin
loads first — and is removed when the plugin unloads.

#### Parameters

##### profile

[`BackendProfile`](BackendProfile.md)

#### Returns

() => `void`

***

### registerProvider()

> **registerProvider**(`definition`): () => `void`

Registers a provider written against the SDK: a `ProviderDefinition` (transport ×
codec × strategies, plus what it declares to the core) instead of a `Dialect`.
It is checked before it is adapted — a capability declared without the member
that serves it is refused, naming both (`runtime.check.definitionProblems` runs the
same check in your tests) — and the binary it names must be one of the manifest's
`provider.binaries`. Removed when the plugin unloads.

#### Parameters

##### definition

[`NativeProviderDefinition`](NativeProviderDefinition.md)

#### Returns

() => `void`

***

### replaceProvider()

> **replaceProvider**(`definition`): () => `void`

Replaces, in one step, the provider this plugin registered under the same id: the
old one serves until the new is in place, so the backend never disappears from the
registry, and a running mission keeps the one it holds. Refused if the transport or
the session store would change (restart the missions to apply such a version).

#### Parameters

##### definition

[`NativeProviderDefinition`](NativeProviderDefinition.md)

#### Returns

() => `void`
