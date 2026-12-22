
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
