
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# ~~Type Alias: PluginPipelineEvent~~

> **PluginPipelineEvent** = `Readonly`\<\{ `kind`: `"pipeline_created"` \| `"pipeline_updated"` \| `"pipeline_deleted"`; `origin`: `AutomationOrigin`; `pipeline`: `Readonly`\<[`PluginPipeline`](PluginPipeline.md) \| [`PluginOwnPipeline`](PluginOwnPipeline.md)\>; `pipelineId`: `string`; \}\>

## Deprecated

Lifecycle of a legacy pipeline template (`ctx.pipelines`); Kanban pipelines replace them. Still emitted.
