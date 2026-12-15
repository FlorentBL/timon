
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginReadOnlyMissionOptions

> **PluginReadOnlyMissionOptions** = `object`

API 32 — a read-only mission's explicit exception for GitHub CLI issue operations.

## Properties

### githubIssues

> **githubIssues**: `object`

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
