
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginPipelineProof

> **PluginPipelineProof** = \{ `equals`: `string`; `field`: `string`; `id`: `"review_verdict"`; `passing?`: `string`[]; \} \| \{ `field`: `string`; `id`: `"merged_sha"`; \} \| \{ `id`: `"approved_by_human"`; \} \| \{ `id`: `"checks_green"`; \} \| \{ `id`: `"pr_merged"`; \} \| \{ `field`: `string`; `id`: `` `${string}:${string}` ``; `settings?`: `Record`\<`string`, [`PluginPipelineConfigValue`](PluginPipelineConfigValue.md)\>; \}

A proof that gates a step's exit. A namespaced id (`<plugin-id>:<proof>`) is a plugin's.

## Union Members

### Type Literal

\{ `equals`: `string`; `field`: `string`; `id`: `"review_verdict"`; `passing?`: `string`[]; \}

`passing`: every value that passes, when more than one does; `equals` is then its first.

***

### Type Literal

\{ `field`: `string`; `id`: `"merged_sha"`; \}

***

### Type Literal

\{ `id`: `"approved_by_human"`; \}

***

### Type Literal

\{ `id`: `"checks_green"`; \}

***

### Type Literal

\{ `id`: `"pr_merged"`; \}

***

### Type Literal

\{ `field`: `string`; `id`: `` `${string}:${string}` ``; `settings?`: `Record`\<`string`, [`PluginPipelineConfigValue`](PluginPipelineConfigValue.md)\>; \}
