
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginKanbanPipelineEvent

> **PluginKanbanPipelineEvent** = `Readonly`\<\{ `kind`: [`PluginKanbanPipelineEventKind`](PluginKanbanPipelineEventKind.md); `origin`: `WriteOrigin`; `pipeline`: `Readonly`\<[`PluginKanbanPipeline`](PluginKanbanPipeline.md)\>; `pipelineId`: `string`; \}\>

A Kanban pipeline this plugin owns changed; `pipeline` is after the write (before it for a delete).
