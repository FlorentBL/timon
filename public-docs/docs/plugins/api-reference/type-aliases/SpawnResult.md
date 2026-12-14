
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: SpawnResult

> **SpawnResult** = `object`

## Properties

### args

> **args**: `string`[]

***

### cmd

> **cmd**: `string`

***

### cwd?

> `optional` **cwd?**: `string`

***

### env?

> `optional` **env?**: `Record`\<`string`, `string`\>

Extra env vars merged on top of process.env. Used by Codex to point
 at a per-mission CODEX_HOME containing config.toml + auth symlink.

***

### initialStdin

> **initialStdin**: `string` \| `null`

stdin payload to write immediately after spawn, or null. Claude uses
 this to inject the first stream-json user message; Codex passes the
 prompt as argv and returns null here.
