
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: AcpAgentSpec

> **AcpAgentSpec** = `object`

What a plugin writes for an ACP agent.

## Properties

### args

> `readonly` **args**: readonly `string`[]

Arguments that put the binary in ACP mode: `['acp']` for a CLI whose subcommand speaks the protocol, `[]` for a binary that speaks it as launched.

***

### authenticateWith?

> `readonly` `optional` **authenticateWith?**: `string`

The id of the auth method to try, once, when `session/new` answers `auth_required` and the agent announced
that id (`authMethods` of `initialize`): Cursor's `cursor_login` reuses the sign-in `cursor-agent login` stored.
Absent = never call `authenticate`. A refusal falls back to `signIn`'s sentence.

***

### binary

> `readonly` **binary**: [`ProviderBinaryDeclaration`](ProviderBinaryDeclaration.md)

The binary, as for any provider (`ProviderDeclarations.binary`).

***

### declares?

> `readonly` `optional` **declares?**: `Omit`\<[`ProviderDeclarations`](ProviderDeclarations.md), `"binary"` \| `"spans"`\>

Everything else the provider declares (credential folders, passthrough variables, accounts, one-shot…). Spans are always the stream-json ones.

***

### extensionRequests?

> `readonly` `optional` **extensionRequests?**: `Readonly`\<`Record`\<`string`, [`AcpExtensionHandler`](AcpExtensionHandler.md)\>\>

The agent's own blocking requests this provider answers, by method (`cursor/ask_question`): each handler
translates the request into a card the daemon lends (`cards.ask`, `cards.approvePlan`) and the answer into
the reply the agent expects. A method not listed keeps "method not found". The protocol's own methods
(`session/*`, `fs/*`, `terminal/*`, `initialize`, `authenticate`) are refused here.

***

### id

> `readonly` **id**: `string`

The id of the provider (and of the dialect): `cursor`, `opencode`.

***

### mcpCatalog?

> `readonly` `optional` **mcpCatalog?**: `"full"` \| `"compact"`

Which catalogue Timon's own MCP servers list to the agent. `'full'`, the default: every tool with its whole
manual. `'compact'`: the same tools under the same names, with short descriptions and pared-down schemas, for
an agent that declares only a byte budget of tool schemas to its model and leaves the rest unreachable (agy
1.5.25: about 57 KB for all servers together). Passed to `services.mcp` as `compactCatalog`.

***

### mcpHttp?

> `readonly` `optional` **mcpHttp?**: `"announced"` \| `"always"`

API 20 — when the agent is declared the session's HTTP MCP servers (ACP's `McpServerHttp`). `'announced'`, the
default: only once it announced `agentCapabilities.mcpCapabilities.http` at `initialize`, since an entry an agent
refuses fails the whole `session/new`; the daemon then never runs a stdio server behind its relay for this
provider, as it cannot know beforehand what the agent will announce. `'always'`: the provider affirms its agent
takes them whatever it announces (Hermes and agy announce nothing, yet connect), so they are always declared and
the daemon may hand it a stdio server with variables through its relay, the variables kept in the daemon.

***

### modelProbe?

> `readonly` `optional` **modelProbe?**: `"session-new"`

Ask the agent itself for its models (`session/new`; needs `services.binary`): which models
opencode or Hermes offer depends on the account and on what the user configured, so a list
written in the product is right for nobody. The probe leaves an EMPTY session in the agent's
own history — hence a 12 h cache and a start in Timon's home, not in a project.

***

### models?

> `readonly` `optional` **models?**: [`ModelsStrategy`](ModelsStrategy.md)

The models the agent lists without a session of its own (its own strategy). Exclusive with `modelProbe`.

***

### oneShotEnv?

> `readonly` `optional` **oneShotEnv?**: `Readonly`\<`Record`\<`string`, `string`\>\>

Environment that confines the agent in a daemon one-shot (`BuildSpawnOpts.oneShot`: summary,
title, memory pass), on top of `env`. It is the only lever on an agent that decides its tool
uses alone (`permissionsByAgent`): the one-shot refuses every permission request, and such an
agent sends none, so a prompt injection in the summarised transcript would otherwise run its
tools. Never applied to a mission.

***

### permissionsByAgent?

> `readonly` `optional` **permissionsByAgent?**: `boolean`

The agent arbitrates its own tool uses and never sends `session/request_permission`
(opencode refuses a write outside its working directory without asking). Declared,
not guarded: Timon adds no check of its own. Default false — the safe side, since a
request that never comes costs nothing and a guard assumed away would.

***

### sessionModes?

> `readonly` `optional` **sessionModes?**: `Readonly`\<`Partial`\<`Record`\<[`PermissionMode`](PermissionMode.md), `string` \| readonly `string`[]\>\>\>

Which of the agent's own session modes each Timon permission mode selects, by the ids the agent
announces in `session/new` (`modes.availableModes`, or a `mode` config option): `{ plan: 'plan',
default: 'default', acceptEdits: 'accept-edits' }`. The session switches to the mapped mode when
the agent announced it, through `session/set_mode` (or the config option). A permission mode left
out, a mode the agent did not announce, or no table at all: the session keeps the mode the agent
opened it in, and every request it does send still reaches the card and the classifier.

A list of ids is an order of preference: the first one the session announces is selected
(`{ plan: ['plan', 'ask'] }`), for an agent whose versions name the same mode differently, or a
table that must hold any agent in whichever restrictive mode it has.

***

### signIn?

> `readonly` `optional` **signIn?**: [`AcpSignIn`](AcpSignIn.md)

What to tell a user whose agent answers `auth_required`: the command its own CLI offers to sign in (a browser flow or a terminal wizard Timon cannot run for them). Nothing the agent wrote is echoed.

## Methods

### env()?

> `optional` **env**(`spawn`): `Record`\<`string`, `string`\>

Environment for the agent's process, on top of the profile's. `spawn` is this launch: whether it
is a one-shot, whether its fence refuses Unix sockets (`unixSocketsDenied`), and so on.

#### Parameters

##### spawn

[`BuildSpawnOpts`](BuildSpawnOpts.md)

#### Returns

`Record`\<`string`, `string`\>

***

### launchArgs()?

> `optional` **launchArgs**(`spawn`): readonly `string`[]

Arguments added after `args` for this launch, from what `spawn` says of it (its permission mode in
`spawn.cfg.permission_mode`, whether it is a one-shot…): a flag the agent only takes at start, such as
one that lifts its own sandbox under `bypassPermissions`. Never given to the model probe. A session's
permission mode is fixed at launch, so the flag holds for the whole process.

#### Parameters

##### spawn

[`BuildSpawnOpts`](BuildSpawnOpts.md)

#### Returns

readonly `string`[]
