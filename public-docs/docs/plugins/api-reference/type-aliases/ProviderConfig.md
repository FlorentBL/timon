
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderConfig

> **ProviderConfig** = `object`

Custom provider declared to a CLI that knows how to consume one (today:
codex, via `[model_providers.<id>]` in its config.toml). Purely
declarative — the dialect decides how to materialise it.

`wireApi`: `"responses"` is the only value accepted by codex 0.130 for a
declared provider — `"chat"` makes config.toml fail to load at startup
(explicit CLI message). The field stays a
`string` so we do not freeze a constraint that belongs to one CLI version.

## Properties

### baseUrl

> **baseUrl**: `string`

***

### envKey

> **envKey**: `string`

Name of the env var the CLI will read the key from. It must therefore
 be present in the child process env → the profile's `envFrom`.

***

### id

> **id**: `string`

Provider identifier on the CLI side. Watch reserved IDs: codex
 refuses to load if we redeclare a built-in provider (`ollama`…).

***

### name

> **name**: `string`

Label displayed by the CLI.

***

### wireApi

> **wireApi**: `string`
