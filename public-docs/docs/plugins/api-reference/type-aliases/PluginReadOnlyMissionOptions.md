
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginReadOnlyMissionOptions

> **PluginReadOnlyMissionOptions** = `object`

A read-only mission's explicit exceptions: at least one.

## Properties

### agentMessages?

> `optional` **agentMessages?**: `object`

API 35 — one tool that leaves a message in the inbox of a listed agent.
Needs the `messages:send` permission in the manifest, and in a request the
caller's own right to write to agents: the list restricts that right, it
grants none. The message is a `msg`: it wakes nobody and has no answer the
mission could read. Timon wraps the text in a header that names your
plugin and the mission and marks it as untrusted data.

An agent only reads the messages of the account it works for, so each
message belongs to one: the caller's in a request, the one that accepted
`accountLink` in a job. Without either, the spawn is refused with
`forbidden`.

#### accountLink?

> `optional` **accountLink?**: `string`

The id of an active link of this plugin (`ctx.accountLinks`) that
carries `messages.send` for every agent of `to`: the messages then
belong to the link's account. The mission stays the plugin's. Timon
checks the link at the spawn, which fails with a
`PluginAccountLinkError`, and again at each send: a revocation stops
the next message. Needs `accounts:act-for`.

#### max

> **max**: `number`

Messages the whole mission may send, resumes included: 1 to 5.

#### to

> **to**: readonly `string`[]

Exact names of the agents the mission may write to: 1 to 20, no duplicate.

***

### githubIssues?

> `optional` **githubIssues?**: `object`

API 32 — GitHub CLI issue operations on one repository, as one account.

#### configDir

> **configDir**: `string`

Absolute path of the operator's GitHub CLI configuration directory.

#### login

> **login**: `string`

Only this GitHub account may run the commands.

#### operations

> **operations**: readonly (`"list"` \| `"view"` \| `"create"` \| `"comment"`)[]

#### repository

> **repository**: `string`

A GitHub.com repository in owner/name form. The model cannot change it.
