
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

***

### onFence?

> `optional` **onFence?**: (`fenced`) => `void`

Called once the daemon has applied, or not, Timon's mission fence to this launch, before the
 program starts: for what a CLI may only be given when something else than its own sandbox limits
 it. A launch that never calls it (a one-shot) is one without the fence.

#### Parameters

##### fenced

`boolean`

#### Returns

`void`

***

### structuredOutputTool?

> `optional` **structuredOutputTool?**: `string`

Name of the CLI's response-only tool, enabled by a native schema for this launch.
 It has no external effects. The normalized result carries its value as `structured_output`.
