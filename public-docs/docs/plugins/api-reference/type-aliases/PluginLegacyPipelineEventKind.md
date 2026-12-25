
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# ~~Type Alias: PluginLegacyPipelineEventKind~~

> **PluginLegacyPipelineEventKind** = `"pipeline_created"` \| `"pipeline_updated"` \| `"pipeline_deleted"` \| `"pipeline_run_started"`

## Deprecated

The events of the legacy pipeline templates (`ctx.pipelines`):
`pipeline_created`, `pipeline_updated`, `pipeline_deleted`,
`pipeline_run_started`. Kanban pipelines replace them
(`ctx.kanban.pipelines`). Still emitted.
