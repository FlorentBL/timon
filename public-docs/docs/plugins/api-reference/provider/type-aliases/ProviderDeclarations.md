
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderDeclarations

> **ProviderDeclarations** = `object`

## Properties

### accounts?

> `readonly` `optional` **accounts?**: [`ProviderAccountsDeclaration`](ProviderAccountsDeclaration.md)

This provider takes subscription accounts: several sign-ins of the same CLI,
each in a folder of its own, that missions run on (`<backend>@<account>`). Who
may use which account, and when, stays the core's; the provider
says how its CLI signs in.

***

### binary?

> `readonly` `optional` **binary?**: [`ProviderBinaryDeclaration`](ProviderBinaryDeclaration.md)

The CLI program the provider runs: its names, versions and how it installs.

***

### brand?

> `readonly` `optional` **brand?**: [`ProviderBrand`](ProviderBrand.md)

The provider's logo in the interface.

***

### browserToolsHint?

> `readonly` `optional` **browserToolsHint?**: `string`

***

### capabilities?

> `readonly` `optional` **capabilities?**: `Partial`\<[`BackendCapabilities`](BackendCapabilities.md)\>

Cf. `BackendCapabilities`: what this provider cannot do, whatever profile runs it. A key left out = true.

***

### credentialDirEnv?

> `readonly` `optional` **credentialDirEnv?**: readonly `string`[]

Names of variables of the daemon's environment that MOVE the folder where the CLI
keeps its sign-in (`CODEX_AUTH_DIR`, `GROK_AUTH_DIR`). The operator set them on purpose, and
the CLI's own error message tells people to; a mission must keep finding its sign-in there.
The folder is added to the places `scratch.link` takes a source from — for a provider shipped
in the release only, and never the home folder or a parent of it.

***

### credentialDirs?

> `readonly` `optional` **credentialDirs?**: readonly `string`[]

Folders, relative to the home folder (`.grok`, `.config/opencode`), where
the CLI keeps its sign-in. A mission running on ANOTHER backend has them
masked; a mission on this one keeps them.

***

### hostedConnectors?

> `readonly` `optional` **hostedConnectors?**: `boolean`

Does the CLI bring the hosted-account connectors on top of Timon's MCP servers? Default no.

***

### localEnv?

> `readonly` `optional` **localEnv?**: [`LocalEnvPolicy`](LocalEnvPolicy.md)

Cf. `LocalEnvPolicy`: the variable names a user-added profile may set on this provider. Absent = none.

***

### modelCache?

> `readonly` `optional` **modelCache?**: [`ProviderModelCache`](ProviderModelCache.md)

The account's own model list, as the CLI last reported it.

***

### oneShot?

> `readonly` `optional` **oneShot?**: `object`

This provider can serve the daemon's own one-shot tasks (summaries, memory…), with this model.

#### model

> `readonly` **model**: `string`

***

### passthroughEnv?

> `readonly` `optional` **passthroughEnv?**: readonly `string`[]

Names of NON-secret variables of the daemon's environment copied into
the CLI's: `COPILOT_HOME`, `OPENCODE_CONFIG`, `HERMES_HOME`… The CLI needs
them to find its own sign-in; a name that looks like a credential is refused.

***

### permissionsHint?

> `readonly` `optional` **permissionsHint?**: `string`

***

### protocols?

> `readonly` `optional` **protocols?**: readonly `ProviderProtocol`[]

The API protocols this provider's CLI can be pointed at (`anthropic`, `openai-responses`).

***

### spans?

> `readonly` `optional` **spans?**: `"stream-json"` \| ((`ev`, `state`, `eventId`) => [`SpanOp`](SpanOp.md)[])

Which trace spans an event opens or closes: `'stream-json'` for a provider
that speaks claude's vocabulary (`runtime.events`), or its own function.
Absent = the provider is not traced.

***

### unverified?

> `readonly` `optional` **unverified?**: readonly [`ProviderUnverified`](ProviderUnverified.md)[]

What this provider has not seen work on the real program (fixtures reconstructed from the vendor's
documentation): shown with the backend in the catalogue, so the person choosing it knows. One entry
per subject. Absent or empty = nothing claimed either way.

## Methods

### authStatus()?

> `optional` **authStatus**(`env`): [`ProviderAuthStatus`](ProviderAuthStatus.md) \| `Promise`\<[`ProviderAuthStatus`](ProviderAuthStatus.md)\>

Whether the user is signed in to the CLI, read from the environment it would run with.

#### Parameters

##### env

`Readonly`\<`Record`\<`string`, `string`\>\>

#### Returns

[`ProviderAuthStatus`](ProviderAuthStatus.md) \| `Promise`\<[`ProviderAuthStatus`](ProviderAuthStatus.md)\>

***

### hostedConnectorsFor()?

> `optional` **hostedConnectorsFor**(`env`): `boolean`

Cf. `Dialect.hostedConnectorsFor`: the answer for one profile, from the variables it declares. Absent = `hostedConnectors`.

#### Parameters

##### env

`Readonly`\<`Record`\<`string`, `string`\>\>

#### Returns

`boolean`
