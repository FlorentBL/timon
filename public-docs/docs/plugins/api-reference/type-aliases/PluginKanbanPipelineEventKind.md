
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginKanbanPipelineEventKind

> **PluginKanbanPipelineEventKind** = `"kanban_pipeline_created"` \| `"kanban_pipeline_updated"` \| `"kanban_pipeline_deleted"`

Kanban pipelines and approvals, API 37. `ctx.kanban.pipelines` reads the
built-ins and the pipelines the plugin owns, and writes only those
(`kanban-pipelines:read` / `kanban-pipelines:write`); `registerStepKind` and
`registerProof` contribute a daemon-run job step and a proof, named
`<plugin-id>:<id>` (`kanban-pipelines:extend`). `ctx.approvals.list` gives
the approvals waiting on the caller's chains (`approvals:read`); deciding
stays a person's gesture. The events `kanban_pipeline_*` and `approval_*`
carry their `origin`.
